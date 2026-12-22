/**
 * One workflow: loading it, saving it, switching it on or off, and the runs it
 * has made (US-705).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database, Json } from '@/integrations/supabase/types';
import { PLAN_USAGE_QUERY_KEY } from '@/hooks/usePlanUsage';
import { rowToWorkflow, WORKFLOWS_QUERY_KEY } from '@/hooks/useWorkflows';
import { errorHandler } from '@/lib/errorHandler';
import { toGraph, type WorkflowDraft } from '@/lib/workflowDraft';
import { useAuthStore } from '@/stores/useAuthStore';
import type { Workflow } from '@/types/workflow';

type Tables = Database['public']['Tables'];

export type WorkflowRun = Pick<
  Tables['workflow_executions']['Row'],
  'id' | 'status' | 'stop_reason' | 'error_message' | 'next_step_at' | 'created_at' | 'completed_at'
> & {
  leads: { name: string } | null;
  contacts: { first_name: string; last_name: string | null } | null;
  workflow_execution_steps: Pick<
    Tables['workflow_execution_steps']['Row'],
    'id' | 'node_id' | 'node_type' | 'node_name' | 'status' | 'error_message' | 'created_at'
  >[];
};

export const RUNS_SHOWN = 50;

const report = (action: string) => (error: unknown) =>
  errorHandler.captureException(error as Error, { action, component: 'useWorkflow' });

/** `id` is undefined for a workflow that has not been saved yet. */
export function useWorkflow(id: string | undefined) {
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();
  const queryKey = [...WORKFLOWS_QUERY_KEY, userId, 'one', id];
  const runsKey = [...queryKey, 'runs'];

  const query = useQuery({
    queryKey,
    enabled: !!userId && !!id,
    queryFn: async (): Promise<Workflow | null> => {
      const { data, error } = await supabase
        .from('workflows')
        .select('*')
        .eq('id', id!)
        .eq('user_id', userId!)
        .maybeSingle();
      if (error) throw error;
      return data && rowToWorkflow(data);
    },
    // The page holds unsaved edits; a refetch behind them helps nobody.
    refetchOnWindowFocus: false,
  });

  const runs = useQuery({
    queryKey: runsKey,
    enabled: !!userId && !!id,
    queryFn: async (): Promise<WorkflowRun[]> => {
      const { data, error } = await supabase
        .from('workflow_executions')
        .select(
          'id, status, stop_reason, error_message, next_step_at, created_at, completed_at, leads(name), contacts(first_name, last_name), workflow_execution_steps(id, node_id, node_type, node_name, status, error_message, created_at)'
        )
        .eq('workflow_id', id!)
        .eq('user_id', userId!)
        .not('trigger_key', 'is', null)
        .order('created_at', { ascending: false })
        .order('created_at', { referencedTable: 'workflow_execution_steps', ascending: true })
        .limit(RUNS_SHOWN);
      if (error) throw error;
      return data;
    },
  });

  const changed = () => {
    void queryClient.invalidateQueries({ queryKey: WORKFLOWS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: PLAN_USAGE_QUERY_KEY });
  };

  /** Saves the steps and returns the workflow's id. */
  const save = useMutation({
    mutationFn: async (draft: WorkflowDraft): Promise<string> => {
      if (!userId) throw new Error('User not authenticated');
      const { nodes, edges } = toGraph(draft);
      const row = {
        name: draft.name.trim(),
        nodes: nodes as unknown as Json,
        edges: edges as unknown as Json,
      };
      const { data, error } = id
        ? await supabase
            .from('workflows')
            .update({ ...row, version: (query.data?.version ?? 1) + 1 })
            .eq('id', id)
            .eq('user_id', userId)
            .select('*')
        : await supabase
            .from('workflows')
            .insert({ ...row, user_id: userId, is_active: false })
            .select('*');
      if (error) throw error;
      // RLS filters rather than refuses: no row back means nothing was saved.
      if (data.length === 0) throw new Error('Workflow not found');
      const saved = rowToWorkflow(data[0]);
      queryClient.setQueryData([...WORKFLOWS_QUERY_KEY, userId, 'one', saved.id], saved);
      return saved.id;
    },
    onSuccess: changed,
    onError: report('save_workflow'),
  });

  const setActive = useMutation({
    mutationFn: async (isActive: boolean) => {
      const { data, error } = await supabase
        .from('workflows')
        .update({ is_active: isActive })
        .eq('id', id!)
        .eq('user_id', userId!)
        .select('*');
      if (error) throw error;
      if (data.length === 0) throw new Error('Workflow not found');
      queryClient.setQueryData(queryKey, rowToWorkflow(data[0]));
    },
    onSuccess: changed,
    onError: report('switch_workflow'),
  });

  const stopRun = useMutation({
    mutationFn: async (runId: string) => {
      const { error } = await supabase.rpc('stop_workflow_run', { p_run_id: runId });
      if (error) throw error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: runsKey }),
    onError: report('stop_workflow_run'),
  });

  return {
    workflow: query.data,
    isLoading: query.isLoading,
    error: query.error,
    refetch: query.refetch,
    runs,
    save,
    setActive,
    stopRun,
  };
}
