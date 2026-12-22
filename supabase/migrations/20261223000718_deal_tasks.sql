-- US-718: an agent's own tasks on a deal.
--
-- 20261222000707 let a lead_activities row belong to a deal, but only as the
-- review request close_deal() writes. A task the agent adds is the same kind of
-- row with deal_task NULL. That choice does two jobs:
--   the unique key (deal_id, deal_task) holds automatic tasks to one of each,
--   and NULLs are distinct, so a deal can have any number of the agent's own;
--   close_deal() and reopen_deal() delete by deal_task = 'review_request', so
--   correcting or reopening a deal never touches them.
--
-- Reading, finishing and removing one already work and stay owner only: "Agents
-- read their own deal tasks", complete_deal_task(), and the DELETE policy on
-- rows they wrote. Deleting the deal deletes its tasks.

ALTER TABLE public.lead_activities DROP CONSTRAINT IF EXISTS lead_activities_lead_or_deal;
ALTER TABLE public.lead_activities ADD CONSTRAINT lead_activities_lead_or_deal CHECK (
  (lead_id IS NOT NULL AND deal_id IS NULL AND deal_task IS NULL)
  OR (lead_id IS NULL AND deal_id IS NOT NULL AND activity_type = 'task'
      AND (deal_task IS NULL OR deal_task IN ('review_request')))
);

COMMENT ON COLUMN public.lead_activities.deal_task IS
  'Which automatic task of the deal this is (review_request). NULL on a task the agent added (US-718), and on every lead row.';

-- SECURITY DEFINER because no policy lets the browser insert a deal task
-- (US-707); it checks the owner itself. A call rather than a policy so that an
-- app ahead of this migration gets "no such function", not a refusal that reads
-- like the agent's mistake.
CREATE OR REPLACE FUNCTION public.add_deal_task(p_deal_id uuid, p_title text, p_due_at timestamptz)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_title text := btrim(coalesce(p_title, ''));
  v_id uuid;
BEGIN
  IF v_title = '' OR length(v_title) > 200 THEN
    RAISE EXCEPTION 'Say what needs doing, in 200 characters or fewer.'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_task_title';
  END IF;
  IF p_due_at IS NULL THEN
    RAISE EXCEPTION 'Pick the day it is due.'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_task_due';
  END IF;

  INSERT INTO public.lead_activities
    (user_id, deal_id, activity_type, title, task_due_date, task_priority, is_internal)
  SELECT d.user_id, d.id, 'task', v_title, p_due_at, 'medium', true
    FROM public.deals d
   WHERE d.id = p_deal_id AND d.user_id = auth.uid()
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'This deal no longer exists.'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_not_found';
  END IF;
  RETURN v_id;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.add_deal_task(uuid, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_deal_task(uuid, text, timestamptz) TO authenticated;
