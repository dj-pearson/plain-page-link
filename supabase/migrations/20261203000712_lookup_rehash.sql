-- US-712 (PQC 5c), slice 1: move stored lookup fingerprints to h2 under the
-- active kid, and report what is left.
--
-- US-711 writes new fingerprints as h2 (HMAC-SHA-384 under the keyring's
-- lookup subkey) and matches every form. Rows written before it hold v1
-- (HMAC-SHA256 keyed from PII_ENCRYPTION_KEY), and a kid change leaves rows
-- under the old kid. scheduled-maintenance's lookup_rehash task
-- (_shared/lookup-rehash.ts) decrypts each such row's email/phone, computes h2
-- under the active kid and hands the result to apply_lookup_rehash(), a
-- compare-and-swap: the update lands only while the row still holds the
-- ciphertext that was decrypted and the hashes that were read. An edit made
-- meanwhile wins; the row is picked up again on a later run.
--
-- 1. pii_rewrap_skip(old, new) now also accepts email_hash / phone_hash
--    moving to an h2 value, so a re-hash, like a re-wrap, is not an edit: no
--    updated_at bump, no per-row audit row (one per batch instead), and the
--    contacts trigger does not clear the fingerprints it is setting.
-- 2. lookup_rehash_candidates(table, prefix, after, limit): rows with a
--    fingerprint not under the active kid, by id from a cursor. Exact prefix
--    comparison (left()), not LIKE: '_' in a kid is a LIKE wildcard.
-- 3. apply_lookup_rehash(table, rows): the compare-and-swap.
-- 4. get_lookup_hash_status(): per column, how many fingerprints are v1 and
--    how many are h2 under each kid. Admin only.
--
-- email_suppressions holds only hashes (the address is gone), so it cannot be
-- re-derived here; that is US-717.

-- ---------------------------------------------------------------------------
-- 1. A re-hash is not an edit
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.pii_rewrap_skip(_old jsonb, _new jsonb)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, extensions, pg_temp
AS $function$
  -- The flag: transaction-local, set only by apply_pii_rewrap and
  -- apply_lookup_rehash.
  SELECT coalesce(current_setting('agentbio.pii_rewrap', true), '') = 'on'
     -- Nothing but the encrypted columns, the lookup fingerprints (and the
     -- trigger-maintained updated_at / next_touch_at) differs ...
     AND (_old - ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret',
                       'email_hash', 'phone_hash', 'updated_at', 'next_touch_at'])
       = (_new - ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret',
                       'email_hash', 'phone_hash', 'updated_at', 'next_touch_at'])
     -- ... every encrypted column that differs went enc:v1 -> enc:v2 ...
     AND NOT EXISTS (
       SELECT 1
         FROM unnest(ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret']) AS k(col)
        WHERE (_old ->> k.col) IS DISTINCT FROM (_new ->> k.col)
          AND NOT (coalesce(_old ->> k.col, '') LIKE 'enc:v1:%' AND coalesce(_new ->> k.col, '') LIKE 'enc:v2:%')
     )
     -- ... and every fingerprint that differs went from a value to an h2
     -- value (US-712). A fingerprint is never cleared or set from nothing.
     AND NOT EXISTS (
       SELECT 1
         FROM unnest(ARRAY['email_hash', 'phone_hash']) AS k(col)
        WHERE (_old ->> k.col) IS DISTINCT FROM (_new ->> k.col)
          AND NOT ((_old ->> k.col) IS NOT NULL AND coalesce(_new ->> k.col, '') LIKE 'h2:%')
     );
$function$;

COMMENT ON FUNCTION public.pii_rewrap_skip(jsonb, jsonb) IS
  'US-695, US-712: true for an UPDATE inside apply_pii_rewrap / apply_lookup_rehash that only moves encrypted columns from enc:v1 to enc:v2 and lookup fingerprints to h2. Triggers use it to tell a key change (same plaintext) from an edit.';

-- ---------------------------------------------------------------------------
-- 2. Which rows are not yet under the active kid
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.lookup_rehash_candidates(
  _table text,
  _prefix text,
  _after uuid,
  _limit integer
)
RETURNS TABLE(id uuid, encrypted_email text, encrypted_phone text, email_hash text, phone_hash text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  IF _table NOT IN ('leads', 'contacts') THEN
    RAISE EXCEPTION 'Not a table with lookup fingerprints: %', _table USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF _prefix IS NULL OR _prefix !~ '^h2:[A-Za-z0-9][A-Za-z0-9_-]{0,15}:$' THEN
    RAISE EXCEPTION 'prefix must be h2:<kid>:' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF _limit IS NULL OR _limit < 1 OR _limit > 1000 THEN
    RAISE EXCEPTION 'limit must be 1..1000' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY EXECUTE format(
    'SELECT t.id, t.encrypted_email, t.encrypted_phone, t.email_hash, t.phone_hash
       FROM public.%I AS t
      WHERE ($1 IS NULL OR t.id > $1)
        AND ((t.email_hash IS NOT NULL AND left(t.email_hash, length($2)) <> $2)
          OR (t.phone_hash IS NOT NULL AND left(t.phone_hash, length($2)) <> $2))
      ORDER BY t.id
      LIMIT $3',
    _table
  ) USING _after, _prefix, _limit;
END;
$function$;

COMMENT ON FUNCTION public.lookup_rehash_candidates(text, text, uuid, integer) IS
  'US-712: leads/contacts rows with a lookup fingerprint not under the given h2:<kid>: prefix, by id after a cursor. Service role only.';

REVOKE EXECUTE ON FUNCTION public.lookup_rehash_candidates(text, text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_rehash_candidates(text, text, uuid, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. The compare-and-swap
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.apply_lookup_rehash(_table text, _rows jsonb)
RETURNS SETOF uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_ids uuid[];
  v_count integer;
BEGIN
  IF _table NOT IN ('leads', 'contacts') THEN
    RAISE EXCEPTION 'Not a table with lookup fingerprints: %', _table USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF _rows IS NULL OR jsonb_typeof(_rows) <> 'array' THEN
    RAISE EXCEPTION 'rows must be a JSON array' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF jsonb_array_length(_rows) = 0 THEN
    RETURN;
  END IF;
  IF jsonb_array_length(_rows) > 500 THEN
    RAISE EXCEPTION 'At most 500 rows per call' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Each fingerprint either stays as it was or moves from a value to a
  -- well-formed h2 (h2:<kid>:<96 hex>); at
  -- least one moves; one entry per row. Anything else is a caller bug, and
  -- the whole batch is refused rather than partly applied.
  IF EXISTS (
    SELECT 1
      FROM jsonb_to_recordset(_rows) AS r(row_id uuid, old_email_hash text, new_email_hash text,
                                          old_phone_hash text, new_phone_hash text)
     WHERE r.row_id IS NULL
        OR NOT (r.new_email_hash IS NOT DISTINCT FROM r.old_email_hash
                OR (r.old_email_hash IS NOT NULL AND coalesce(r.new_email_hash, '') ~ '^h2:[A-Za-z0-9][A-Za-z0-9_-]{0,15}:[0-9a-f]{96}$'))
        OR NOT (r.new_phone_hash IS NOT DISTINCT FROM r.old_phone_hash
                OR (r.old_phone_hash IS NOT NULL AND coalesce(r.new_phone_hash, '') ~ '^h2:[A-Za-z0-9][A-Za-z0-9_-]{0,15}:[0-9a-f]{96}$'))
        OR (r.new_email_hash IS NOT DISTINCT FROM r.old_email_hash
            AND r.new_phone_hash IS NOT DISTINCT FROM r.old_phone_hash)
  ) OR (
    SELECT count(DISTINCT r.row_id) <> count(*)
      FROM jsonb_to_recordset(_rows) AS r(row_id uuid)
  ) THEN
    RAISE EXCEPTION 'Each row must move one or both fingerprints to h2'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM set_config('agentbio.pii_rewrap', 'on', true);

  -- The ciphertext that was decrypted and the fingerprints that were read
  -- must both still be there.
  EXECUTE format(
    'WITH u AS (
       UPDATE public.%I AS t
          SET email_hash = r.new_email_hash, phone_hash = r.new_phone_hash
         FROM jsonb_to_recordset($1) AS r(row_id uuid, encrypted_email text, encrypted_phone text,
                                          old_email_hash text, new_email_hash text,
                                          old_phone_hash text, new_phone_hash text)
        WHERE t.id = r.row_id
          AND t.encrypted_email IS NOT DISTINCT FROM r.encrypted_email
          AND t.encrypted_phone IS NOT DISTINCT FROM r.encrypted_phone
          AND t.email_hash IS NOT DISTINCT FROM r.old_email_hash
          AND t.phone_hash IS NOT DISTINCT FROM r.old_phone_hash
        RETURNING t.id
     )
     SELECT coalesce(array_agg(id), ''{}'') FROM u',
    _table
  ) INTO v_ids USING _rows;
  v_count := cardinality(v_ids);

  PERFORM set_config('agentbio.pii_rewrap', 'off', true);

  IF v_count > 0 THEN
    PERFORM public.log_audit_event(
      p_user_id       => NULL,
      p_action        => 'lookup_rehash',
      p_status        => 'success',
      p_resource_type => _table,
      p_resource_id   => _table || '.lookup_hashes',
      p_ip_address    => NULL,
      p_user_agent    => NULL,
      p_details       => jsonb_build_object('table', _table, 'rows', v_count, 'to', 'h2'),
      p_risk_level    => 'low',
      p_actor_id      => NULL
    );
  END IF;

  RETURN QUERY SELECT unnest(v_ids);
END;
$function$;

COMMENT ON FUNCTION public.apply_lookup_rehash(text, jsonb) IS
  'US-712: moves leads/contacts lookup fingerprints to h2 where the row still holds the ciphertext and fingerprints that were read. Service role only.';

REVOKE EXECUTE ON FUNCTION public.apply_lookup_rehash(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_lookup_rehash(text, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. What is left
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_lookup_hash_status()
RETURNS TABLE(field text, form text, n bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  PERFORM public.assert_caller_is_admin();

  RETURN QUERY
  WITH h(field, v) AS (
    SELECT 'leads.email_hash', email_hash FROM public.leads WHERE email_hash IS NOT NULL
    UNION ALL SELECT 'leads.phone_hash', phone_hash FROM public.leads WHERE phone_hash IS NOT NULL
    UNION ALL SELECT 'contacts.email_hash', email_hash FROM public.contacts WHERE email_hash IS NOT NULL
    UNION ALL SELECT 'contacts.phone_hash', phone_hash FROM public.contacts WHERE phone_hash IS NOT NULL
    UNION ALL SELECT 'email_suppressions.email_hash', email_hash FROM public.email_suppressions
  )
  SELECT h.field::text,
         (CASE WHEN h.v LIKE 'h2:%' THEN 'h2:' || split_part(h.v, ':', 2) ELSE 'v1' END)::text,
         count(*)
    FROM h
   GROUP BY 1, 2
   ORDER BY 1, 2;
END;
$function$;

COMMENT ON FUNCTION public.get_lookup_hash_status() IS
  'US-712: lookup fingerprints per column, counted by form (v1, or h2:<kid>). Admin only; counts only.';

REVOKE EXECUTE ON FUNCTION public.get_lookup_hash_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_lookup_hash_status() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Column comments that still described v1 only
-- ---------------------------------------------------------------------------

COMMENT ON COLUMN public.leads.email_hash IS
  'Keyed fingerprint of lower(trim(email)): h2:<kid>:<HMAC-SHA-384> under the keyring lookup subkey (US-711), or v1 HMAC-SHA256 keyed from PII_ENCRYPTION_KEY until US-712 re-hashes it. Folds repeat enquiries (US-220). Service role only (US-559).';
COMMENT ON COLUMN public.leads.phone_hash IS
  'Keyed fingerprint of the phone number''s E.164 digits, in the same forms as email_hash (US-522, US-711). Service role only.';
COMMENT ON COLUMN public.contacts.email_hash IS
  'Keyed fingerprint of lower(trim(email)), computed exactly like leads.email_hash, so equal values mean the same address. Written by pii-crypto / scheduled-maintenance; service role only (US-629, US-711).';
COMMENT ON COLUMN public.contacts.phone_hash IS
  'Keyed fingerprint of the phone number''s E.164 digits, computed like leads.phone_hash. Service role only (US-629, US-711).';
COMMENT ON TABLE public.email_suppressions IS
  'Addresses that opted out of marketing email, by keyed fingerprint (v1, or h2 under any kid; see _shared/lookup-hash.ts). One address may hold one row per form. Service role only. US-425, US-711.';
