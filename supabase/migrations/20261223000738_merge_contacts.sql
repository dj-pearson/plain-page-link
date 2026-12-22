-- US-681: merge two client records that turn out to be one person.
--
-- merge_contacts() runs as the agent, so row level security and the column
-- grants hold for everything it reads and moves. What the agent may not write
-- (the email log, opt-outs, runs) is moved by carry_client_email_records(),
-- the one part with the owner's rights.
--
-- Numbered after US-717 and US-724, whose contacts.touch_never and
-- contacts.referred_by_contact_id it reads.

-- ---------------------------------------------------------------------------
-- carry_client_email_records: consent, opt-outs, sends and follow-up runs.
--
-- Opt-outs and consent are matched by the address, not by the record. So an
-- opt-out is copied to the address the merged record keeps: it is the same
-- person, and they asked. Consent is not: they agreed at one address only.
-- Returns whether the person had opted out.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.carry_client_email_records(
  p_keep_id uuid,
  p_remove_id uuid,
  p_email_from_removed boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_keep record;
  v_remove record;
  v_optout record;
  v_hash text;
  v_opted_out boolean := false;
BEGIN
  SELECT encrypted_email, email_hash, lookup_hashed_at INTO v_keep
    FROM public.contacts WHERE id = p_keep_id AND user_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This client no longer exists.' USING ERRCODE = 'check_violation', DETAIL = 'merge_not_found';
  END IF;
  SELECT encrypted_email, email_hash, lookup_hashed_at INTO v_remove
    FROM public.contacts WHERE id = p_remove_id AND user_id = v_uid FOR UPDATE;
  IF NOT FOUND OR p_keep_id = p_remove_id THEN
    RAISE EXCEPTION 'This client no longer exists.' USING ERRCODE = 'check_violation', DETAIL = 'merge_not_found';
  END IF;

  IF EXISTS (SELECT 1 FROM public.client_email_optouts WHERE user_id = v_uid) THEN
    -- An address not fingerprinted yet cannot be compared, and guessing could
    -- lose an opt-out. pii-crypto fingerprints it when asked.
    IF (v_keep.encrypted_email IS NOT NULL AND v_keep.lookup_hashed_at IS NULL)
       OR (v_remove.encrypted_email IS NOT NULL AND v_remove.lookup_hashed_at IS NULL) THEN
      RAISE EXCEPTION 'These records are still being checked. Please try again in a minute.'
        USING ERRCODE = 'check_violation', DETAIL = 'merge_not_ready';
    END IF;

    SELECT agent_email_hash, method INTO v_optout
      FROM public.client_email_optouts
     WHERE user_id = v_uid
       AND (contact_id IN (p_keep_id, p_remove_id) OR email_hash IN (v_keep.email_hash, v_remove.email_hash))
     ORDER BY created_at
     LIMIT 1;
    v_opted_out := FOUND;
    v_hash := CASE WHEN p_email_from_removed THEN v_remove.email_hash ELSE v_keep.email_hash END;
    IF v_opted_out AND v_hash IS NOT NULL THEN
      INSERT INTO public.client_email_optouts (user_id, email_hash, agent_email_hash, method, contact_id)
      VALUES (v_uid, v_hash, v_optout.agent_email_hash, v_optout.method, p_keep_id)
      ON CONFLICT (user_id, email_hash) DO NOTHING;
    END IF;
  END IF;

  UPDATE public.client_email_optouts SET contact_id = p_keep_id WHERE contact_id = p_remove_id AND user_id = v_uid;
  UPDATE public.client_email_consents SET contact_id = p_keep_id WHERE contact_id = p_remove_id AND user_id = v_uid;
  UPDATE public.workflow_executions SET contact_id = p_keep_id WHERE contact_id = p_remove_id AND user_id = v_uid;
  -- A listing already sent to this person stays sent: its key names the record.
  UPDATE public.client_email_sends s
     SET contact_id = p_keep_id,
         idempotency_key = CASE
           WHEN s.status = 'sent' AND s.purpose = 'listing_match'
             AND right(s.idempotency_key, 37) = ':' || p_remove_id::text
             AND NOT EXISTS (
               SELECT 1 FROM public.client_email_sends k
                WHERE k.user_id = v_uid
                  AND k.idempotency_key = left(s.idempotency_key, -36) || p_keep_id::text)
           THEN left(s.idempotency_key, -36) || p_keep_id::text
           ELSE s.idempotency_key END
   WHERE s.contact_id = p_remove_id AND s.user_id = v_uid;

  RETURN v_opted_out;
END;
$function$;

-- ---------------------------------------------------------------------------
-- merge_contacts: all of it, or none.
--
-- p_take names what to take from the removed record where both have a value:
-- name, email, phone, relationship, preferred_contact, address (the four
-- address columns together), occupation, employer, referred_by,
-- referred_by_contact_id, source, touch_frequency_days (with touch_never). Everything else keeps the kept record's value, and a
-- value only one record has is always kept. Family, tags, interests and notes
-- are put together, never chosen between.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.merge_contacts(
  p_keep_id uuid,
  p_remove_id uuid,
  p_take text[] DEFAULT '{}'
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_take text[] := coalesce(p_take, '{}');
  k record;
  r record;
  v_opted_out boolean;
  v_notes text;
  v_address_from_removed boolean;
  v_touch_from_removed boolean;
  v_kept_referrer uuid;
  v_removed_referrer uuid;
BEGIN
  IF NOT v_take <@ ARRAY['name', 'email', 'phone', 'relationship', 'preferred_contact', 'address', 'occupation',
                         'employer', 'referred_by', 'referred_by_contact_id', 'source', 'touch_frequency_days'] THEN
    RAISE EXCEPTION 'merge_contacts: unknown field in %', v_take USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Locked in one order whichever way round two calls ask.
  PERFORM id FROM public.contacts
    WHERE id IN (p_keep_id, p_remove_id) AND user_id = v_uid ORDER BY id FOR UPDATE;

  SELECT id, lead_id, first_name, last_name, encrypted_email, encrypted_phone, relationship, preferred_contact,
         address, city, state, zip_code, occupation, employer, referred_by, source, household, interests, tags,
         notes, touch_frequency_days, touch_never, referred_by_contact_id, last_contacted_at
    INTO k FROM public.contacts WHERE id = p_keep_id AND user_id = v_uid;
  SELECT id, lead_id, first_name, last_name, encrypted_email, encrypted_phone, relationship, preferred_contact,
         address, city, state, zip_code, occupation, employer, referred_by, source, household, interests, tags,
         notes, touch_frequency_days, touch_never, referred_by_contact_id, last_contacted_at
    INTO r FROM public.contacts WHERE id = p_remove_id AND user_id = v_uid;
  IF k.id IS NULL OR r.id IS NULL OR k.id = r.id THEN
    RAISE EXCEPTION 'One of these clients no longer exists. Nothing was changed.'
      USING ERRCODE = 'check_violation', DETAIL = 'merge_not_found';
  END IF;

  v_notes := CASE
    WHEN coalesce(btrim(r.notes), '') = '' OR btrim(r.notes) = btrim(k.notes) THEN k.notes
    WHEN coalesce(btrim(k.notes), '') = '' THEN r.notes
    ELSE k.notes || E'\n\n' || r.notes END;
  IF length(v_notes) > 10000 THEN
    RAISE EXCEPTION 'The notes on these two records are too long to put together. Shorten one of them first.'
      USING ERRCODE = 'check_violation', DETAIL = 'merge_notes_too_long';
  END IF;

  v_opted_out := public.carry_client_email_records(
    k.id, r.id, r.encrypted_email IS NOT NULL AND (k.encrypted_email IS NULL OR 'email' = ANY (v_take)));

  UPDATE public.deals SET contact_id = k.id WHERE contact_id = r.id AND user_id = v_uid;
  UPDATE public.contact_leads SET contact_id = k.id WHERE contact_id = r.id AND user_id = v_uid;
  UPDATE public.appointments SET contact_id = k.id WHERE contact_id = r.id AND user_id = v_uid;
  -- The same date on both would be reminded about twice.
  DELETE FROM public.contact_key_dates d
   WHERE d.contact_id = r.id AND d.user_id = v_uid AND d.deal_id IS NULL
     AND EXISTS (
       SELECT 1 FROM public.contact_key_dates o
        WHERE o.contact_id = k.id AND o.user_id = v_uid
          AND o.kind = d.kind AND o.event_date = d.event_date AND o.year_known = d.year_known
          AND o.recurs_annually = d.recurs_annually
          AND lower(btrim(o.label)) = lower(btrim(d.label))
          AND lower(btrim(coalesce(o.person_name, ''))) = lower(btrim(coalesce(d.person_name, '')))
          AND (coalesce(btrim(d.notes), '') = '' OR d.notes = o.notes));
  UPDATE public.contact_key_dates SET contact_id = k.id WHERE contact_id = r.id AND user_id = v_uid;
  UPDATE public.contact_interactions SET contact_id = k.id WHERE contact_id = r.id AND user_id = v_uid;

  -- Whoever the removed record sent was sent by the kept one. If one of the two
  -- sent the other, that is nobody now (US-724).
  UPDATE public.contacts SET referred_by_contact_id = k.id
   WHERE referred_by_contact_id = r.id AND id <> k.id AND user_id = v_uid;
  v_kept_referrer := nullif(k.referred_by_contact_id, r.id);
  v_removed_referrer := nullif(r.referred_by_contact_id, k.id);

  -- Before the update: one client per lead (contacts_one_per_lead).
  DELETE FROM public.contacts WHERE id = r.id AND user_id = v_uid;

  v_address_from_removed := num_nonnulls(r.address, r.city, r.state, r.zip_code) > 0
    AND ('address' = ANY (v_take) OR num_nonnulls(k.address, k.city, k.state, k.zip_code) = 0);

  -- "Never remind me" is a choice as much as a number is (US-717), so the two
  -- columns move together.
  v_touch_from_removed := (r.touch_frequency_days IS NOT NULL OR r.touch_never)
    AND ('touch_frequency_days' = ANY (v_take) OR (k.touch_frequency_days IS NULL AND NOT k.touch_never));

  UPDATE public.contacts SET
    lead_id = coalesce(k.lead_id, r.lead_id),
    first_name = CASE WHEN 'name' = ANY (v_take) THEN r.first_name ELSE k.first_name END,
    last_name = CASE WHEN 'name' = ANY (v_take) THEN r.last_name ELSE k.last_name END,
    encrypted_email = CASE WHEN 'email' = ANY (v_take) THEN coalesce(r.encrypted_email, k.encrypted_email)
      ELSE coalesce(k.encrypted_email, r.encrypted_email) END,
    encrypted_phone = CASE WHEN 'phone' = ANY (v_take) THEN coalesce(r.encrypted_phone, k.encrypted_phone)
      ELSE coalesce(k.encrypted_phone, r.encrypted_phone) END,
    relationship = CASE WHEN 'relationship' = ANY (v_take) THEN r.relationship ELSE k.relationship END,
    preferred_contact = CASE WHEN 'preferred_contact' = ANY (v_take) THEN coalesce(r.preferred_contact, k.preferred_contact)
      ELSE coalesce(k.preferred_contact, r.preferred_contact) END,
    address = CASE WHEN v_address_from_removed THEN r.address ELSE k.address END,
    city = CASE WHEN v_address_from_removed THEN r.city ELSE k.city END,
    state = CASE WHEN v_address_from_removed THEN r.state ELSE k.state END,
    zip_code = CASE WHEN v_address_from_removed THEN r.zip_code ELSE k.zip_code END,
    occupation = CASE WHEN 'occupation' = ANY (v_take) THEN coalesce(r.occupation, k.occupation)
      ELSE coalesce(k.occupation, r.occupation) END,
    employer = CASE WHEN 'employer' = ANY (v_take) THEN coalesce(r.employer, k.employer)
      ELSE coalesce(k.employer, r.employer) END,
    referred_by = CASE WHEN 'referred_by' = ANY (v_take) THEN coalesce(r.referred_by, k.referred_by)
      ELSE coalesce(k.referred_by, r.referred_by) END,
    referred_by_contact_id = CASE WHEN 'referred_by_contact_id' = ANY (v_take)
      THEN coalesce(v_removed_referrer, v_kept_referrer) ELSE coalesce(v_kept_referrer, v_removed_referrer) END,
    source = CASE WHEN 'source' = ANY (v_take) THEN coalesce(r.source, k.source)
      ELSE coalesce(k.source, r.source) END,
    touch_frequency_days = CASE WHEN v_touch_from_removed THEN r.touch_frequency_days ELSE k.touch_frequency_days END,
    touch_never = CASE WHEN v_touch_from_removed THEN r.touch_never ELSE k.touch_never END,
    -- The same family member on both is one, unless the notes about them differ.
    household = k.household || coalesce((
      SELECT jsonb_agg(m ORDER BY n) FROM jsonb_array_elements(r.household) WITH ORDINALITY AS e(m, n)
       WHERE NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(k.household) AS o(m2)
          WHERE lower(btrim(o.m2 ->> 'name')) = lower(btrim(e.m ->> 'name'))
            AND o.m2 ->> 'relation' IS NOT DISTINCT FROM e.m ->> 'relation'
            AND (coalesce(e.m ->> 'notes', '') = '' OR e.m ->> 'notes' = o.m2 ->> 'notes'))), '[]'::jsonb),
    interests = k.interests || ARRAY(
      SELECT x FROM unnest(r.interests) WITH ORDINALITY AS e(x, n)
       WHERE lower(x) NOT IN (SELECT lower(y) FROM unnest(k.interests) AS y) ORDER BY n),
    tags = k.tags || ARRAY(
      SELECT x FROM unnest(r.tags) WITH ORDINALITY AS e(x, n)
       WHERE lower(x) NOT IN (SELECT lower(y) FROM unnest(k.tags) AS y) ORDER BY n),
    notes = v_notes,
    last_contacted_at = greatest(k.last_contacted_at, r.last_contacted_at)
  WHERE id = k.id AND user_id = v_uid;

  RETURN jsonb_build_object('opted_out', v_opted_out);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.carry_client_email_records(uuid, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.carry_client_email_records(uuid, uuid, boolean) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.merge_contacts(uuid, uuid, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merge_contacts(uuid, uuid, text[]) TO authenticated;

COMMENT ON FUNCTION public.merge_contacts(uuid, uuid, text[]) IS
  'US-681: merges the caller''s second contact into the first and deletes it, in one transaction. p_take lists the fields to take from the one being removed.';
COMMENT ON FUNCTION public.carry_client_email_records(uuid, uuid, boolean) IS
  'US-681: moves email consent, opt-outs, sends and follow-up runs between two of the caller''s own contacts, and extends an opt-out to the address kept. Called by merge_contacts.';
