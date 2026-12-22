-- US-702: at most two emails to an agent who signed up and stopped.
--
-- activation_nudges is the claim: scheduled-maintenance inserts the row before
-- it sends, and UNIQUE (user_id, nudge) means two overlapping runs cannot both
-- send the same one. A claim is never given back. When a send fails nobody can
-- tell whether the mail provider had already accepted the message, and a lost
-- nudge costs less than the same one twice; sent_at stays NULL so it shows.

CREATE TABLE IF NOT EXISTS public.activation_nudges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- 1 = day 3, 2 = day 7.
  nudge smallint NOT NULL CHECK (nudge IN (1, 2)),
  -- The profile-completion step it named (_shared/profile-completion.ts).
  step text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (user_id, nudge)
);

COMMENT ON TABLE public.activation_nudges IS
  'Setup emails claimed by scheduled-maintenance (US-702), at most two per agent. Service role only.';

ALTER TABLE public.activation_nudges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.activation_nudges FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.activation_nudges TO service_role;

DROP POLICY IF EXISTS "Service role manages activation nudges" ON public.activation_nudges;
CREATE POLICY "Service role manages activation nudges"
  ON public.activation_nudges FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- Unsubscribing from one of these emails uses the same list as every other
-- marketing email.
ALTER TABLE public.email_suppressions DROP CONSTRAINT IF EXISTS email_suppressions_source_check;
ALTER TABLE public.email_suppressions ADD CONSTRAINT email_suppressions_source_check
  CHECK (source IN ('listing', 'bio', 'resend', 'activation'));

-- It also switches the setting off, so Settings shows what will happen. One
-- statement, so it cannot undo a preference saved at the same moment.
CREATE OR REPLACE FUNCTION public.turn_off_setup_tips(p_user_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  UPDATE public.profiles
     SET notification_preferences = coalesce(notification_preferences, '{}'::jsonb) || '{"setup_tips": "off"}'::jsonb
   WHERE id = p_user_id;
$$;

REVOKE EXECUTE ON FUNCTION public.turn_off_setup_tips(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.turn_off_setup_tips(uuid) TO service_role;
