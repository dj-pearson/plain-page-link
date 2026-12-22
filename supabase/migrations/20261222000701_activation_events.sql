-- US-701: where new agents stall between signing up and their first lead.
--
-- Nothing recorded a signup, a finished setup or a first listing as an event,
-- so the drop between published profiles and agents with a listing could not be
-- explained. activation_events holds one row per agent per step: who, which
-- step, when. No name, address or other contact detail.
--
-- The steps:
--   signed_up             the profile row was created
--   onboarding_completed  the setup wizard was finished
--   profile_published     the page became visible. profiles.is_published
--                         defaults to true, so this is normally recorded at
--                         signup; its absence means the agent has never had a
--                         visible page
--   first_listing         the first listing that is not sample data
--   first_link_copied     the agent copied or shared the link to their page
--   first_lead            the first lead that is not sample data
--
-- Written by triggers, plus one function for the step that only the browser
-- sees. Recording a step must never cost anyone the step itself: the trigger
-- function catches its own insert's error and nothing else, so signup,
-- onboarding, publishing, a new listing and a new lead all go through even if
-- this table is missing or broken.

CREATE TABLE IF NOT EXISTS public.activation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  event text NOT NULL CHECK (event IN (
    'signed_up', 'onboarding_completed', 'profile_published',
    'first_listing', 'first_link_copied', 'first_lead'
  )),
  -- NULL: the step is known to be done, but no row says when.
  occurred_at timestamptz,
  -- 'backfill' = worked out below from rows older than this table.
  source text NOT NULL DEFAULT 'live' CHECK (source IN ('live', 'backfill')),
  UNIQUE (user_id, event)
);

COMMENT ON TABLE public.activation_events IS
  'One row per agent per activation step (US-701). Written by record_activation_event() and record_first_link_copied() only; read through activation_funnel(). No contact details.';

CREATE INDEX IF NOT EXISTS activation_events_event_occurred_idx
  ON public.activation_events (event, occurred_at);

ALTER TABLE public.activation_events ENABLE ROW LEVEL SECURITY;

-- The browser neither reads nor writes this table directly.
REVOKE ALL ON public.activation_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.activation_events TO service_role;

DROP POLICY IF EXISTS "Service role manages activation events" ON public.activation_events;
CREATE POLICY "Service role manages activation events"
  ON public.activation_events FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------------------
-- Triggers. TG_ARGV[0] is the step, TG_ARGV[1] the column holding the agent.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_activation_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  -- Deliberately every error, and only around this one insert: see the header.
  BEGIN
    INSERT INTO public.activation_events (user_id, event, occurred_at)
    VALUES ((to_jsonb(NEW) ->> TG_ARGV[1])::uuid, TG_ARGV[0], now())
    ON CONFLICT (user_id, event) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'activation step % was not recorded (%)', TG_ARGV[0], SQLSTATE;
  END;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.record_activation_event() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_activation_event() TO service_role;

DROP TRIGGER IF EXISTS activation_signed_up ON public.profiles;
CREATE TRIGGER activation_signed_up
  AFTER INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.record_activation_event('signed_up', 'id');

-- A value equal to created_at was written by the backfill in 20260903000001,
-- not by an agent finishing the wizard.
DROP TRIGGER IF EXISTS activation_onboarding_completed ON public.profiles;
CREATE TRIGGER activation_onboarding_completed
  AFTER INSERT OR UPDATE OF onboarding_completed_at ON public.profiles
  FOR EACH ROW
  WHEN (NEW.onboarding_completed_at IS NOT NULL
        AND NEW.onboarding_completed_at IS DISTINCT FROM NEW.created_at)
  EXECUTE FUNCTION public.record_activation_event('onboarding_completed', 'id');

DROP TRIGGER IF EXISTS activation_profile_published ON public.profiles;
CREATE TRIGGER activation_profile_published
  AFTER INSERT OR UPDATE OF is_published ON public.profiles
  FOR EACH ROW WHEN (NEW.is_published IS TRUE)
  EXECUTE FUNCTION public.record_activation_event('profile_published', 'id');

DROP TRIGGER IF EXISTS activation_first_listing ON public.listings;
CREATE TRIGGER activation_first_listing
  AFTER INSERT OR UPDATE OF is_sample ON public.listings
  FOR EACH ROW WHEN (NEW.is_sample IS NOT TRUE)
  EXECUTE FUNCTION public.record_activation_event('first_listing', 'user_id');

DROP TRIGGER IF EXISTS activation_first_lead ON public.leads;
CREATE TRIGGER activation_first_lead
  AFTER INSERT OR UPDATE OF is_sample ON public.leads
  FOR EACH ROW WHEN (NEW.is_sample IS NOT TRUE)
  EXECUTE FUNCTION public.record_activation_event('first_lead', 'user_id');

-- ---------------------------------------------------------------------------
-- The one step the browser reports. It takes no argument, so an agent can
-- record it for themselves only, and nothing but this step.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_first_link_copied()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  INSERT INTO public.activation_events (user_id, event, occurred_at)
  SELECT p.id, 'first_link_copied', now() FROM public.profiles p WHERE p.id = auth.uid()
  ON CONFLICT (user_id, event) DO NOTHING;
$$;

REVOKE EXECUTE ON FUNCTION public.record_first_link_copied() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_first_link_copied() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Agents who were here before this table. Each step comes from the row that
-- proves it, with that row's own time. A published page has no time, so none is
-- given. A copied link left no trace, so it is not guessed.
-- ---------------------------------------------------------------------------
INSERT INTO public.activation_events (user_id, event, occurred_at, source)
SELECT id, 'signed_up', created_at, 'backfill' FROM public.profiles
UNION ALL
SELECT id, 'onboarding_completed', onboarding_completed_at, 'backfill' FROM public.profiles
 WHERE onboarding_completed_at IS NOT NULL AND onboarding_completed_at IS DISTINCT FROM created_at
UNION ALL
SELECT id, 'profile_published', NULL, 'backfill' FROM public.profiles WHERE is_published IS TRUE
UNION ALL
SELECT l.user_id, 'first_listing', min(l.created_at), 'backfill'
  FROM public.listings l JOIN public.profiles p ON p.id = l.user_id
 WHERE l.is_sample IS NOT TRUE GROUP BY l.user_id
UNION ALL
SELECT l.user_id, 'first_lead', min(l.created_at), 'backfill'
  FROM public.leads l JOIN public.profiles p ON p.id = l.user_id
 WHERE l.is_sample IS NOT TRUE GROUP BY l.user_id
ON CONFLICT (user_id, event) DO NOTHING;

-- ---------------------------------------------------------------------------
-- The admin funnel. One row per signup week (Monday to Sunday, UTC) and step.
--   agents            of the agents who signed up that week, how many have done
--                     this step so far, whenever they did it
--   also_did_previous of those, how many have also done the step before it, so
--                     a conversion between two steps never passes 100%
-- Counts only: no id, name or address.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activation_funnel(p_weeks integer DEFAULT 12)
RETURNS TABLE (signup_week date, step text, step_order integer, agents bigint, also_did_previous bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_steps constant text[] := ARRAY['signed_up', 'onboarding_completed', 'profile_published',
                                   'first_listing', 'first_link_copied', 'first_lead'];
  v_from timestamptz;
BEGIN
  PERFORM public.assert_caller_is_admin();
  v_from := (date_trunc('week', now() AT TIME ZONE 'UTC')
             - make_interval(weeks => least(greatest(coalesce(p_weeks, 12), 1), 104) - 1)) AT TIME ZONE 'UTC';

  RETURN QUERY
  WITH cohort AS (
    SELECT e.user_id, date_trunc('week', e.occurred_at AT TIME ZONE 'UTC')::date AS week
      FROM public.activation_events e
     WHERE e.event = 'signed_up' AND e.occurred_at >= v_from
  ), done AS (
    SELECT c.week, c.user_id, array_agg(e.event) AS events
      FROM cohort c JOIN public.activation_events e ON e.user_id = c.user_id
     GROUP BY c.week, c.user_id
  )
  SELECT d.week, v_steps[s.i], s.i,
         count(*) FILTER (WHERE v_steps[s.i] = ANY (d.events)),
         count(*) FILTER (WHERE v_steps[s.i] = ANY (d.events)
                            AND (s.i = 1 OR v_steps[s.i - 1] = ANY (d.events)))
    FROM done d CROSS JOIN generate_series(1, array_length(v_steps, 1)) AS s(i)
   GROUP BY d.week, s.i
   ORDER BY d.week DESC, s.i;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.activation_funnel(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activation_funnel(integer) TO authenticated, service_role;
