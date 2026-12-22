-- US-546: a teammate's lead chips count the leads assigned to them.
--
-- With no assignee filter the Leads list shows the caller's own leads and the
-- ones another agent assigned to them, while lead_stats() counted only their
-- own, so a team member saw "New 2" above a list of nine. Analytics calls the
-- same function for the caller's own numbers and must not change, so the wider
-- count is asked for: p_include_assigned => true. It does nothing beside an
-- assignee filter, which already looks at both.
--
-- The five-argument function is dropped first: left beside a six-argument one
-- with defaults, every named-argument call would be ambiguous. Callers that do
-- not send the new argument still resolve to this one. Otherwise unchanged from
-- 20261108000557, SECURITY INVOKER included, so RLS decides which rows count.

DROP FUNCTION IF EXISTS public.lead_stats(timestamptz, integer, text, text, text);

CREATE OR REPLACE FUNCTION public.lead_stats(
  p_since timestamptz DEFAULT NULL,
  p_sla_hours integer DEFAULT 24,
  p_assignee text DEFAULT NULL,
  p_lead_type text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_include_assigned boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
  WITH mine AS (
    SELECT status, coalesce(nullif(source, ''), 'website') AS source, created_at, first_responded_at
      FROM public.leads
     WHERE (p_since IS NULL OR created_at >= p_since)
       AND CASE
             WHEN p_assignee IS NULL THEN user_id = auth.uid()
                  OR (coalesce(p_include_assigned, false) AND assigned_to = auth.uid())
             WHEN p_assignee = 'unassigned' THEN user_id = auth.uid() AND assigned_to IS NULL
             ELSE (user_id = auth.uid() OR assigned_to = auth.uid())
                  AND assigned_to::text = lower(p_assignee)
           END
       AND (p_lead_type IS NULL OR lead_type = p_lead_type)
       AND (nullif(btrim(p_search), '') IS NULL
            OR name ILIKE '%' || replace(btrim(p_search), '*', '%') || '%')
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM mine),
    'by_status', coalesce(
      (SELECT jsonb_object_agg(coalesce(status, 'new'), n)
         FROM (SELECT status, count(*) AS n FROM mine GROUP BY status) s),
      '{}'::jsonb),
    'by_source', coalesce(
      (SELECT jsonb_agg(jsonb_build_object('source', source, 'leads', n, 'converted', c) ORDER BY n DESC)
         FROM (SELECT source, count(*) AS n,
                      count(*) FILTER (WHERE status IN ('converted', 'closed')) AS c
                 FROM mine GROUP BY source) s),
      '[]'::jsonb),
    'avg_response_ms', (
      SELECT round(avg(extract(epoch FROM first_responded_at - created_at) * 1000))
        FROM mine WHERE first_responded_at IS NOT NULL AND first_responded_at >= created_at),
    'needs_attention', (
      SELECT count(*) FROM mine
       WHERE status = 'new' AND created_at < now() - make_interval(hours => greatest(p_sla_hours, 1)))
  );
$$;

REVOKE EXECUTE ON FUNCTION public.lead_stats(timestamptz, integer, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lead_stats(timestamptz, integer, text, text, text, boolean) TO authenticated, service_role;
