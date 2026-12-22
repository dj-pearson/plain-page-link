-- US-085, US-729: require aal2 for users who have enrolled a second factor.
--
-- NOT APPLIED YET. See supabase/migrations/pending/README.md: this locks out
-- every enrolled agent if it lands before the native MFA client flow is
-- deployed and users have re-enrolled, because until then nobody holds an
-- aal2 token.
--
-- This is the half of US-085 that does the enforcing. Without it, MFA is a
-- client-side opinion: signInWithPassword issues a real session before any
-- second factor is considered, so someone with the password alone can call
-- PostgREST directly and read everything the account can read. The `aal`
-- claim in the JWT is the only thing an attacker cannot set, so it is the only
-- place the check is worth making.
--
-- What each caller gets:
--
--   NOT enrolled                    -> as today. There is no second factor to
--                                      demand.
--   enrolled AND aal = 'aal2'       -> as today. Challenge completed.
--   enrolled AND aal = 'aal1'       -> nothing. This is the case the story is
--                                      about.
--
-- auth.jwt() ->> 'aal' is null for tokens minted before AAL existed, which
-- reads as aal1 and so denies, the safe direction.
--
-- One RESTRICTIVE policy per table, not a rewrite of the existing ones (US-729).
-- Permissive policies are OR'd, so this file's first version, which replaced
-- "Users can view own leads", would have enforced nothing: the live policy is
-- called "Users can view their own leads" and would have gone on letting aal1
-- in beside it. A restrictive policy is AND'd with whatever permissive ones
-- there are, now or later, under any name, and leaves who owns or is assigned
-- a row to them.
--
-- Applies to `authenticated` only. Visitors' enquiries are written by
-- submit-lead with the service role, which RLS does not bind.
--
-- verify:schema applies this file inside a transaction it rolls back, and fails
-- when a table holding clients' details is in neither this list nor its own
-- list of exceptions ("US-729" in scripts/verify-schema.mjs).

CREATE OR REPLACE FUNCTION public.mfa_satisfied()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT
    CASE
      WHEN NOT EXISTS (
        SELECT 1 FROM auth.mfa_factors f
        WHERE f.user_id = auth.uid() AND f.status = 'verified'
      ) THEN true
      ELSE COALESCE(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
    END;
$$;

COMMENT ON FUNCTION public.mfa_satisfied() IS
  'True when the caller has no verified second factor, or has one and this session has completed it (aal2). US-085.';

REVOKE ALL ON FUNCTION public.mfa_satisfied() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mfa_satisfied() TO authenticated;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    -- Leads, and what is recorded about them.
    'leads', 'lead_activities', 'lead_scores', 'ml_training_examples',
    -- Clients.
    'contacts', 'contact_key_dates', 'contact_interactions', 'contact_leads',
    -- Deals and appointments.
    'deals', 'deal_stage_history', 'appointments',
    -- Email to clients, and the sequences that send it.
    'client_email_consents', 'client_email_optouts', 'client_email_sends',
    'workflow_executions', 'workflow_execution_steps',
    -- What tells the agent about a lead or records what was done with one: both
    -- hold names and messages in free text (owner decision, 2026-12-22).
    'notifications', 'audit_logs',
    -- Billing.
    'subscriptions', 'user_subscriptions'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "Second factor completed" ON public.%I', t);
    -- The sub-select makes it one lookup per statement instead of one per row.
    EXECUTE format(
      'CREATE POLICY "Second factor completed" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
         USING ((SELECT public.mfa_satisfied())) WITH CHECK ((SELECT public.mfa_satisfied()))', t);
  END LOOP;
END $$;

-- The mortgage calculator on an agent's page is open to anybody, a signed-in
-- agent included, so adding a row stays open. Reading the visitor's name, email
-- and phone back does not.
DROP POLICY IF EXISTS "Second factor completed to read" ON public.mortgage_calculations;
CREATE POLICY "Second factor completed to read" ON public.mortgage_calculations
  AS RESTRICTIVE FOR SELECT TO authenticated USING ((SELECT public.mfa_satisfied()));
DROP POLICY IF EXISTS "Second factor completed to change" ON public.mortgage_calculations;
CREATE POLICY "Second factor completed to change" ON public.mortgage_calculations
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING ((SELECT public.mfa_satisfied())) WITH CHECK ((SELECT public.mfa_satisfied()));
