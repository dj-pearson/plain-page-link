/** The ready-made workflows, and starting one from them (US-706). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { WORKFLOWS_QUERY_KEY } from '@/hooks/useWorkflows';
import { errorHandler } from '@/lib/errorHandler';
import { toDraft, toGraph } from '@/lib/workflowDraft';
import { useAuthStore } from '@/stores/useAuthStore';
import type { Workflow } from '@/types/workflow';
import {
  readEdges,
  readNodes,
  validateWorkflow,
} from '../../supabase/functions/_shared/workflow-definition';

export type WorkflowTemplate = Pick<Workflow, 'id' | 'name' | 'description' | 'nodes' | 'edges'>;

export function useWorkflowTemplates() {
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['workflow-templates'],
    staleTime: 60 * 60 * 1000,
    queryFn: async (): Promise<WorkflowTemplate[]> => {
      const { data, error } = await supabase
        .from('workflow_templates')
        .select('id, name, description, nodes, edges')
        .eq('is_public', true)
        // Theirs are numbered in the order they are offered.
        .order('id');
      if (error) throw error;
      return (
        data
          .map((t) => ({
            id: t.id,
            name: t.name,
            description: t.description ?? '',
            nodes: readNodes(t.nodes),
            edges: readEdges(t.edges),
          }))
          // One with steps this version does not run is not offered.
          .filter((t) => validateWorkflow(t.nodes, t.edges).length === 0)
      );
    },
  });

  /** Makes the agent's own copy, switched off, and returns its id. */
  const start = useMutation({
    mutationFn: async (template: WorkflowTemplate): Promise<string> => {
      if (!userId) throw new Error('User not authenticated');
      const { nodes, edges } = toGraph(toDraft(template));
      const { data, error } = await supabase
        .from('workflows')
        .insert({
          user_id: userId,
          name: template.name,
          nodes: nodes as unknown as Json,
          edges: edges as unknown as Json,
          is_active: false,
        })
        .select('id')
        .single();
      if (error) throw error;
      return data.id;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: WORKFLOWS_QUERY_KEY }),
    onError: (error) =>
      errorHandler.captureException(error as Error, {
        action: 'start_from_template',
        component: 'useWorkflowTemplates',
      }),
  });

  return {
    templates: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
    start,
  };
}
