/**
 * The follow-up workflows' reads and writes (US-705), over the service-role
 * client, which RLS does not hold back: every write names the owner.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import type { ClientEmailInput, SendClientEmailResult } from '../_shared/client-email.ts';
import { isLeadStatus } from '../_shared/lead-status.ts';
import type { DueStep, DueStepReads } from './workflow-preview.ts';
import { assertLeadOwnedBy, taskAssignee, type LeadReader } from './workflow-ownership.ts';
import { workflowNoteRow } from './workflow-note.ts';
import type { Claim, WorkflowStore } from './workflows.ts';

function fail(what: string, error: { message: string; code?: string | null }): never {
  const missing = ['42P01', '42703', '42883', 'PGRST202', 'PGRST204', 'PGRST205'].includes(error.code ?? '');
  throw new Error(`${what}: ${error.message}${missing ? ' (is a migration missing?)' : ''}`);
}

export function supabaseWorkflowStore(
  supabase: SupabaseClient,
  sendEmail: (input: ClientEmailInput) => Promise<SendClientEmailResult>
): WorkflowStore {
  /** A row this step already wrote, on a try whose result was never recorded, is left alone. */
  const addActivity = async (row: Record<string, unknown>) => {
    const { error } = await supabase
      .from('lead_activities')
      .upsert(row, { onConflict: 'id', ignoreDuplicates: true });
    if (error) fail('writing to the timeline', error);
  };

  return {
    async stopEnded() {
      const { data, error } = await supabase.rpc('stop_ended_workflow_runs');
      if (error) fail('stopping ended runs', error);
      return Number(data ?? 0);
    },

    async claim() {
      const { data, error } = await supabase.rpc('claim_workflow_step');
      if (error) fail('claiming a step', error);
      const state = (data as { state?: unknown } | null)?.state;
      if (state !== 'none' && state !== 'stopped' && state !== 'run') throw new Error('claiming a step: no answer');
      return data as Claim;
    },

    async finish(step, node, outcome, nextNodeId) {
      const { data, error } = await supabase.rpc('finish_workflow_step', {
        _queue_id: step.queue_id,
        _lease: step.lease,
        _result: outcome.result,
        _node_type: node.type,
        _node_name: node.label,
        _output: outcome.output ?? {},
        _next_node: nextNodeId,
        _delay_seconds: outcome.delaySeconds ?? 0,
        _reason: outcome.reason ?? null,
        _message: outcome.message ?? null,
        _attention: outcome.attention ?? false,
      });
      if (error) fail('recording a step', error);
      return data === 'recorded' ? 'recorded' : 'lost';
    },

    sendEmail,

    async createTask(task) {
      const lead = await assertLeadOwnedBy(supabase as unknown as LeadReader, task.leadId, task.ownerId);
      await addActivity({
        id: task.id,
        lead_id: task.leadId,
        // The teammate the lead was given to, if there is one.
        user_id: taskAssignee(lead.assigned_to, lead),
        activity_type: 'task',
        title: task.title,
        content: task.notes,
        task_due_date: task.dueAt.toISOString(),
        task_priority: task.priority,
        is_internal: true,
        metadata: { source: 'workflow', workflow_id: task.workflowId, node_id: task.nodeId },
      });
    },

    async updateLead({ noteId, leadId, ownerId, status, note, workflowId, nodeId }) {
      await assertLeadOwnedBy(supabase as unknown as LeadReader, leadId, ownerId);
      const row = workflowNoteRow({ leadId, ownerId, content: note, workflowId, nodeId });
      if (row) await addActivity({ id: noteId, ...row });
      if (status) {
        if (!isLeadStatus(status)) throw new Error('not a lead status');
        const { error } = await supabase
          .from('leads')
          .update({ status })
          .eq('id', leadId)
          .eq('user_id', ownerId)
          .neq('status', status);
        if (error) fail('changing the lead status', error);
      }
    },
  };
}

/** The dry run's one read. */
export function supabaseDueStepReads(supabase: SupabaseClient): DueStepReads {
  return {
    async listDueSteps(now, limit) {
      const { data, error } = await supabase
        .from('workflow_execution_queue')
        .select('node_id, scheduled_for, workflow_executions!inner(status, workflows!inner(nodes, edges))')
        .in('workflow_executions.status', ['pending', 'running'])
        .lte('scheduled_for', now)
        .order('scheduled_for', { ascending: true })
        .limit(limit);
      if (error) fail('reading workflow_execution_queue', error);
      const rows = (data ?? []) as unknown as {
        node_id: string;
        scheduled_for: string;
        workflow_executions: { workflows: { nodes: unknown; edges: unknown } };
      }[];
      return rows.map(
        (r): DueStep => ({
          nodeId: r.node_id,
          scheduledFor: r.scheduled_for,
          nodes: r.workflow_executions.workflows.nodes,
          edges: r.workflow_executions.workflows.edges,
        })
      );
    },
  };
}
