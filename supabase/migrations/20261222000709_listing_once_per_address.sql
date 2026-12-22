-- US-709: the same listing is never emailed twice to the same address.
--
-- The key 'listing:<listing id>:<contact id>' stops a second email to one client
-- record. It does not stop one to the same person under another: a couple
-- entered as two clients with one address, or a client deleted and imported
-- again with a new id. begin_client_email_send() now also asks whether this
-- address has had this listing from this agent, and refuses with 'same_address'.
--
-- The function is the one from 20261222000703 with two additions, both only for
-- purpose 'listing_match': the key must have that form, and the address check
-- after consent. An address with no consent is refused for that first, so a
-- guessed address learns nothing.

-- What the check reads, and the rule itself should anything get round it.
-- 'listing:' and a uuid are 44 characters.
CREATE UNIQUE INDEX IF NOT EXISTS client_email_sends_listing_once_per_address
  ON public.client_email_sends (user_id, email_hash, left(idempotency_key, 44))
  WHERE purpose = 'listing_match' AND status <> 'failed';

CREATE OR REPLACE FUNCTION public.begin_client_email_send(
  _user_id uuid,
  _idempotency_key text,
  _contact_id uuid,
  _lead_id uuid,
  _encrypted_email text,
  _email_hash text,
  _agent_email_hash text,
  _category text,
  _purpose text,
  _answers_lead_id uuid,
  _subject text,
  _dry_run boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_send public.client_email_sends%ROWTYPE;
  v_known boolean := false;
  v_resume boolean := false;
  v_email text;
  v_phone text;
  v_standing jsonb;
  v_quota jsonb;
  v_limit integer;
  v_reason text;
  v_listing text;
BEGIN
  IF _user_id IS NULL OR _idempotency_key IS NULL OR _encrypted_email IS NULL OR _email_hash IS NULL
     OR _agent_email_hash IS NULL OR _subject IS NULL OR _dry_run IS NULL
     OR num_nonnulls(_contact_id, _lead_id) <> 1 THEN
    RAISE EXCEPTION 'begin_client_email_send is missing an argument' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT coalesce(
    (_category = 'marketing' AND _purpose <> 'requested_reply')
    OR (_category = 'transactional' AND _purpose = 'requested_reply'), false) THEN
    RETURN jsonb_build_object('state', 'refused', 'reason', 'invalid_request');
  END IF;

  IF _purpose = 'listing_match' THEN
    v_listing := substring(_idempotency_key FROM '^listing:([0-9a-f-]{36}):[0-9a-f-]{36}$');
    IF v_listing IS NULL THEN
      RETURN jsonb_build_object('state', 'refused', 'reason', 'invalid_request');
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('client_email:' || _user_id::text || ':' || _idempotency_key, 0));

  SELECT * INTO v_send FROM public.client_email_sends
   WHERE user_id = _user_id AND idempotency_key = _idempotency_key
   FOR UPDATE;
  v_known := FOUND;

  IF v_known THEN
    -- One key, one email to one client. A key used for somebody else is the
    -- caller's bug, and "already sent" would hide it.
    IF v_send.purpose <> _purpose
       OR (v_send.contact_id IS NOT NULL AND v_send.contact_id IS DISTINCT FROM _contact_id)
       OR (v_send.lead_id IS NOT NULL AND v_send.lead_id IS DISTINCT FROM _lead_id) THEN
      RETURN jsonb_build_object('state', 'refused', 'reason', 'key_reused');
    END IF;
    IF v_send.status = 'sent' THEN
      RETURN jsonb_build_object('state', 'sent', 'send_id', v_send.id);
    END IF;
    IF v_send.status = 'sending' AND v_send.updated_at > now() - interval '5 minutes' THEN
      RETURN jsonb_build_object('state', 'in_progress', 'send_id', v_send.id);
    END IF;
    IF v_send.status IN ('sending', 'unknown') THEN
      IF v_send.attempted_at <= now() - interval '23 hours' OR v_send.email_hash <> _email_hash THEN
        RETURN jsonb_build_object('state', 'unknown', 'send_id', v_send.id);
      END IF;
      v_resume := true;
    END IF;
  END IF;

  -- The recipient is the agent's, holds the address the caller opened, and is
  -- not a lead the plan has locked or a contact made from one.
  IF _contact_id IS NOT NULL THEN
    SELECT encrypted_email, encrypted_phone INTO v_email, v_phone
      FROM public.contacts WHERE id = _contact_id AND user_id = _user_id;
    IF NOT FOUND THEN
      v_reason := 'recipient_not_found';
    ELSIF EXISTS (SELECT 1 FROM public.locked_lead_ciphertexts(_user_id, ARRAY[v_email, v_phone])) THEN
      v_reason := 'lead_locked';
    END IF;
  ELSE
    SELECT encrypted_email INTO v_email
      FROM public.leads WHERE id = _lead_id AND user_id = _user_id AND NOT is_sample;
    IF NOT FOUND THEN
      v_reason := 'recipient_not_found';
    ELSIF EXISTS (SELECT 1 FROM public.locked_lead_ids(_user_id, ARRAY[_lead_id])) THEN
      v_reason := 'lead_locked';
    END IF;
  END IF;
  IF v_reason IS NULL AND v_email IS DISTINCT FROM _encrypted_email THEN
    v_reason := 'recipient_changed';
  END IF;
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('state', 'refused', 'reason', v_reason);
  END IF;

  v_standing := public.client_email_standing(_user_id, _email_hash, _agent_email_hash);
  IF v_standing ->> 'suppressed' IN ('bounce', 'complaint') THEN
    RETURN jsonb_build_object('state', 'refused', 'reason', 'suppressed');
  END IF;

  IF _category = 'marketing' THEN
    v_reason := CASE
      WHEN v_standing ->> 'suppressed' IS NOT NULL THEN 'suppressed'
      WHEN v_standing ->> 'opted_out_at' IS NOT NULL THEN 'unsubscribed'
      WHEN v_standing ->> 'consent' IS NULL THEN 'no_consent'
      WHEN NOT EXISTS (SELECT 1 FROM public.client_email_settings WHERE user_id = _user_id)
        THEN 'no_postal_address'
    END;
  ELSIF NOT EXISTS (
    -- A reply needs something to reply to: an enquiry this same address sent
    -- the agent in the last 30 days. email_hash is only ever written by
    -- submit-lead, so a lead the agent typed in is not one.
    SELECT 1 FROM public.leads l
     WHERE l.id = _answers_lead_id
       AND l.user_id = _user_id
       AND l.email_hash = _email_hash
       AND NOT l.is_sample
       AND l.created_at > now() - interval '30 days'
       AND NOT EXISTS (SELECT 1 FROM public.locked_lead_ids(_user_id, ARRAY[l.id]))
  ) THEN
    v_reason := 'no_enquiry';
  END IF;
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('state', 'refused', 'reason', v_reason);
  END IF;

  -- One listing, one email per address (US-709). The lock makes a second client
  -- with the same address wait for the first one's row. Always taken after the
  -- key's own lock, so two calls cannot wait on each other.
  IF v_listing IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('client_email_listing:' || _user_id::text || ':' || v_listing || ':' || _email_hash, 0));
    IF EXISTS (
      SELECT 1 FROM public.client_email_sends s
       WHERE s.user_id = _user_id
         AND s.purpose = 'listing_match'
         AND s.status <> 'failed'
         AND s.email_hash = _email_hash
         AND left(s.idempotency_key, 44) = 'listing:' || v_listing
         AND s.id IS DISTINCT FROM v_send.id
    ) THEN
      RETURN jsonb_build_object('state', 'refused', 'reason', 'same_address');
    END IF;
  END IF;

  IF v_resume THEN
    IF _dry_run THEN
      RETURN jsonb_build_object('state', 'allowed');
    END IF;
    UPDATE public.client_email_sends
       SET status = 'sending', uncertain = true, updated_at = now()
     WHERE id = v_send.id;
    RETURN jsonb_build_object('state', 'claimed', 'send_id', v_send.id, 'attempt', v_send.attempt);
  END IF;

  IF _dry_run THEN
    v_limit := public.plan_limit(_user_id, 'emails_per_month');
    v_quota := jsonb_build_object('limit', v_limit, 'allowed',
      v_limit = -1 OR public.plan_usage(_user_id, 'emails_per_month') < v_limit);
  ELSE
    v_quota := public.consume_plan_quota(_user_id, 'emails_per_month', 1);
  END IF;
  IF (v_quota ->> 'allowed')::boolean IS NOT TRUE THEN
    RETURN jsonb_build_object('state', 'refused', 'reason',
      CASE WHEN (v_quota ->> 'limit')::integer = 0 THEN 'not_in_plan' ELSE 'quota_used' END);
  END IF;
  IF _dry_run THEN
    RETURN jsonb_build_object('state', 'allowed');
  END IF;

  IF v_known THEN
    -- It failed outright and was refunded, so this is a new attempt.
    UPDATE public.client_email_sends
       SET status = 'sending', attempt = attempt + 1, attempted_at = now(), updated_at = now(),
           uncertain = false, error_code = NULL, provider_id = NULL,
           email_hash = _email_hash, agent_email_hash = _agent_email_hash, subject = _subject
     WHERE id = v_send.id
    RETURNING * INTO v_send;
  ELSE
    INSERT INTO public.client_email_sends (
      user_id, idempotency_key, contact_id, lead_id, email_hash, agent_email_hash, category, purpose, subject
    ) VALUES (
      _user_id, _idempotency_key, _contact_id, _lead_id, _email_hash, _agent_email_hash, _category, _purpose, _subject
    )
    RETURNING * INTO v_send;
  END IF;
  RETURN jsonb_build_object('state', 'claimed', 'send_id', v_send.id, 'attempt', v_send.attempt);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.begin_client_email_send(uuid, text, uuid, uuid, text, text, text, text, text, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_client_email_send(uuid, text, uuid, uuid, text, text, text, text, text, uuid, text, boolean)
  TO service_role;
