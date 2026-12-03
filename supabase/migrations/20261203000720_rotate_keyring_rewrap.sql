-- US-697 (PQC 6), slice 1: rotating the keyring needs no other tool.
--
-- The US-695 re-wrap job moved enc:v1 to enc:v2 only. Rotation is: add a kid
-- to PII_KEYRING, make it PII_ACTIVE_KID, let the job re-wrap everything
-- still under the old kid, then drop the old kid (docs/security/KEY_ROTATION.md).
-- So:
--   1. apply_pii_rewrap also accepts enc:v2 -> enc:v2 from one kid to another
--      (same compare-and-swap, same audit event);
--   2. pii_rewrap_skip treats that move as a key change, not an edit (no
--      updated_at bump);
--   3. get_crypto_kid_status() (admin) counts enc:v2 values per field and kid,
--      so the owner can see when an old kid holds nothing and may go.

CREATE OR REPLACE FUNCTION public.pii_rewrap_skip(_old jsonb, _new jsonb)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, extensions, pg_temp
AS $function$
  -- The flag: transaction-local, set only by apply_pii_rewrap,
  -- apply_lookup_rehash and apply_oauth_token_seal.
  SELECT coalesce(current_setting('agentbio.pii_rewrap', true), '') = 'on'
     -- Nothing but the encrypted columns, the lookup fingerprints (and the
     -- trigger-maintained updated_at / next_touch_at, and the generated
     -- oidc_client_secret_set, which a BEFORE trigger sees as NULL) differs ...
     AND (_old - ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret',
                       'access_token', 'refresh_token', 'oidc_client_secret',
                       'email_hash', 'phone_hash', 'updated_at', 'next_touch_at',
                       'oidc_client_secret_set'])
       = (_new - ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret',
                       'access_token', 'refresh_token', 'oidc_client_secret',
                       'email_hash', 'phone_hash', 'updated_at', 'next_touch_at',
                       'oidc_client_secret_set'])
     -- ... every encrypted column that differs went enc:v1 -> enc:v2 ...
     AND NOT EXISTS (
       SELECT 1
         FROM unnest(ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret']) AS k(col)
        WHERE (_old ->> k.col) IS DISTINCT FROM (_new ->> k.col)
          AND NOT (coalesce(_old ->> k.col, '') LIKE 'enc:v1:%' AND coalesce(_new ->> k.col, '') LIKE 'enc:v2:%')
          -- US-697: or enc:v2 moved from one kid to another (a rotation).
          AND NOT (coalesce(_old ->> k.col, '') LIKE 'enc:v2:%' AND coalesce(_new ->> k.col, '') LIKE 'enc:v2:%'
                   AND split_part(_old ->> k.col, ':', 3) <> split_part(_new ->> k.col, ':', 3))
     )
     -- ... every OAuth token or SSO client secret (US-714) that differs was sealed (plaintext -> enc:v1/v2)
     -- or re-wrapped (enc:v1 -> enc:v2) (US-713) ...
     AND NOT EXISTS (
       SELECT 1
         FROM unnest(ARRAY['access_token', 'refresh_token', 'oidc_client_secret']) AS k(col)
        WHERE (_old ->> k.col) IS DISTINCT FROM (_new ->> k.col)
          AND NOT (
            ((_old ->> k.col) IS NOT NULL AND (_old ->> k.col) NOT LIKE 'enc:%'
              AND coalesce(_new ->> k.col, '') ~ '^enc:v[12]:')
            OR (coalesce(_old ->> k.col, '') LIKE 'enc:v1:%' AND coalesce(_new ->> k.col, '') LIKE 'enc:v2:%')
            OR (coalesce(_old ->> k.col, '') LIKE 'enc:v2:%' AND coalesce(_new ->> k.col, '') LIKE 'enc:v2:%'
                AND split_part(_old ->> k.col, ':', 3) <> split_part(_new ->> k.col, ':', 3))
          )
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
    -- US-713: the OAuth token columns (US-703).
    WHEN 'gsc_oauth_credentials.access_token' THEN v_table := 'gsc_oauth_credentials'; v_col := 'access_token'; v_key := 'id';
    WHEN 'gsc_oauth_credentials.refresh_token' THEN v_table := 'gsc_oauth_credentials'; v_col := 'refresh_token'; v_key := 'id';
    WHEN 'ga4_oauth_credentials.access_token' THEN v_table := 'ga4_oauth_credentials'; v_col := 'access_token'; v_key := 'id';
    WHEN 'ga4_oauth_credentials.refresh_token' THEN v_table := 'ga4_oauth_credentials'; v_col := 'refresh_token'; v_key := 'id';
    WHEN 'bing_webmaster_oauth_credentials.access_token' THEN v_table := 'bing_webmaster_oauth_credentials'; v_col := 'access_token'; v_key := 'id';
    WHEN 'bing_webmaster_oauth_credentials.refresh_token' THEN v_table := 'bing_webmaster_oauth_credentials'; v_col := 'refresh_token'; v_key := 'id';
    WHEN 'yandex_webmaster_oauth_credentials.access_token' THEN v_table := 'yandex_webmaster_oauth_credentials'; v_col := 'access_token'; v_key := 'id';
    WHEN 'yandex_webmaster_oauth_credentials.refresh_token' THEN v_table := 'yandex_webmaster_oauth_credentials'; v_col := 'refresh_token'; v_key := 'id';
    -- US-714: the enterprise SSO client secret.
    WHEN 'enterprise_sso_config.oidc_client_secret' THEN v_table := 'enterprise_sso_config'; v_col := 'oidc_client_secret'; v_key := 'id';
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

  -- Only ever v1 -> v2, or v2 -> v2 under another kid (US-697), one entry per row. Anything else is a caller bug,
  -- and the whole batch is refused rather than partly applied.
  IF EXISTS (
    SELECT 1
      FROM jsonb_to_recordset(_rows) AS r(row_id uuid, old text, new text)
     WHERE r.row_id IS NULL
        OR r.old IS NULL OR (r.old NOT LIKE 'enc:v1:%' AND r.old NOT LIKE 'enc:v2:%')
        OR r.new IS NULL OR r.new NOT LIKE 'enc:v2:%'
        -- US-697: enc:v2 -> enc:v2 only from one kid to another.
        OR (r.old LIKE 'enc:v2:%' AND split_part(r.old, ':', 3) = split_part(r.new, ':', 3))
  ) OR (
    SELECT count(DISTINCT r.row_id) <> count(*)
      FROM jsonb_to_recordset(_rows) AS r(row_id uuid, old text, new text)
  ) THEN
    RAISE EXCEPTION 'Each row must move one enc:v1 value, or an enc:v2 value under another kid, to an enc:v2 value'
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
      p_details       => jsonb_build_object('field', _field, 'rows', v_count, 'to', 'enc:v2',
                                         'kid_moves', (SELECT count(*) FROM unnest(v_olds) AS o WHERE o LIKE 'enc:v2:%')),
      p_risk_level    => 'low',
      p_actor_id      => NULL
    );
  END IF;

  RETURN QUERY SELECT unnest(v_ids);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.apply_pii_rewrap(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_pii_rewrap(text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.get_crypto_kid_status()
RETURNS TABLE(field text, kid text, n bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  f text[];
BEGIN
  PERFORM public.assert_caller_is_admin();

  FOREACH f SLICE 1 IN ARRAY ARRAY[
    ['leads', 'encrypted_email'], ['leads', 'encrypted_phone'],
    ['contacts', 'encrypted_email'], ['contacts', 'encrypted_phone'],
    ['profiles', 'phone'], ['user_mfa_settings', 'totp_secret'],
    ['gsc_oauth_credentials', 'access_token'], ['gsc_oauth_credentials', 'refresh_token'],
    ['ga4_oauth_credentials', 'access_token'], ['ga4_oauth_credentials', 'refresh_token'],
    ['bing_webmaster_oauth_credentials', 'access_token'], ['bing_webmaster_oauth_credentials', 'refresh_token'],
    ['yandex_webmaster_oauth_credentials', 'access_token'], ['yandex_webmaster_oauth_credentials', 'refresh_token'],
    ['enterprise_sso_config', 'oidc_client_secret']
  ]
  LOOP
    RETURN QUERY EXECUTE format(
      'SELECT %1$L::text, split_part(%3$I, '':'', 3), count(*)
         FROM public.%2$I WHERE %3$I LIKE ''enc:v2:%%'' GROUP BY 2 ORDER BY 2',
      f[1] || '.' || f[2], f[1], f[2]
    );
  END LOOP;
END;
$function$;

COMMENT ON FUNCTION public.get_crypto_kid_status() IS
  'US-697: enc:v2 values per encrypted field and kid. A kid may leave PII_KEYRING only when it appears here nowhere (and no MAC under it must still verify; see docs/security/KEY_ROTATION.md). Admins only.';

REVOKE EXECUTE ON FUNCTION public.get_crypto_kid_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_crypto_kid_status() TO authenticated, service_role;

COMMENT ON FUNCTION public.pii_rewrap_skip(jsonb, jsonb) IS
  'US-695, US-712, US-713, US-714, US-697: true for an UPDATE inside apply_pii_rewrap / apply_lookup_rehash / apply_oauth_token_seal that only moves encrypted columns from enc:v1 to enc:v2 or between kids, seals plaintext tokens, and moves lookup fingerprints to h2. Triggers use it to tell a key change (same plaintext) from an edit.';

COMMENT ON TABLE public.lead_retired_ciphertexts IS
  'US-695, US-697: SHA-256 of each ciphertext a lead held before apply_pii_rewrap replaced it (enc:v1, or enc:v2 under a retired kid). locked_lead_ciphertexts matches these, so a locked lead''s old ciphertext pasted into a contact stays refused. Service role only; no browser access.';
