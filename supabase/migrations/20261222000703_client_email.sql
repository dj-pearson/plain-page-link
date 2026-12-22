-- US-703: email a client in the agent's name.
--
-- Everything that decides whether a client may be emailed lives in the database
-- and is asked in one call, begin_client_email_send(), in the transaction that
-- charges the plan and records the send. supabase/functions/_shared/client-email.ts
-- is its only caller. A database without this migration has no such function, so
-- nothing is sent.
--
--   client_email_settings  the agent's postal address (CAN-SPAM needs one)
--   client_email_consents  who agreed to marketing email, when, where, and the
--                          exact words they agreed to. Append only.
--   client_email_optouts   who asked one agent to stop
--   client_email_sends     every send, one row per idempotency key
--
-- People are matched on the keyed hash of their address (emailLookupHash, as
-- leads.email_hash and contacts.email_hash), never on a contact id: an opt-out
-- has to hold when the client is deleted and imported again, and consent must
-- not follow a contact whose address the agent has since changed.
--
-- Nobody gets consent from this migration. Existing leads and clients recorded
-- none, so marketing email to them is refused until it is recorded.
--
-- Account deletion: settings, consents and sends go with the agent. An opt-out
-- stays with user_id, contact_id and lead_id emptied, leaving two keyed hashes
-- (the client's address, the agent's account address) and a date. The person's
-- request has no expiry, and it is matched again if the same agent opens a new
-- account. email_suppressions (bounces, complaints) names no agent and stays.

-- ---------------------------------------------------------------------------
-- The agent's postal address
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.client_email_settings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  street text NOT NULL CHECK (length(btrim(street)) BETWEEN 3 AND 120 AND street !~ '[[:cntrl:]]'),
  city text NOT NULL CHECK (length(btrim(city)) BETWEEN 2 AND 80 AND city !~ '[[:cntrl:]]'),
  region text NOT NULL CHECK (length(btrim(region)) BETWEEN 2 AND 60 AND region !~ '[[:cntrl:]]'),
  postal_code text NOT NULL CHECK (length(btrim(postal_code)) BETWEEN 3 AND 12 AND postal_code !~ '[[:cntrl:]]'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.client_email_settings IS
  'US-703: the postal address printed at the bottom of every email an agent sends a client. Private to the agent until they send one.';

ALTER TABLE public.client_email_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_email_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.client_email_settings TO authenticated;
GRANT ALL ON public.client_email_settings TO service_role;

DROP POLICY IF EXISTS "Agents manage their own client email settings" ON public.client_email_settings;
CREATE POLICY "Agents manage their own client email settings"
  ON public.client_email_settings FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP TRIGGER IF EXISTS trg_client_email_settings_updated_at ON public.client_email_settings;
CREATE TRIGGER trg_client_email_settings_updated_at
  BEFORE UPDATE ON public.client_email_settings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ---------------------------------------------------------------------------
-- Consent
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.client_email_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email_hash text NOT NULL,
  -- 'form': the person ticked the box. 'agent': the agent says they agreed.
  source text NOT NULL CHECK (source IN ('form', 'agent')),
  -- Which form ('contact_form', 'open_house', ...), or how the agent got it
  -- ('in_person', 'phone', ...).
  origin text NOT NULL CHECK (origin ~ '^[a-z][a-z_]{1,39}$'),
  wording_version text NOT NULL CHECK (length(wording_version) BETWEEN 1 AND 40),
  wording text NOT NULL CHECK (length(wording) BETWEEN 1 AND 1000),
  -- When the person agreed; recorded_at is when we were told.
  agreed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  lead_id uuid REFERENCES public.leads(id) ON DELETE SET NULL,
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS client_email_consents_person_idx
  ON public.client_email_consents (user_id, email_hash, agreed_at DESC);
CREATE INDEX IF NOT EXISTS client_email_consents_lead_idx
  ON public.client_email_consents (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS client_email_consents_contact_idx
  ON public.client_email_consents (contact_id) WHERE contact_id IS NOT NULL;

COMMENT ON TABLE public.client_email_consents IS
  'US-703: agreement to marketing email from one agent, with the exact words agreed to. Written by submit-lead and client-consent only; the agent can read it, never write it.';

-- ---------------------------------------------------------------------------
-- Opt-outs from one agent
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.client_email_optouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  email_hash text NOT NULL,
  agent_email_hash text NOT NULL,
  -- 'link' and 'one_click': the person. 'agent': they told the agent.
  method text NOT NULL CHECK (method IN ('link', 'one_click', 'agent')),
  created_at timestamptz NOT NULL DEFAULT now(),
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  lead_id uuid REFERENCES public.leads(id) ON DELETE SET NULL,
  UNIQUE (user_id, email_hash)
);

CREATE INDEX IF NOT EXISTS client_email_optouts_person_idx
  ON public.client_email_optouts (email_hash);
CREATE INDEX IF NOT EXISTS client_email_optouts_contact_idx
  ON public.client_email_optouts (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS client_email_optouts_lead_idx
  ON public.client_email_optouts (lead_id) WHERE lead_id IS NOT NULL;

COMMENT ON TABLE public.client_email_optouts IS
  'US-703: people who asked one agent to stop marketing email, by keyed hash. Survives the contact and the agent''s account. The agent can read their own rows and change none.';

-- ---------------------------------------------------------------------------
-- The send log
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.client_email_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  lead_id uuid REFERENCES public.leads(id) ON DELETE SET NULL,
  email_hash text NOT NULL,
  -- Copied onto the opt-out this email's unsubscribe link makes.
  agent_email_hash text NOT NULL,
  category text NOT NULL,
  purpose text NOT NULL CHECK (purpose ~ '^[a-z][a-z_]{1,39}$'),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  -- 'unknown': the provider may have accepted it and we never heard back.
  status text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'failed', 'unknown')),
  attempt integer NOT NULL DEFAULT 1,
  -- When this attempt was first handed to the provider. Its duplicate check
  -- lasts 24 hours from then.
  attempted_at timestamptz NOT NULL DEFAULT now(),
  -- An earlier try of this same attempt may have been accepted.
  uncertain boolean NOT NULL DEFAULT false,
  provider_id text,
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 60),
  timeline_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (user_id, idempotency_key),
  -- The one thing that may skip consent. A new one needs a migration.
  CONSTRAINT client_email_sends_category CHECK (
    (category = 'marketing' AND purpose <> 'requested_reply')
    OR (category = 'transactional' AND purpose = 'requested_reply')
  )
);

CREATE INDEX IF NOT EXISTS client_email_sends_contact_idx
  ON public.client_email_sends (contact_id, created_at DESC) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS client_email_sends_lead_idx
  ON public.client_email_sends (lead_id, created_at DESC) WHERE lead_id IS NOT NULL;

COMMENT ON TABLE public.client_email_sends IS
  'US-703: every email sent to a client in an agent''s name. Holds the subject, never the address or the body. Written by begin_/finish_client_email_send only.';

-- ---------------------------------------------------------------------------
-- Agents read their own rows, without the hashes, and write none. The hashes
-- stay out of the browser as on leads and contacts (US-559): equal hashes mean
-- equal addresses, which would let an agent match a locked lead.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_email_consents', 'client_email_optouts', 'client_email_sends'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS "Agents read their own rows" ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY "Agents read their own rows" ON public.%I FOR SELECT TO authenticated USING (auth.uid() = user_id)', t);
  END LOOP;
END $$;

GRANT SELECT (id, user_id, source, origin, wording_version, wording, agreed_at, recorded_at, lead_id, contact_id)
  ON public.client_email_consents TO authenticated;
GRANT SELECT (id, user_id, method, created_at, contact_id, lead_id)
  ON public.client_email_optouts TO authenticated;
GRANT SELECT (id, user_id, contact_id, lead_id, category, purpose, subject, status, error_code, created_at, sent_at)
  ON public.client_email_sends TO authenticated;

-- ---------------------------------------------------------------------------
-- client_email_standing: what is on record for one person and one agent.
--
-- Consent given on a lead the agent's plan has locked is left out. The lead may
-- not be emailed, and reporting it would confirm a locked lead's address to an
-- agent who typed a guess into a contact (US-254).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.client_email_standing(_user_id uuid, _email_hash text, _agent_email_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public, extensions, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'suppressed', (SELECT s.method FROM public.email_suppressions s WHERE s.email_hash = _email_hash),
    'opted_out_at', (
      SELECT min(o.created_at) FROM public.client_email_optouts o
       WHERE o.email_hash = _email_hash
         AND (o.user_id = _user_id OR o.agent_email_hash = _agent_email_hash)
    ),
    'consent', (
      SELECT jsonb_build_object('source', c.source, 'origin', c.origin, 'agreed_at', c.agreed_at)
        FROM public.client_email_consents c
       WHERE c.user_id = _user_id
         AND c.email_hash = _email_hash
         AND (c.lead_id IS NULL
              OR NOT EXISTS (SELECT 1 FROM public.locked_lead_ids(_user_id, ARRAY[c.lead_id])))
       ORDER BY c.agreed_at DESC
       LIMIT 1
    )
  );
$function$;

-- ---------------------------------------------------------------------------
-- begin_client_email_send: may this email go, and if so, charge and record it.
--
-- Returns {"state": ...}:
--   claimed       charged and recorded; send it, then call finish_
--   sent          this key was already sent
--   in_progress   this key is being sent now
--   unknown       this key may have been sent; it is not sent again
--   allowed       _dry_run only: it would be sent
--   refused       with "reason"; nothing charged or recorded
--
-- A key left 'sending' or 'unknown' may be tried again for 23 hours. The caller
-- repeats the provider's own idempotency key, so a first try that did get
-- through is not delivered twice. After that the provider has forgotten the key
-- and the only safe answer is not to send. It is not charged again.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- finish_client_email_send: what the provider said. Refunds a definite failure
-- and writes the client's timeline, once however often it is called. Returns
-- the status recorded, or NULL when there was nothing to finish.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finish_client_email_send(
  _send_id uuid,
  _attempt integer,
  _outcome text,
  _provider_id text DEFAULT NULL,
  _error_code text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_send public.client_email_sends%ROWTYPE;
  v_status text := _outcome;
  v_timeline uuid;
  v_text text;
BEGIN
  IF _outcome IS NULL OR _outcome NOT IN ('sent', 'failed', 'unknown') THEN
    RAISE EXCEPTION 'finish_client_email_send: % is not an outcome', _outcome USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_send FROM public.client_email_sends WHERE id = _send_id FOR UPDATE;
  IF NOT FOUND OR v_send.status <> 'sending' OR v_send.attempt <> _attempt THEN
    RETURN NULL;
  END IF;

  -- The provider refusing a repeat says nothing about the first try.
  IF v_status = 'failed' AND v_send.uncertain THEN
    v_status := 'unknown';
  END IF;

  IF v_status = 'failed' THEN
    PERFORM public.consume_plan_quota(v_send.user_id, 'emails_per_month', -1);
  ELSE
    v_timeline := coalesce(v_send.timeline_id, gen_random_uuid());
    v_text := CASE v_status
      WHEN 'sent' THEN 'Sent through AgentBio: '
      ELSE 'Sent through AgentBio, delivery not confirmed: '
    END || v_send.subject;
    IF v_send.timeline_id IS NOT NULL THEN
      UPDATE public.contact_interactions SET summary = v_text WHERE id = v_timeline;
      UPDATE public.lead_activities SET title = v_text WHERE id = v_timeline;
    ELSE
      INSERT INTO public.contact_interactions (id, user_id, contact_id, kind, summary)
      SELECT v_timeline, v_send.user_id, c.id, 'email', v_text
        FROM public.contacts c WHERE c.id = v_send.contact_id;
      INSERT INTO public.lead_activities (id, lead_id, user_id, activity_type, title, email_subject, is_internal, metadata)
      SELECT v_timeline, l.id, v_send.user_id, 'email', v_text, v_send.subject, false,
             jsonb_build_object('source', 'client-email', 'send_id', v_send.id, 'purpose', v_send.purpose)
        FROM public.leads l WHERE l.id = v_send.lead_id;
    END IF;
  END IF;

  UPDATE public.client_email_sends
     SET status = v_status,
         provider_id = coalesce(_provider_id, provider_id),
         error_code = CASE WHEN v_status = 'sent' THEN NULL ELSE left(_error_code, 60) END,
         timeline_id = coalesce(v_timeline, timeline_id),
         sent_at = CASE WHEN v_status = 'sent' THEN now() ELSE sent_at END,
         updated_at = now()
   WHERE id = v_send.id;
  RETURN v_status;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.client_email_standing(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.client_email_standing(uuid, text, text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.begin_client_email_send(uuid, text, uuid, uuid, text, text, text, text, text, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_client_email_send(uuid, text, uuid, uuid, text, text, text, text, text, uuid, text, boolean)
  TO service_role;
REVOKE EXECUTE ON FUNCTION public.finish_client_email_send(uuid, integer, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_client_email_send(uuid, integer, text, text, text) TO service_role;

COMMENT ON FUNCTION public.begin_client_email_send(uuid, text, uuid, uuid, text, text, text, text, text, uuid, text, boolean) IS
  'US-703: decides whether an agent may email a client (lock, suppression, opt-out, consent, postal address, plan), charges it and records it. Service role only.';
COMMENT ON FUNCTION public.finish_client_email_send(uuid, integer, text, text, text) IS
  'US-703: records the outcome of a claimed send, refunds a definite failure and writes the client''s timeline. Service role only.';
COMMENT ON FUNCTION public.client_email_standing(uuid, text, text) IS
  'US-703: suppression, opt-out and consent on record for one address and one agent. Service role only.';
