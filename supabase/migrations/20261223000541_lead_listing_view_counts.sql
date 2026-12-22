-- US-541 (US-276 slice 2): the lead score counts the homes a lead opened.
--
-- leads.visitor_id has joined a lead to its browser's listing_view events since
-- US-531, and the lead detail lists them, but the score never used them. The
-- Leads list scores 50 leads at a time, so it needs one count per lead in one
-- call, over the same rows the lead detail lists: different listings, opened by
-- that visitor on that agent's page, no later than the enquiry.
--
-- SECURITY INVOKER, so RLS decides: a caller sees leads they own or hold, and
-- only their own page's events inside their plan's analytics window. A lead
-- with no visitor id, or with nothing to count, returns no row, which the app
-- reads as 0. No user id argument is trusted.

CREATE OR REPLACE FUNCTION public.lead_listing_view_counts(p_lead_ids uuid[])
RETURNS TABLE (lead_id uuid, listing_views integer)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT l.id, count(DISTINCT e.target_id)::integer
    FROM public.leads l
    JOIN public.analytics_events e
      ON e.user_id = l.user_id
     AND e.visitor_id = l.visitor_id::text
     AND e.event_type = 'listing_view'
     AND e.target_id IS NOT NULL
     AND (l.created_at IS NULL OR e.occurred_at <= l.created_at)
   WHERE l.id = ANY (p_lead_ids)
     AND l.visitor_id IS NOT NULL
   GROUP BY l.id;
$$;

REVOKE EXECUTE ON FUNCTION public.lead_listing_view_counts(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lead_listing_view_counts(uuid[]) TO authenticated, service_role;
