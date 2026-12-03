-- US-713 (PQC 12b): seal the OAuth tokens stored before US-703, bring them
-- into the re-wrap and the migration report, and stop the browser reading them.
--
-- US-703 seals gsc_/ga4_/bing_webmaster_/yandex_webmaster_oauth_credentials
-- .access_token and .refresh_token on every write. Rows connected before it
-- still hold the tokens in plaintext. scheduled-maintenance's
-- oauth_token_seal task (_shared/oauth-token-seal.ts) encrypts each one for
-- its row and hands {row, old, new} to apply_oauth_token_seal(), which writes
-- only while the column still holds exactly that plaintext: a token refreshed
-- meanwhile wins and is already sealed.
--
-- 1. pii_rewrap_skip also accepts a token column moving from plaintext to
--    ciphertext, or enc:v1 -> enc:v2, so sealing is not an edit (updated_at
--    is not bumped).
-- 2. apply_oauth_token_seal(field, rows): the compare-and-swap, plaintext ->
--    enc:v1/enc:v2 only. Service role only.
-- 3. apply_pii_rewrap: the 8 token fields join the v1 -> v2 re-wrap.
-- 4. get_crypto_migration_status: reports the 8 token fields.
-- 5. anon/authenticated lose SELECT on the token columns. Only edge functions
--    (service role) read them; the dashboard never did. The "manage their
--    own" policies stay, so an owner can still see that an account is
--    connected (the other columns).
-- 6. get_active_gsc_credential() (baseline, no callers) returned the tokens
--    raw: dropped.

-- ---------------------------------------------------------------------------
-- 1. Sealing a token is not an edit
-- ---------------------------------------------------------------------------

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
     -- trigger-maintained updated_at / next_touch_at) differs ...
     AND (_old - ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret',
                       'access_token', 'refresh_token',
                       'email_hash', 'phone_hash', 'updated_at', 'next_touch_at'])
       = (_new - ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret',
                       'access_token', 'refresh_token',
                       'email_hash', 'phone_hash', 'updated_at', 'next_touch_at'])
     -- ... every encrypted column that differs went enc:v1 -> enc:v2 ...
     AND NOT EXISTS (
       SELECT 1
         FROM unnest(ARRAY['encrypted_email', 'encrypted_phone', 'phone', 'totp_secret']) AS k(col)
        WHERE (_old ->> k.col) IS DISTINCT FROM (_new ->> k.col)
          AND NOT (coalesce(_old ->> k.col, '') LIKE 'enc:v1:%' AND coalesce(_new ->> k.col, '') LIKE 'enc:v2:%')
     )
     -- ... every OAuth token that differs was sealed (plaintext -> enc:v1/v2)
     -- or re-wrapped (enc:v1 -> enc:v2) (US-713) ...
     AND NOT EXISTS (
       SELECT 1
         FROM unnest(ARRAY['access_token', 'refresh_token']) AS k(col)
        WHERE (_old ->> k.col) IS DISTINCT FROM (_new ->> k.col)
          AND NOT (
            ((_old ->> k.col) IS NOT NULL AND (_old ->> k.col) NOT LIKE 'enc:%'
              AND coalesce(_new ->> k.col, '') ~ '^enc:v[12]:')
            OR (coalesce(_old ->> k.col, '') LIKE 'enc:v1:%' AND coalesce(_new ->> k.col, '') LIKE 'enc:v2:%')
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

COMMENT ON FUNCTION public.pii_rewrap_skip(jsonb, jsonb) IS
  'US-695, US-712, US-713: true for an UPDATE inside apply_pii_rewrap / apply_lookup_rehash / apply_oauth_token_seal that only re-encrypts (v1 -> v2), seals OAuth tokens or moves lookup fingerprints to h2. Triggers use it to tell a key change (same plaintext) from an edit.';

-- ---------------------------------------------------------------------------
-- 2. Sealing the plaintext tokens
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.apply_oauth_token_seal(_field text, _rows jsonb)
RETURNS SETOF uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_table text;
  v_col text;
  v_ids uuid[];
  v_count integer;
BEGIN
  CASE _field
    WHEN 'gsc_oauth_credentials.access_token' THEN v_table := 'gsc_oauth_credentials'; v_col := 'access_token';
    WHEN 'gsc_oauth_credentials.refresh_token' THEN v_table := 'gsc_oauth_credentials'; v_col := 'refresh_token';
    WHEN 'ga4_oauth_credentials.access_token' THEN v_table := 'ga4_oauth_credentials'; v_col := 'access_token';
    WHEN 'ga4_oauth_credentials.refresh_token' THEN v_table := 'ga4_oauth_credentials'; v_col := 'refresh_token';
    WHEN 'bing_webmaster_oauth_credentials.access_token' THEN v_table := 'bing_webmaster_oauth_credentials'; v_col := 'access_token';
    WHEN 'bing_webmaster_oauth_credentials.refresh_token' THEN v_table := 'bing_webmaster_oauth_credentials'; v_col := 'refresh_token';
    WHEN 'yandex_webmaster_oauth_credentials.access_token' THEN v_table := 'yandex_webmaster_oauth_credentials'; v_col := 'access_token';
    WHEN 'yandex_webmaster_oauth_credentials.refresh_token' THEN v_table := 'yandex_webmaster_oauth_credentials'; v_col := 'refresh_token';
    ELSE
      RAISE EXCEPTION 'Not an OAuth token field: %', _field USING ERRCODE = 'invalid_parameter_value';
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

  -- Only plaintext -> a sealed envelope, one entry per row.
  IF EXISTS (
    SELECT 1
      FROM jsonb_to_recordset(_rows) AS r(row_id uuid, old text, new text)
     WHERE r.row_id IS NULL
        OR r.old IS NULL OR r.old = '' OR r.old LIKE 'enc:%'
        OR r.new IS NULL OR r.new !~ '^enc:v[12]:'
  ) OR (
    SELECT count(DISTINCT r.row_id) <> count(*)
      FROM jsonb_to_recordset(_rows) AS r(row_id uuid)
  ) THEN
    RAISE EXCEPTION 'Each row must move one plaintext token to an enc:v1/enc:v2 value'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM set_config('agentbio.pii_rewrap', 'on', true);

  EXECUTE format(
    'WITH u AS (
       UPDATE public.%1$I AS t SET %2$I = r.new
         FROM jsonb_to_recordset($1) AS r(row_id uuid, old text, new text)
        WHERE t.id = r.row_id AND t.%2$I = r.old
        RETURNING t.id
     )
     SELECT coalesce(array_agg(id), ''{}'') FROM u',
    v_table, v_col
  ) INTO v_ids USING _rows;
  v_count := cardinality(v_ids);

  PERFORM set_config('agentbio.pii_rewrap', 'off', true);

  IF v_count > 0 THEN
    PERFORM public.log_audit_event(
      p_user_id       => NULL,
      p_action        => 'oauth_token_seal',
      p_status        => 'success',
      p_resource_type => v_table,
      p_resource_id   => _field,
      p_ip_address    => NULL,
      p_user_agent    => NULL,
      p_details       => jsonb_build_object('field', _field, 'rows', v_count),
      p_risk_level    => 'low',
      p_actor_id      => NULL
    );
  END IF;

  RETURN QUERY SELECT unnest(v_ids);
END;
$function$;

COMMENT ON FUNCTION public.apply_oauth_token_seal(text, jsonb) IS
  'US-713: replaces a plaintext OAuth token with its sealed envelope where the column still holds that plaintext. Service role only.';

REVOKE EXECUTE ON FUNCTION public.apply_oauth_token_seal(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_oauth_token_seal(text, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. The token fields join the v1 -> v2 re-wrap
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
    -- US-713: the OAuth token columns (US-703).
    WHEN 'gsc_oauth_credentials.access_token' THEN v_table := 'gsc_oauth_credentials'; v_col := 'access_token'; v_key := 'id';
    WHEN 'gsc_oauth_credentials.refresh_token' THEN v_table := 'gsc_oauth_credentials'; v_col := 'refresh_token'; v_key := 'id';
    WHEN 'ga4_oauth_credentials.access_token' THEN v_table := 'ga4_oauth_credentials'; v_col := 'access_token'; v_key := 'id';
    WHEN 'ga4_oauth_credentials.refresh_token' THEN v_table := 'ga4_oauth_credentials'; v_col := 'refresh_token'; v_key := 'id';
    WHEN 'bing_webmaster_oauth_credentials.access_token' THEN v_table := 'bing_webmaster_oauth_credentials'; v_col := 'access_token'; v_key := 'id';
    WHEN 'bing_webmaster_oauth_credentials.refresh_token' THEN v_table := 'bing_webmaster_oauth_credentials'; v_col := 'refresh_token'; v_key := 'id';
    WHEN 'yandex_webmaster_oauth_credentials.access_token' THEN v_table := 'yandex_webmaster_oauth_credentials'; v_col := 'access_token'; v_key := 'id';
    WHEN 'yandex_webmaster_oauth_credentials.refresh_token' THEN v_table := 'yandex_webmaster_oauth_credentials'; v_col := 'refresh_token'; v_key := 'id';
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

REVOKE EXECUTE ON FUNCTION public.apply_pii_rewrap(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_pii_rewrap(text, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. ... and the report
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
    FROM public.user_mfa_settings x
  UNION ALL
  SELECT 'gsc_oauth_credentials.access_token'::text,
         count(*) FILTER (WHERE x.access_token LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.access_token LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.access_token <> '' AND x.access_token NOT LIKE 'enc:v_:%'),
         0::bigint
    FROM public.gsc_oauth_credentials x
  UNION ALL
  SELECT 'gsc_oauth_credentials.refresh_token'::text,
         count(*) FILTER (WHERE x.refresh_token LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.refresh_token LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.refresh_token <> '' AND x.refresh_token NOT LIKE 'enc:v_:%'),
         0::bigint
    FROM public.gsc_oauth_credentials x
  UNION ALL
  SELECT 'ga4_oauth_credentials.access_token'::text,
         count(*) FILTER (WHERE x.access_token LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.access_token LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.access_token <> '' AND x.access_token NOT LIKE 'enc:v_:%'),
         0::bigint
    FROM public.ga4_oauth_credentials x
  UNION ALL
  SELECT 'ga4_oauth_credentials.refresh_token'::text,
         count(*) FILTER (WHERE x.refresh_token LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.refresh_token LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.refresh_token <> '' AND x.refresh_token NOT LIKE 'enc:v_:%'),
         0::bigint
    FROM public.ga4_oauth_credentials x
  UNION ALL
  SELECT 'bing_webmaster_oauth_credentials.access_token'::text,
         count(*) FILTER (WHERE x.access_token LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.access_token LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.access_token <> '' AND x.access_token NOT LIKE 'enc:v_:%'),
         0::bigint
    FROM public.bing_webmaster_oauth_credentials x
  UNION ALL
  SELECT 'bing_webmaster_oauth_credentials.refresh_token'::text,
         count(*) FILTER (WHERE x.refresh_token LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.refresh_token LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.refresh_token <> '' AND x.refresh_token NOT LIKE 'enc:v_:%'),
         0::bigint
    FROM public.bing_webmaster_oauth_credentials x
  UNION ALL
  SELECT 'yandex_webmaster_oauth_credentials.access_token'::text,
         count(*) FILTER (WHERE x.access_token LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.access_token LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.access_token <> '' AND x.access_token NOT LIKE 'enc:v_:%'),
         0::bigint
    FROM public.yandex_webmaster_oauth_credentials x
  UNION ALL
  SELECT 'yandex_webmaster_oauth_credentials.refresh_token'::text,
         count(*) FILTER (WHERE x.refresh_token LIKE 'enc:v1:%'),
         count(*) FILTER (WHERE x.refresh_token LIKE 'enc:v2:%'),
         count(*) FILTER (WHERE x.refresh_token <> '' AND x.refresh_token NOT LIKE 'enc:v_:%'),
         0::bigint
    FROM public.yandex_webmaster_oauth_credentials x;
END;
$function$;

COMMENT ON FUNCTION public.get_crypto_migration_status() IS
  'US-695, US-713: per encrypted column, how many values are enc:v1 (still to re-wrap), enc:v2, legacy plaintext (OAuth tokens: still to seal), and held back as copies. Admin only.';

REVOKE EXECUTE ON FUNCTION public.get_crypto_migration_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_crypto_migration_status() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. The browser cannot read the tokens
-- ---------------------------------------------------------------------------

REVOKE SELECT ON public.gsc_oauth_credentials FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, user_id, token_type, expires_at, scope, is_active, last_refreshed_at, created_at, updated_at) ON public.gsc_oauth_credentials TO authenticated;
REVOKE SELECT ON public.ga4_oauth_credentials FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, user_id, token_type, expires_at, scope, is_active, last_refreshed_at, created_at, updated_at) ON public.ga4_oauth_credentials TO authenticated;
REVOKE SELECT ON public.bing_webmaster_oauth_credentials FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, user_id, token_type, expires_at, scope, is_active, last_refreshed_at, created_at, updated_at) ON public.bing_webmaster_oauth_credentials TO authenticated;
REVOKE SELECT ON public.yandex_webmaster_oauth_credentials FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, user_id, token_type, expires_at, is_active, last_refreshed_at, created_at, updated_at) ON public.yandex_webmaster_oauth_credentials TO authenticated;

-- ---------------------------------------------------------------------------
-- 6. The raw-token reader nothing calls
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.get_active_gsc_credential(uuid);
