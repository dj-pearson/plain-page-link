-- US-719 (PQC 5f): suppression_rehash stops rescanning the capture tables
-- when nothing can change.
--
-- Opt-outs for addresses in no capture (Resend bounces) stay v1 for good, so
-- every maintenance run read up to 2000 captures and computed (kids + 1)
-- HMACs per address without writing anything. The job now remembers the
-- state it last wrapped fully with no collapse, and skips while that state
-- holds.
--
--   suppression_rehash_state()  one SHA-256 over every opt-out fingerprint and
--                               every capture's (id, email): any insert,
--                               delete or edited address changes it. Computed
--                               in the database; nothing is sent back but the
--                               digest.
--   maintenance_memos           task -> where the scan is, and the digest of the
--                               last pass that changed nothing (JSON). The job
--                               mixes in a probe of the keys, so a key change
--                               also forces a pass. A pass larger than one
--                               run's budget resumes run to run.
--
-- Both are service role only.

CREATE TABLE IF NOT EXISTS public.maintenance_memos (
  task text PRIMARY KEY CHECK (task ~ '^[a-z][a-z0-9_]{0,62}$'),
  value text NOT NULL CHECK (length(value) <= 512),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.maintenance_memos ENABLE ROW LEVEL SECURITY;
-- No policies: only the service role (which bypasses RLS) reads or writes.
REVOKE ALL ON public.maintenance_memos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.maintenance_memos TO service_role;

COMMENT ON TABLE public.maintenance_memos IS
  'US-719: per scheduled-maintenance task, the state it last finished on (a digest, never data). Service role only.';

CREATE OR REPLACE FUNCTION public.suppression_rehash_state()
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  -- Each row as <length>:<value>, so no choice of address can make two
  -- different row sets read the same (an address may hold ',' or '=').
  SELECT encode(sha256(convert_to(concat_ws('|',
    (SELECT count(*)::text || ':' || coalesce(string_agg(length(email_hash)::text || ':' || email_hash, ',' ORDER BY email_hash), '')
       FROM public.email_suppressions),
    (SELECT count(*)::text || ':' || coalesce(string_agg(id::text || ':' || length(coalesce(email, ''))::text || ':' || coalesce(email, ''), ',' ORDER BY id), '')
       FROM public.listing_email_captures),
    (SELECT count(*)::text || ':' || coalesce(string_agg(id::text || ':' || length(coalesce(email, ''))::text || ':' || coalesce(email, ''), ',' ORDER BY id), '')
       FROM public.instagram_bio_email_captures)
  ), 'UTF8')), 'hex');
$$;

REVOKE EXECUTE ON FUNCTION public.suppression_rehash_state() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.suppression_rehash_state() TO service_role;

COMMENT ON FUNCTION public.suppression_rehash_state() IS
  'US-719: SHA-256 over every email_suppressions fingerprint and every capture (id, email). Changes when an opt-out or capture is added, removed or edited. Service role only.';
