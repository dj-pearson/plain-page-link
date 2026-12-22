-- US-661: let the kiosk say an open house has ended.
--
-- get_public_open_house (20261108000669) returns nothing once an open house
-- ended more than 12 hours ago or was marked completed, and nothing for a
-- cancelled or mistyped one, so /open-house/:id could only say "it may have
-- ended, been cancelled, or the link may be mistyped". This answers that one
-- question and nothing else: no address, times or agent. An unpublished
-- agent's open house reads as unknown (US-308), except to the agent.
--
-- The 12 hours are OPEN_HOUSE_SIGN_IN_HOURS_AFTER_END in
-- supabase/functions/_shared/open-house-sign-in.ts, which submit-lead enforces.

CREATE OR REPLACE FUNCTION public.open_house_sign_in_ended(_open_house_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.open_houses o
      JOIN public.profiles p ON p.id = o.user_id
     WHERE o.id = _open_house_id
       AND (p.is_published IS TRUE OR o.user_id = auth.uid())
       AND (
         o.status = 'completed'
         OR (o.status = 'scheduled' AND o.ends_at <= now() - interval '12 hours')
       )
  );
$function$;

COMMENT ON FUNCTION public.open_house_sign_in_ended(uuid) IS
  'Kiosk: whether this open house took sign-ins and has ended (US-661). False for one still open, cancelled, unknown, or of an unpublished agent.';

REVOKE ALL ON FUNCTION public.open_house_sign_in_ended(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.open_house_sign_in_ended(uuid) TO anon, authenticated, service_role;
