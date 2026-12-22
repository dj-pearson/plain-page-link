-- US-723: the setup checklist asks whether the agent has copied or shared the
-- link to their page.
--
-- activation_events knows (US-701), and the browser cannot read that table. This
-- answers the one question, for the caller only: it takes no argument.
CREATE OR REPLACE FUNCTION public.has_copied_link()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.activation_events
     WHERE user_id = auth.uid() AND event = 'first_link_copied'
  );
$$;

REVOKE EXECUTE ON FUNCTION public.has_copied_link() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_copied_link() TO authenticated, service_role;
