-- US-717 (PQC 5d): move email opt-outs to h2 under the active kid.
--
-- email_suppressions stores only a fingerprint, so its v1 rows cannot be
-- re-hashed from themselves. The suppression-rehash maintenance task finds
-- each address again in the capture tables, works out every form its opt-out
-- may be stored in, and hands the h2 form under the active kid (_target) and
-- the forms actually found (_old) to this function, which replaces them with
-- one row, keeping the earliest opt-out's source, method and date.
--
-- The new row is written before the old ones are deleted, in one statement
-- under row locks, so there is no moment when the address is not suppressed.
-- Service role only: the caller vouches that _old and _target fingerprint the
-- same address.

CREATE OR REPLACE FUNCTION public.collapse_email_suppressions(_target text, _old text[])
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_old text[];
  r record;
BEGIN
  IF _target IS NULL OR _target !~ '^h2:[A-Za-z0-9][A-Za-z0-9_-]{0,15}:[0-9a-f]{96}$' THEN
    RAISE EXCEPTION 'collapse_email_suppressions: the target must be an h2 fingerprint'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT coalesce(array_agg(DISTINCT o), '{}') INTO v_old
    FROM unnest(coalesce(_old, '{}')) AS o
   WHERE o IS DISTINCT FROM _target;
  IF EXISTS (
    SELECT 1 FROM unnest(v_old) AS o
     WHERE o IS NULL OR (o !~ '^[0-9a-f]{64}$' AND o !~ '^h2:[A-Za-z0-9][A-Za-z0-9_-]{0,15}:[0-9a-f]{96}$')
  ) THEN
    RAISE EXCEPTION 'collapse_email_suppressions: an old value is not a lookup fingerprint'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF cardinality(v_old) = 0 THEN
    RETURN false;
  END IF;

  PERFORM 1 FROM public.email_suppressions
    WHERE email_hash = ANY (v_old) OR email_hash = _target
    ORDER BY email_hash
    FOR UPDATE;

  SELECT source, method, created_at INTO r
    FROM public.email_suppressions
   WHERE email_hash = ANY (v_old)
   ORDER BY created_at, email_hash
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO public.email_suppressions (email_hash, source, method, created_at)
  VALUES (_target, r.source, r.method, r.created_at)
  ON CONFLICT (email_hash) DO UPDATE
    SET created_at = least(public.email_suppressions.created_at, EXCLUDED.created_at);

  DELETE FROM public.email_suppressions WHERE email_hash = ANY (v_old);
  RETURN true;
END;
$function$;

COMMENT ON FUNCTION public.collapse_email_suppressions(text, text[]) IS
  'US-717: replace an address''s opt-out rows (_old: v1 or h2 under any kid) with one h2 row under the active kid (_target), keeping the earliest. Service role only.';

REVOKE EXECUTE ON FUNCTION public.collapse_email_suppressions(text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collapse_email_suppressions(text, text[]) TO service_role;

COMMENT ON COLUMN public.email_suppressions.email_hash IS
  'Keyed fingerprint of the opted-out address: h2:<kid>:<HMAC-SHA-384> (US-711), or v1 (HMAC-SHA256 under PII_ENCRYPTION_KEY) for rows US-717 could not re-derive from a capture. While any v1 row remains, PII_ENCRYPTION_KEY must stay set; get_lookup_hash_status() counts them.';
