-- US-705: follow-up sequences run.
--
-- A new lead, or a deal reaching a stage, starts one run of each of the agent's
-- switched-on workflows that asks for it. A run has exactly one step waiting at
-- a time (one workflow_execution_queue row), so an outage delays a sequence but
-- can never bunch its emails up. The hourly job claims due steps one by one.
--
-- The rules, all enforced here so that no caller can skip them:
--
--   Once        workflow_executions_once: a workflow runs once for a lead, and
--               once for a deal and stage, ever. Moving a deal back and forth, or
--               switching the workflow off and on, does not start it again. It
--               also does not start while the same person is still in it.
--   New only    Only the insert of a lead or the move of a deal starts a run.
--               Switching a workflow on enrols nobody. A deal added at a later
--               stage is an existing deal being typed in, so only its first
--               stage counts as reached on insert, and a sale that closed
--               over 30 days ago starts nothing.
--   Whose       A run belongs to the workflow's owner and only ever points at
--               that owner's own lead, deal and client.
--   Not for     sample leads, leads the plan has locked, and people who have
--               unsubscribed: no run is made.
--   Never blocks the queueing triggers swallow every error. An enquiry is worth
--               more than a sequence.
--   Two runners FOR UPDATE SKIP LOCKED plus a lease. The lease outlives the
--               transaction, so a step being run is not claimed again, and it
--               expires after ten minutes, so a runner that dies does not strand
--               it. Only the holder of the current lease may record a result.
--   Failing     the first try and three more; a crash counts as a try.
--   Stale       a step more than 72 hours late stops its run and does nothing.
--               "Thanks for your message" weeks later is worse than silence, and
--               the hourly job had never run when this was written.
--   Edited      steps are read from the workflow when they run, so an edit
--               applies to everybody who has not reached that step. A run whose
--               next step was removed stops.
--   Switched off every run of the workflow stops, and does not resume.
--
-- Nothing starts a workflow when a lead's status changes, so a step that
-- changes the status cannot start another run.
--
-- Lock order: workflows, then queue rows, then executions. Whatever ends runs in
-- bulk touches executions only and clears queue rows with SKIP LOCKED.

-- A workflow switched on before today was switched on under the words "runs only
-- when you start it, and email steps don't send yet". Emailing that agent's
-- clients on the strength of it would be wrong, so they start switched off.
-- Only while trigger_key is missing: run again, this must not switch off what
-- agents have since turned on.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'workflow_executions' AND column_name = 'trigger_key') THEN
    UPDATE public.workflows SET is_active = false WHERE is_active;
  END IF;
END $$;

ALTER TABLE public.workflow_executions
  ADD COLUMN IF NOT EXISTS lead_id uuid REFERENCES public.leads(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deal_id uuid REFERENCES public.deals(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  -- lead:<id>, or deal:<id>:<stage>. NULL on rows from before this migration.
  ADD COLUMN IF NOT EXISTS trigger_key text,
  ADD COLUMN IF NOT EXISTS stop_reason text,
  ADD COLUMN IF NOT EXISTS next_step_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS workflow_executions_once
  ON public.workflow_executions (workflow_id, trigger_key) WHERE trigger_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_workflow_executions_open
  ON public.workflow_executions (workflow_id) WHERE status IN ('pending', 'running');
CREATE INDEX IF NOT EXISTS idx_workflow_executions_lead
  ON public.workflow_executions (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_workflow_executions_deal
  ON public.workflow_executions (deal_id) WHERE deal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_workflow_executions_contact
  ON public.workflow_executions (contact_id) WHERE contact_id IS NOT NULL;

COMMENT ON COLUMN public.workflow_executions.stop_reason IS
  'US-705: why a run ended early; the words for each are STOP_REASONS in _shared/workflow-definition.ts.';

-- "Test run" recorded runs that nothing ever carried out. They are not running.
UPDATE public.workflow_executions
   SET status = 'cancelled', stop_reason = 'never_ran', completed_at = now()
 WHERE trigger_key IS NULL AND status IN ('pending', 'running', 'paused');
DELETE FROM public.workflow_execution_queue q
 USING public.workflow_executions e
 WHERE e.id = q.execution_id AND e.trigger_key IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS workflow_execution_queue_one_per_run
  ON public.workflow_execution_queue (execution_id);

-- What the queue replaces. Two had no caller, and the third only wrote a row.
DROP FUNCTION IF EXISTS public.start_workflow_execution(uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.complete_workflow_execution(uuid, text, jsonb, text, text);
DROP FUNCTION IF EXISTS public.get_scheduled_workflows(integer);

-- ---------------------------------------------------------------------------
-- Why a run must not go on, or NULL. Asked when it is made, before each step,
-- and of every open run once an hour.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.workflow_run_stop_reason(_run public.workflow_executions)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_lead public.leads%ROWTYPE;
  v_deal public.deals%ROWTYPE;
  v_contact public.contacts%ROWTYPE;
  v_stage text;
  v_hash text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.workflows w
                  WHERE w.id = _run.workflow_id AND w.user_id = _run.user_id AND w.is_active) THEN
    RETURN 'switched_off';
  END IF;

  IF _run.trigger_type = 'lead_created' THEN
    SELECT * INTO v_lead FROM public.leads
     WHERE id = _run.lead_id AND user_id = _run.user_id AND NOT is_sample;
    IF NOT FOUND THEN RETURN 'client_removed'; END IF;
    IF v_lead.status IN ('converted', 'closed', 'lost') THEN RETURN 'lead_closed'; END IF;
    IF EXISTS (SELECT 1 FROM public.locked_lead_ids(_run.user_id, ARRAY[v_lead.id])) THEN RETURN 'lead_locked'; END IF;
    v_hash := v_lead.email_hash;
  ELSE
    SELECT * INTO v_deal FROM public.deals WHERE id = _run.deal_id AND user_id = _run.user_id;
    IF NOT FOUND THEN RETURN 'client_removed'; END IF;
    SELECT * INTO v_contact FROM public.contacts WHERE id = _run.contact_id AND user_id = _run.user_id;
    IF NOT FOUND OR v_deal.contact_id IS DISTINCT FROM v_contact.id THEN RETURN 'client_removed'; END IF;

    v_stage := split_part(_run.trigger_key, ':', 3);
    IF v_stage IS DISTINCT FROM (CASE v_deal.status WHEN 'open' THEN v_deal.stage ELSE v_deal.status END) THEN
      RETURN 'deal_moved_on';
    END IF;
    -- A won deal's lead is expected to be closed.
    IF EXISTS (SELECT 1 FROM public.leads l
                WHERE l.id = v_deal.lead_id
                  AND (l.status = 'lost' OR (l.status = 'closed' AND v_stage <> 'won'))) THEN
      RETURN 'lead_closed';
    END IF;
    IF EXISTS (SELECT 1 FROM public.locked_lead_ciphertexts(
                 _run.user_id, ARRAY[v_contact.encrypted_email, v_contact.encrypted_phone])) THEN
      RETURN 'lead_locked';
    END IF;
    v_hash := v_contact.email_hash;
  END IF;

  IF EXISTS (SELECT 1 FROM public.client_email_optouts o
              WHERE o.user_id = _run.user_id
                AND (o.email_hash = v_hash OR o.lead_id = _run.lead_id OR o.contact_id = _run.contact_id)) THEN
    RETURN 'unsubscribed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.email_suppressions s WHERE s.email_hash = v_hash) THEN
    RETURN 'suppressed';
  END IF;
  RETURN NULL;
END;
$function$;

-- ---------------------------------------------------------------------------
-- Starting runs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.queue_workflow_runs(
  _user_id uuid,
  _trigger text,
  _key text,
  _facts jsonb,
  _lead_id uuid,
  _deal_id uuid,
  _contact_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_workflow record;
  v_node jsonb;
  v_config jsonb;
  v_run public.workflow_executions%ROWTYPE;
  -- The enquiry's consent is recorded just after the lead is stored.
  v_due timestamptz := now() + interval '5 minutes';
BEGIN
  FOR v_workflow IN
    SELECT id, version, nodes FROM public.workflows WHERE user_id = _user_id AND is_active ORDER BY created_at, id
  LOOP
    -- nodes is whatever the agent's browser saved. One bad workflow must not
    -- cost the others their run.
    BEGIN
      SELECT n INTO v_node FROM jsonb_array_elements(v_workflow.nodes) n WHERE n ->> 'type' = 'trigger' LIMIT 1;
      CONTINUE WHEN NOT FOUND OR v_node ->> 'subtype' IS DISTINCT FROM _trigger;
      v_config := coalesce(v_node -> 'config', '{}'::jsonb);
      IF _trigger = 'lead_created' THEN
        CONTINUE WHEN jsonb_typeof(v_config -> 'leadTypes') = 'array'
          AND jsonb_array_length(v_config -> 'leadTypes') > 0
          AND NOT (v_config -> 'leadTypes') ? (_facts ->> 'lead_type');
        CONTINUE WHEN EXISTS (
          SELECT 1 FROM public.workflow_executions e JOIN public.leads l ON l.id = e.lead_id
           WHERE e.workflow_id = v_workflow.id AND e.status IN ('pending', 'running')
             AND l.email_hash = _facts ->> 'email_hash');
      ELSE
        CONTINUE WHEN v_config ->> 'stage' IS DISTINCT FROM _facts ->> 'stage'
          OR coalesce(v_config ->> 'side', 'any') NOT IN ('any', _facts ->> 'side');
        CONTINUE WHEN EXISTS (
          SELECT 1 FROM public.workflow_executions e
           WHERE e.workflow_id = v_workflow.id AND e.status IN ('pending', 'running') AND e.contact_id = _contact_id);
      END IF;

      INSERT INTO public.workflow_executions (
        workflow_id, user_id, workflow_version, status, trigger_type, trigger_key,
        lead_id, deal_id, contact_id, next_step_at)
      VALUES (
        v_workflow.id, _user_id, coalesce(v_workflow.version, 1), 'pending', _trigger, _key,
        _lead_id, _deal_id, _contact_id, v_due)
      ON CONFLICT (workflow_id, trigger_key) WHERE trigger_key IS NOT NULL DO NOTHING
      RETURNING * INTO v_run;
      CONTINUE WHEN NOT FOUND;

      IF public.workflow_run_stop_reason(v_run) IS NOT NULL THEN
        DELETE FROM public.workflow_executions WHERE id = v_run.id;
      ELSE
        INSERT INTO public.workflow_execution_queue (execution_id, node_id, scheduled_for)
        VALUES (v_run.id, v_node ->> 'id', v_due);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'workflow % was not started (%)', v_workflow.id, SQLSTATE;
    END;
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.queue_lead_workflows()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  BEGIN
    -- A lead entered with an old date is a record being copied in.
    IF NEW.created_at > now() - interval '1 day' THEN
      PERFORM public.queue_workflow_runs(
        NEW.user_id, 'lead_created', 'lead:' || NEW.id,
        jsonb_build_object('lead_type', NEW.lead_type, 'email_hash', NEW.email_hash),
        NEW.id, NULL, NULL);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'workflows for lead % were not queued (%)', NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS queue_lead_workflows ON public.leads;
CREATE TRIGGER queue_lead_workflows
  AFTER INSERT ON public.leads
  FOR EACH ROW WHEN (NEW.is_sample IS NOT TRUE)
  EXECUTE FUNCTION public.queue_lead_workflows();

CREATE OR REPLACE FUNCTION public.queue_deal_workflows()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_stage text;
BEGIN
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status = 'open' AND NEW.stage = 'consultation' THEN v_stage := NEW.stage; END IF;
    ELSIF NEW.status = 'open' AND NEW.stage IS DISTINCT FROM OLD.stage THEN
      v_stage := NEW.stage;
    ELSIF NEW.status = 'won' AND OLD.status IS DISTINCT FROM 'won'
          AND NEW.actual_close_date >= current_date - 30 THEN
      -- A sale that closed longer ago is a record being copied in.
      v_stage := 'won';
    END IF;
    IF v_stage IS NOT NULL AND NEW.contact_id IS NOT NULL THEN
      PERFORM public.queue_workflow_runs(
        NEW.user_id, 'deal_stage_changed', 'deal:' || NEW.id || ':' || v_stage,
        jsonb_build_object('side', NEW.side, 'stage', v_stage),
        NEW.lead_id, NEW.id, NEW.contact_id);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'workflows for deal % were not queued (%)', NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS queue_deal_workflows ON public.deals;
CREATE TRIGGER queue_deal_workflows
  AFTER INSERT OR UPDATE OF stage, status ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.queue_deal_workflows();

-- ---------------------------------------------------------------------------
-- Ending runs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.workflow_switched()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  UPDATE public.workflow_executions
     SET status = 'cancelled', stop_reason = 'switched_off', next_step_at = NULL, completed_at = now()
   WHERE workflow_id = NEW.id AND status IN ('pending', 'running');
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS stop_runs_when_switched_off ON public.workflows;
CREATE TRIGGER stop_runs_when_switched_off
  AFTER UPDATE OF is_active ON public.workflows
  FOR EACH ROW WHEN (OLD.is_active IS TRUE AND NEW.is_active IS NOT TRUE)
  EXECUTE FUNCTION public.workflow_switched();

-- The agent stops one person's sequence. True when there was one to stop.
CREATE OR REPLACE FUNCTION public.stop_workflow_run(p_run_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  UPDATE public.workflow_executions
     SET status = 'cancelled', stop_reason = 'stopped_by_agent', next_step_at = NULL, completed_at = now()
   WHERE id = p_run_id AND user_id = auth.uid() AND status IN ('pending', 'running');
  RETURN FOUND;
END;
$function$;

-- Ends every open run that must not go on, so the agent sees it stopped now
-- and not on the day the next step was due.
CREATE OR REPLACE FUNCTION public.stop_ended_workflow_runs()
RETURNS integer
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_run public.workflow_executions%ROWTYPE;
  v_reason text;
  v_stopped integer := 0;
BEGIN
  FOR v_run IN
    SELECT * FROM public.workflow_executions WHERE status IN ('pending', 'running') FOR UPDATE SKIP LOCKED
  LOOP
    v_reason := public.workflow_run_stop_reason(v_run);
    IF v_reason IS NOT NULL THEN
      UPDATE public.workflow_executions
         SET status = 'cancelled', stop_reason = v_reason, next_step_at = NULL, completed_at = now()
       WHERE id = v_run.id;
      v_stopped := v_stopped + 1;
    END IF;
  END LOOP;

  DELETE FROM public.workflow_execution_queue WHERE id IN (
    SELECT q.id FROM public.workflow_execution_queue q
      JOIN public.workflow_executions e ON e.id = q.execution_id
     WHERE e.status NOT IN ('pending', 'running')
     FOR UPDATE OF q SKIP LOCKED);
  RETURN v_stopped;
END;
$function$;

-- ---------------------------------------------------------------------------
-- claim_workflow_step: the next due step, leased to the caller.
--
-- {"state": "none"}                nothing is due
-- {"state": "stopped", "reason"}   the due run had to end; ask again
-- {"state": "run", ...}            run it, then call finish_workflow_step
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_workflow_step()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_item public.workflow_execution_queue%ROWTYPE;
  v_run public.workflow_executions%ROWTYPE;
  v_reason text;
  v_status text := 'cancelled';
  v_lease text := gen_random_uuid()::text;
  v_answer jsonb;
BEGIN
  SELECT q.* INTO v_item
    FROM public.workflow_execution_queue q
    JOIN public.workflow_executions e ON e.id = q.execution_id
   WHERE q.scheduled_for <= now()
     AND (q.locked_at IS NULL OR q.locked_at < now() - interval '10 minutes')
     AND e.status IN ('pending', 'running')
   ORDER BY q.scheduled_for, q.id
   LIMIT 1
   FOR UPDATE OF q SKIP LOCKED;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'none'); END IF;

  SELECT * INTO v_run FROM public.workflow_executions WHERE id = v_item.execution_id FOR UPDATE;
  IF v_run.status NOT IN ('pending', 'running') THEN
    -- Stopped between the two reads.
    DELETE FROM public.workflow_execution_queue WHERE id = v_item.id;
    RETURN jsonb_build_object('state', 'stopped', 'reason', v_run.stop_reason);
  END IF;

  v_reason := public.workflow_run_stop_reason(v_run);
  IF v_reason IS NULL AND v_item.scheduled_for < now() - interval '72 hours' THEN
    v_reason := 'too_late';
  END IF;
  IF v_reason IS NULL AND v_item.attempts >= 4 THEN
    v_reason := 'step_failed';
    v_status := 'failed';
  END IF;
  IF v_reason IS NOT NULL THEN
    UPDATE public.workflow_executions
       SET status = v_status, stop_reason = v_reason, next_step_at = NULL, completed_at = now(),
           error_node_id = CASE WHEN v_status = 'failed' THEN v_item.node_id END
     WHERE id = v_run.id;
    DELETE FROM public.workflow_execution_queue WHERE id = v_item.id;
    RETURN jsonb_build_object('state', 'stopped', 'reason', v_reason);
  END IF;

  UPDATE public.workflow_execution_queue
     SET locked_at = now(), locked_by = v_lease, attempts = attempts + 1
   WHERE id = v_item.id;
  UPDATE public.workflow_executions
     SET status = 'running', started_at = coalesce(started_at, now()), current_node_id = v_item.node_id
   WHERE id = v_run.id;

  SELECT jsonb_build_object(
    'state', 'run',
    'queue_id', v_item.id,
    'lease', v_lease,
    'attempt', v_item.attempts + 1,
    'run_id', v_run.id,
    'workflow_id', v_run.workflow_id,
    'workflow_name', w.name,
    'user_id', v_run.user_id,
    'node_id', v_item.node_id,
    'nodes', w.nodes,
    'edges', w.edges,
    'trigger', v_run.trigger_type,
    'trigger_key', v_run.trigger_key,
    'lead_id', coalesce(d.lead_id, l.id, c.lead_id),
    'deal_id', v_run.deal_id,
    'contact_id', v_run.contact_id,
    'time_zone', p.timezone,
    -- For the words in an email. No address, phone or note is read.
    'client_name', coalesce(c.first_name, l.name),
    'agent_name', coalesce(nullif(btrim(p.full_name), ''), p.username),
    'listing_address', coalesce(nullif(btrim(d.property_address), ''), asked.address),
    'open_house_address', oh_listing.address
  ) INTO v_answer
    FROM public.workflows w
    LEFT JOIN public.profiles p ON p.id = v_run.user_id
    LEFT JOIN public.deals d ON d.id = v_run.deal_id AND d.user_id = v_run.user_id
    LEFT JOIN public.contacts c ON c.id = v_run.contact_id AND c.user_id = v_run.user_id
    LEFT JOIN public.leads l ON l.id = v_run.lead_id AND l.user_id = v_run.user_id
    LEFT JOIN public.listings asked ON asked.id = l.listing_id AND asked.user_id = v_run.user_id
    LEFT JOIN public.open_houses oh ON oh.id = l.open_house_id AND oh.user_id = v_run.user_id
    LEFT JOIN public.listings oh_listing ON oh_listing.id = oh.listing_id
   WHERE w.id = v_run.workflow_id;
  RETURN v_answer;
END;
$function$;

-- ---------------------------------------------------------------------------
-- finish_workflow_step: records what a claimed step did and moves the run on.
--
--   _result  done      did its work
--            skipped   had nothing it could do; the run goes on
--            retry     try again after _delay_seconds, or end the run if this
--                      was the last try
--            defer     not now (night); does not count as a try
--            stop      the run ends with _reason. _attention marks one the agent
--                      can do something about
--   _next_node, _delay_seconds   where the run goes after done or skipped
--
-- Returns 'recorded', or 'lost' when the lease is no longer the caller's: the
-- step has been handed to someone else and this result is dropped.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finish_workflow_step(
  _queue_id uuid,
  _lease text,
  _result text,
  _node_type text,
  _node_name text,
  _output jsonb DEFAULT '{}'::jsonb,
  _next_node text DEFAULT NULL,
  _delay_seconds integer DEFAULT 0,
  _reason text DEFAULT NULL,
  _message text DEFAULT NULL,
  _attention boolean DEFAULT false
)
RETURNS text
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_item public.workflow_execution_queue%ROWTYPE;
  v_run public.workflow_executions%ROWTYPE;
  v_result text := _result;
  v_reason text := _reason;
  v_attention boolean := _attention;
  v_due timestamptz := now() + make_interval(secs => greatest(coalesce(_delay_seconds, 0), 0));
  v_step uuid;
BEGIN
  IF _result IS NULL OR _result NOT IN ('done', 'skipped', 'retry', 'defer', 'stop') THEN
    RAISE EXCEPTION 'finish_workflow_step: % is not a result', _result USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO v_item FROM public.workflow_execution_queue WHERE id = _queue_id AND locked_by = _lease FOR UPDATE;
  IF NOT FOUND THEN RETURN 'lost'; END IF;
  SELECT * INTO v_run FROM public.workflow_executions WHERE id = v_item.execution_id FOR UPDATE;

  IF v_result = 'retry' AND v_item.attempts >= 4 THEN
    v_result := 'stop';
    v_reason := 'step_failed';
    v_attention := true;
  END IF;

  IF v_result <> 'defer' THEN
    SELECT id INTO v_step FROM public.workflow_execution_steps
     WHERE execution_id = v_run.id AND node_id = v_item.node_id;
    IF NOT FOUND THEN
      INSERT INTO public.workflow_execution_steps (execution_id, node_id, node_type, node_name, started_at)
      VALUES (v_run.id, v_item.node_id, _node_type, left(_node_name, 200), v_item.locked_at)
      RETURNING id INTO v_step;
    END IF;
    UPDATE public.workflow_execution_steps
       SET status = CASE v_result WHEN 'done' THEN 'completed' WHEN 'skipped' THEN 'skipped'
                                  WHEN 'retry' THEN 'waiting' ELSE 'failed' END,
           output_data = coalesce(_output, '{}'::jsonb),
           error_message = left(_message, 500),
           retry_count = v_item.attempts - 1,
           completed_at = CASE WHEN v_result = 'retry' THEN NULL ELSE now() END
     WHERE id = v_step;
  END IF;

  -- Stopped while the step was being carried out: what it did is recorded, and
  -- nothing follows it.
  IF v_run.status NOT IN ('pending', 'running') THEN
    DELETE FROM public.workflow_execution_queue WHERE id = v_item.id;
    RETURN 'recorded';
  END IF;

  IF v_result IN ('retry', 'defer') THEN
    UPDATE public.workflow_execution_queue
       SET locked_at = NULL, locked_by = NULL, scheduled_for = v_due, last_error = left(v_reason, 200),
           attempts = attempts - CASE WHEN v_result = 'defer' THEN 1 ELSE 0 END
     WHERE id = v_item.id;
    UPDATE public.workflow_executions SET next_step_at = v_due WHERE id = v_run.id;
    RETURN 'recorded';
  END IF;

  -- A step already taken is never taken again, whatever the edges say.
  IF v_result <> 'stop' AND _next_node IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.workflow_execution_steps WHERE execution_id = v_run.id AND node_id = _next_node
  ) THEN
    UPDATE public.workflow_execution_queue
       SET node_id = _next_node, scheduled_for = v_due, attempts = 0,
           locked_at = NULL, locked_by = NULL, last_error = NULL
     WHERE id = v_item.id;
    UPDATE public.workflow_executions SET next_step_at = v_due WHERE id = v_run.id;
    RETURN 'recorded';
  END IF;

  UPDATE public.workflow_executions
     SET status = CASE WHEN v_result <> 'stop' THEN 'completed' WHEN v_attention THEN 'failed' ELSE 'cancelled' END,
         stop_reason = CASE WHEN v_result = 'stop' THEN v_reason END,
         error_message = CASE WHEN v_result = 'stop' THEN left(_message, 500) END,
         error_node_id = CASE WHEN v_result = 'stop' THEN v_item.node_id END,
         current_node_id = NULL, next_step_at = NULL, completed_at = now()
   WHERE id = v_run.id;
  DELETE FROM public.workflow_execution_queue WHERE id = v_item.id;
  RETURN 'recorded';
END;
$function$;

-- How each of the caller's workflows is doing. Invoker rights: RLS decides.
CREATE OR REPLACE FUNCTION public.workflow_run_counts()
RETURNS TABLE (workflow_id uuid, in_progress bigint, finished bigint, stopped bigint, needs_attention bigint)
LANGUAGE sql
STABLE
SET search_path = public, extensions, pg_temp
AS $function$
  SELECT e.workflow_id,
         count(*) FILTER (WHERE e.status IN ('pending', 'running')),
         count(*) FILTER (WHERE e.status = 'completed'),
         count(*) FILTER (WHERE e.status = 'cancelled'),
         count(*) FILTER (WHERE e.status = 'failed')
    FROM public.workflow_executions e
   WHERE e.user_id = auth.uid() AND e.trigger_key IS NOT NULL
   GROUP BY e.workflow_id;
$function$;

-- The browser only reads runs, and reads the queue not at all.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.workflow_executions, public.workflow_execution_steps FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.workflow_execution_queue FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.workflow_executions, public.workflow_execution_steps, public.workflow_execution_queue TO service_role;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'workflow_run_stop_reason(public.workflow_executions)',
    'queue_workflow_runs(uuid, text, text, jsonb, uuid, uuid, uuid)',
    'queue_lead_workflows()', 'queue_deal_workflows()', 'workflow_switched()',
    'stop_workflow_run(uuid)', 'stop_ended_workflow_runs()', 'claim_workflow_step()', 'workflow_run_counts()',
    'finish_workflow_step(uuid, text, text, text, text, jsonb, text, integer, text, text, boolean)'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.stop_workflow_run(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.workflow_run_counts() TO authenticated;

COMMENT ON FUNCTION public.claim_workflow_step() IS
  'US-705: leases the next due workflow step for ten minutes. Service role only.';
COMMENT ON FUNCTION public.finish_workflow_step(uuid, text, text, text, text, jsonb, text, integer, text, text, boolean) IS
  'US-705: records a claimed step and moves its run on. Service role only.';
COMMENT ON FUNCTION public.stop_workflow_run(uuid) IS
  'US-705: the signed-in agent stops one of their own runs.';
