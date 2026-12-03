-- US-695 (PQC 4): re-wrap every enc:v1 value as enc:v2, and report what is left.
--
-- The job is scheduled-maintenance's pii_rewrap task (_shared/pii-rewrap.ts).
-- It decrypts each enc:v1 value, encrypts it as enc:v2 bound to its row, and
-- hands the pair to apply_pii_rewrap(), which swaps it in only while the
-- column still holds the old value. An edit made meanwhile wins; the row is
-- picked up on a later run. Running it again finds nothing to do.
--
-- 1. pii_rewrap_skip(old, new): true only for an UPDATE made inside
--    apply_pii_rewrap (a transaction-local flag) that changes nothing but
--    encrypted columns, each from enc:v1 to enc:v2. For such an update
--    updated_at is not bumped (a re-wrap is not an edit), the per-row audit
--    row is skipped (one audit event per batch instead), and the contacts
--    lookup fingerprints are kept (the plaintext did not change). Checking the
--    shape of the change, not just the flag, means the flag cannot be used to
--    hide an ordinary edit from the audit log.
-- 2. apply_pii_rewrap(field, rows): compare-and-swap, v1 -> v2 only. For a
--    lead it also records a SHA-256 digest of the retired v1 value in
--    lead_retired_ciphertexts, and locked_lead_ciphertexts (US-254) matches
--    those digests too. v1 is not bound to its row, so a locked lead's old
--    v1 value pasted into a contact after the re-wrap would otherwise open
--    there (the byte-equality check compares against the lead's current
--    value, which is now v2).
-- 3. duplicated_pii_ciphertexts(values): which enc:v1 values occur in more
--    than one cell. Every enc:v1 encryption drew a fresh salt and IV, so a
--    repeated value is a copy, never a coincidence. Copies are what the US-254
--    lock check matches on (a locked lead's ciphertext pasted into a contact);
--    re-wrapping either side would break that match and let the copy open.
--    The job therefore holds every occurrence of a duplicated value back. They
--    are counted in the status report and settled by US-697.
-- 4. get_crypto_migration_status(): per column, how many values are v1, v2,
--    neither (legacy plaintext) and held. Admin only.
--
-- All three functions that take arguments are service-role only.

-- ---------------------------------------------------------------------------
-- 1. Telling a re-wrap from an edit
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.pii_rewrap_skip(_old jsonb, _new jsonb)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, extensions, pg_temp
AS $function$
  -- The flag: transaction-local, set only by apply_pii_rewrap.
  SELECT coalesce(current_setting('agentbio.pii_rewrap', true), '') = 'on'
     -- Nothing but the encrypted columns (and the trigger-maintained
     -- updated_at / next_touch_at) differs ...
     AND (_old - ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret', 'updated_at', 'next_touch_at'])
       = (_new - ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret', 'updated_at', 'next_touch_at'])
     -- ... and every encrypted column that differs went enc:v1 -> enc:v2.
     AND NOT EXISTS (
       SELECT 1
         FROM unnest(ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret']) AS k(col)
        WHERE (_old ->> k.col) IS DISTINCT FROM (_new ->> k.col)
          AND NOT (coalesce(_old ->> k.col, '') LIKE 'enc:v1:%' AND coalesce(_new ->> k.col, '') LIKE 'enc:v2:%')
     );
$function$;

COMMENT ON FUNCTION public.pii_rewrap_skip(jsonb, jsonb) IS
  'US-695: true for an UPDATE inside apply_pii_rewrap that only moves encrypted columns from enc:v1 to enc:v2. Triggers use it to tell a key re-wrap (same plaintext) from an edit.';

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
    -- US-695: a key re-wrap is not an edit.
    IF TG_OP = 'UPDATE' AND current_setting('agentbio.pii_rewrap', true) = 'on' THEN
        IF public.pii_rewrap_skip(to_jsonb(OLD), to_jsonb(NEW)) THEN
            RETURN NEW;
        END IF;
    END IF;
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.audit_table_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_user_id UUID;
    v_resource_id TEXT;
    v_details JSONB;
    v_row JSONB;
    v_old JSONB;
BEGIN
    -- US-695: a key re-wrap rewrites ciphertext only; apply_pii_rewrap logs
    -- one event per batch instead of one per row.
    IF TG_OP = 'UPDATE' AND current_setting('agentbio.pii_rewrap', true) = 'on' THEN
        IF public.pii_rewrap_skip(to_jsonb(OLD), to_jsonb(NEW)) THEN
            RETURN NEW;
        END IF;
    END IF;

    v_user_id := auth.uid();

    IF (TG_OP = 'DELETE') THEN
        v_row := public.redact_audit_row(to_jsonb(OLD));
        v_resource_id := OLD.id::text;
        v_details := jsonb_build_object('old', v_row);
    ELSIF (TG_OP = 'UPDATE') THEN
        v_row := public.redact_audit_row(to_jsonb(NEW));
        v_old := public.redact_audit_row(to_jsonb(OLD));
        v_resource_id := NEW.id::text;
        v_details := jsonb_build_object('old', v_old, 'new', v_row);
    ELSE -- INSERT
        v_row := public.redact_audit_row(to_jsonb(NEW));
        v_resource_id := NEW.id::text;
        v_details := jsonb_build_object('new', v_row);
    END IF;

    -- Best-effort subject: authenticated user, else the row's owner. Both keys
    -- survive redaction, which is why this still works.
    IF v_user_id IS NULL THEN
        v_user_id := COALESCE(
            (v_row->>'user_id')::uuid,
            (v_row->>'id')::uuid
        );
    END IF;

    PERFORM log_audit_event(
        p_user_id        => v_user_id,
        p_action         => lower(TG_OP) || '_' || TG_TABLE_NAME,
        p_status         => 'success',
        p_resource_type  => TG_TABLE_NAME,
        p_resource_id    => v_resource_id,
        p_ip_address     => NULL,
        p_user_agent     => NULL,
        p_details        => v_details,
        p_risk_level     => 'low',
        p_actor_id       => auth.uid()
    );

    IF (TG_OP = 'DELETE') THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.contacts_guard_lookup_hashes()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.email_hash := NULL;
      NEW.phone_hash := NULL;
      NEW.lookup_hashed_at := NULL;
    ELSE
      NEW.email_hash := OLD.email_hash;
      NEW.phone_hash := OLD.phone_hash;
      NEW.lookup_hashed_at := OLD.lookup_hashed_at;
    END IF;
  END IF;

  -- US-695: a re-wrap does not change the plaintext, so the fingerprints
  -- computed from it stay valid.
  IF TG_OP = 'UPDATE' AND current_setting('agentbio.pii_rewrap', true) = 'on' THEN
    IF public.pii_rewrap_skip(to_jsonb(OLD), to_jsonb(NEW)) THEN
      RETURN NEW;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE'
     AND (NEW.encrypted_email IS DISTINCT FROM OLD.encrypted_email
          OR NEW.encrypted_phone IS DISTINCT FROM OLD.encrypted_phone)
     AND NEW.lookup_hashed_at IS NOT DISTINCT FROM OLD.lookup_hashed_at THEN
    NEW.email_hash := NULL;
    NEW.phone_hash := NULL;
    NEW.lookup_hashed_at := NULL;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.contacts_set_next_touch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
BEGIN
  IF NEW.touch_frequency_days IS NULL THEN
    NEW.next_touch_at := NULL;
  ELSE
    NEW.next_touch_at := COALESCE(NEW.last_contacted_at, NEW.created_at, now())
      + make_interval(days => NEW.touch_frequency_days);
  END IF;
  NEW.updated_at := now();
  -- US-695: a key re-wrap is not an edit.
  IF TG_OP = 'UPDATE' AND current_setting('agentbio.pii_rewrap', true) = 'on' THEN
    IF public.pii_rewrap_skip(to_jsonb(OLD), to_jsonb(NEW)) THEN
      NEW.updated_at := OLD.updated_at;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 2a. Retired lead ciphertext, still matched by the US-254 lock check
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.lead_retired_ciphertexts (
  digest bytea PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS lead_retired_ciphertexts_lead_id_idx
  ON public.lead_retired_ciphertexts (lead_id);

COMMENT ON TABLE public.lead_retired_ciphertexts IS
  'US-695: SHA-256 of each enc:v1 value a lead held before it was re-wrapped as enc:v2. locked_lead_ciphertexts matches these, so a locked lead''s old ciphertext pasted into a contact stays refused. Service role only; no browser access.';

ALTER TABLE public.lead_retired_ciphertexts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_retired_ciphertexts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.lead_retired_ciphertexts TO service_role;

CREATE OR REPLACE FUNCTION public.locked_lead_ciphertexts(_user_id uuid, _values text[])
RETURNS SETOF text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_matches uuid[];
BEGIN
  IF _user_id IS NULL OR _values IS NULL OR cardinality(_values) = 0 THEN
    RETURN;
  END IF;

  -- The owner's leads holding one of these values now (US-254), or having
  -- held it as enc:v1 before a re-wrap (US-695).
  SELECT array_agg(DISTINCT m.id) INTO v_matches
    FROM (
      SELECT l.id
        FROM public.leads l
       WHERE l.user_id = _user_id
         AND (l.encrypted_email = ANY(_values) OR l.encrypted_phone = ANY(_values))
      UNION ALL
      SELECT l.id
        FROM unnest(_values) AS v(value)
        JOIN public.lead_retired_ciphertexts r ON r.digest = sha256(convert_to(v.value, 'UTF8'))
        JOIN public.leads l ON l.id = r.lead_id
       WHERE l.user_id = _user_id
    ) AS m;

  IF v_matches IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH locked AS (SELECT public.locked_lead_ids(_user_id, v_matches) AS id)
  SELECT DISTINCT v.value
    FROM public.leads l
   CROSS JOIN LATERAL unnest(ARRAY[l.encrypted_email, l.encrypted_phone]) AS v(value)
   WHERE l.id IN (SELECT id FROM locked)
     AND v.value = ANY(_values)
  UNION
  SELECT v.value
    FROM unnest(_values) AS v(value)
    JOIN public.lead_retired_ciphertexts r ON r.digest = sha256(convert_to(v.value, 'UTF8'))
   WHERE r.lead_id IN (SELECT id FROM locked);
END;
$function$;

COMMENT ON FUNCTION public.locked_lead_ciphertexts(uuid, text[]) IS
  'US-254: the given ciphertexts that belong, or before a US-695 re-wrap belonged, to one of the owner''s locked leads. pii-crypto refuses a contact holding one. Service role only.';

REVOKE EXECUTE ON FUNCTION public.locked_lead_ciphertexts(uuid, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.locked_lead_ciphertexts(uuid, text[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Compare-and-swap, enc:v1 -> enc:v2 only
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.apply_pii_rewrap(_field text, _rows jsonb)
RETURNS SETOF uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_table text;
  v_col text;
  v_key text;
  v_ids uuid[];
  v_olds text[];
  v_count integer;
BEGIN
  CASE _field
    WHEN 'leads.encrypted_email' THEN v_table := 'leads'; v_col := 'encrypted_email'; v_key := 'id';
    WHEN 'leads.encrypted_phone' THEN v_table := 'leads'; v_col := 'encrypted_phone'; v_key := 'id';
    WHEN 'contacts.encrypted_email' THEN v_table := 'contacts'; v_col := 'encrypted_email'; v_key := 'id';
    WHEN 'contacts.encrypted_phone' THEN v_table := 'contacts'; v_col := 'encrypted_phone'; v_key := 'id';
    WHEN 'profiles.phone' THEN v_table := 'profiles'; v_col := 'phone'; v_key := 'id';
    WHEN 'user_mfa_settings.totp_secret' THEN v_table := 'user_mfa_settings'; v_col := 'totp_secret'; v_key := 'user_id';
    ELSE
      RAISE EXCEPTION 'Not an encrypted field: %', _field USING ERRCODE = 'invalid_parameter_value';
  END CASE;

  IF _rows IS NULL OR jsonb_typeof(_rows) <> 'array' THEN
    RAISE EXCEPTION 'rows must be a JSON array' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF jsonb_array_length(_rows) = 0 THEN
    RETURN;
  END IF;
  IF jsonb_array_length(_rows) > 500 THEN
    RAISE EXCEPTION 'At most 500 rows per call' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Only ever v1 -> v2, one entry per row. Anything else is a caller bug,
  -- and the whole batch is refused rather than partly applied.
  IF EXISTS (
    SELECT 1
      FROM jsonb_to_recordset(_rows) AS r(row_id uuid, old text, new text)
     WHERE r.row_id IS NULL
        OR r.old IS NULL OR r.old NOT LIKE 'enc:v1:%'
        OR r.new IS NULL OR r.new NOT LIKE 'enc:v2:%'
  ) OR (
    SELECT count(DISTINCT r.row_id) <> count(*)
      FROM jsonb_to_recordset(_rows) AS r(row_id uuid, old text, new text)
  ) THEN
    RAISE EXCEPTION 'Each row must move one enc:v1 value to an enc:v2 value'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM set_config('agentbio.pii_rewrap', 'on', true);

  EXECUTE format(
    'WITH u AS (
       UPDATE public.%1$I AS t SET %2$I = r.new
         FROM jsonb_to_recordset($1) AS r(row_id uuid, old text, new text)
        WHERE t.%3$I = r.row_id AND t.%2$I = r.old
        RETURNING t.%3$I AS row_id, r.old AS old
     )
     SELECT coalesce(array_agg(row_id), ''{}''), coalesce(array_agg(old), ''{}'') FROM u',
    v_table, v_col, v_key
  ) INTO v_ids, v_olds USING _rows;
  v_count := cardinality(v_ids);

  PERFORM set_config('agentbio.pii_rewrap', 'off', true);

  -- US-254 keeps refusing a contact holding a locked lead's retired v1 value.
  IF v_table = 'leads' AND v_count > 0 THEN
    INSERT INTO public.lead_retired_ciphertexts (digest, lead_id)
    SELECT sha256(convert_to(o.old, 'UTF8')), o.row_id
      FROM unnest(v_ids, v_olds) AS o(row_id, old)
    ON CONFLICT (digest) DO NOTHING;
  END IF;

  IF v_count > 0 THEN
    PERFORM public.log_audit_event(
      p_user_id       => NULL,
      p_action        => 'pii_rewrap',
      p_status        => 'success',
      p_resource_type => v_table,
      p_resource_id   => _field,
      p_ip_address    => NULL,
      p_user_agent    => NULL,
      p_details       => jsonb_build_object('field', _field, 'rows', v_count, 'to', 'enc:v2'),
      p_risk_level    => 'low',
      p_actor_id      => NULL
    );
  END IF;

  RETURN QUERY SELECT unnest(v_ids);
END;
$function$;

COMMENT ON FUNCTION public.apply_pii_rewrap(text, jsonb) IS
  'US-695: swaps enc:v1 values for their enc:v2 re-encryption where the column still holds the old value. Service role only.';

-- ---------------------------------------------------------------------------
-- 3. Copied ciphertext (held back from the re-wrap)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.duplicated_pii_ciphertexts(_values text[])
RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
  WITH cells(v) AS (
    SELECT encrypted_email FROM public.leads WHERE encrypted_email = ANY(_values)
    UNION ALL SELECT encrypted_phone FROM public.leads WHERE encrypted_phone = ANY(_values)
    UNION ALL SELECT encrypted_email FROM public.contacts WHERE encrypted_email = ANY(_values)
    UNION ALL SELECT encrypted_phone FROM public.contacts WHERE encrypted_phone = ANY(_values)
    UNION ALL SELECT phone FROM public.profiles WHERE phone = ANY(_values)
    UNION ALL SELECT totp_secret FROM public.user_mfa_settings WHERE totp_secret = ANY(_values)
  )
  SELECT v FROM cells WHERE v IS NOT NULL GROUP BY v HAVING count(*) > 1;
$function$;

COMMENT ON FUNCTION public.duplicated_pii_ciphertexts(text[]) IS
  'US-695: which of these ciphertexts occur in more than one encrypted cell (a copy). Service role only.';

-- ---------------------------------------------------------------------------
-- 4. What is left
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_crypto_migration_status()
RETURNS TABLE(field text, v1 bigint, v2 bigint, plaintext bigint, held bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  PERFORM public.assert_caller_is_admin();

  RETURN QUERY
  WITH dup(v) AS (
    SELECT c.v FROM (
      SELECT encrypted_email FROM public.leads WHERE encrypted_email LIKE 'enc:v1:%'
      UNION ALL SELECT encrypted_phone FROM public.leads WHERE encrypted_phone LIKE 'enc:v1:%'
      UNION ALL SELECT encrypted_email FROM public.contacts WHERE encrypted_email LIKE 'enc:v1:%'
      UNION ALL SELECT encrypted_phone FROM public.contacts WHERE encrypted_phone LIKE 'enc:v1:%'
      UNION ALL SELECT phone FROM public.profiles WHERE phone LIKE 'enc:v1:%'
      UNION ALL SELECT totp_secret FROM public.user_mfa_settings WHERE totp_secret LIKE 'enc:v1:%'
    ) AS c(v)
    GROUP BY c.v HAVING count(*) > 1
  )
  SELECT 'leads.encrypted_email'::text,
         count(*) FILTER (WHERE x.encrypted_email LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.encrypted_email LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.encrypted_email <> '' AND x.encrypted_email NOT LIKE 'enc:v_:%'),
         count(*) FILTER (WHERE x.encrypted_email IN (SELECT v FROM dup))
    FROM public.leads x
  UNION ALL
  SELECT 'leads.encrypted_phone'::text,
         count(*) FILTER (WHERE x.encrypted_phone LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.encrypted_phone LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.encrypted_phone <> '' AND x.encrypted_phone NOT LIKE 'enc:v_:%'),
         count(*) FILTER (WHERE x.encrypted_phone IN (SELECT v FROM dup))
    FROM public.leads x
  UNION ALL
  SELECT 'contacts.encrypted_email'::text,
         count(*) FILTER (WHERE x.encrypted_email LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.encrypted_email LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.encrypted_email <> '' AND x.encrypted_email NOT LIKE 'enc:v_:%'),
         count(*) FILTER (WHERE x.encrypted_email IN (SELECT v FROM dup))
    FROM public.contacts x
  UNION ALL
  SELECT 'contacts.encrypted_phone'::text,
         count(*) FILTER (WHERE x.encrypted_phone LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.encrypted_phone LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.encrypted_phone <> '' AND x.encrypted_phone NOT LIKE 'enc:v_:%'),
         count(*) FILTER (WHERE x.encrypted_phone IN (SELECT v FROM dup))
    FROM public.contacts x
  UNION ALL
  SELECT 'profiles.phone'::text,
         count(*) FILTER (WHERE x.phone LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.phone LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.phone <> '' AND x.phone NOT LIKE 'enc:v_:%'),
         count(*) FILTER (WHERE x.phone IN (SELECT v FROM dup))
    FROM public.profiles x
  UNION ALL
  SELECT 'user_mfa_settings.totp_secret'::text,
         count(*) FILTER (WHERE x.totp_secret LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.totp_secret LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.totp_secret <> '' AND x.totp_secret NOT LIKE 'enc:v_:%'),
         count(*) FILTER (WHERE x.totp_secret IN (SELECT v FROM dup))
    FROM public.user_mfa_settings x;
END;
$function$;

COMMENT ON FUNCTION public.get_crypto_migration_status() IS
  'US-695: per encrypted column, how many values are enc:v1 (still to re-wrap), enc:v2, legacy plaintext, and held back as copies. Admin only. The re-wrap is done when every v1 reads 0.';

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

REVOKE EXECUTE ON FUNCTION public.apply_pii_rewrap(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_pii_rewrap(text, jsonb) TO service_role;

REVOKE EXECUTE ON FUNCTION public.duplicated_pii_ciphertexts(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.duplicated_pii_ciphertexts(text[]) TO service_role;

-- Admin only: the function asserts it (listed in DEFINER_CALLABLE).
REVOKE EXECUTE ON FUNCTION public.get_crypto_migration_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_crypto_migration_status() TO authenticated, service_role;
