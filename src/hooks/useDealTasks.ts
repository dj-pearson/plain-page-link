/**
 * Tasks on deals (US-718): the agent's own, and the review request a close
 * writes (US-707). All of them are lead_activities rows with a deal and no lead,
 * so the dashboard's "Due today" and the morning email already carry them.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { DEAL_TASK_COLUMNS, type DealTask } from '@/hooks/useOpenDealTasks';
import { errorHandler } from '@/lib/errorHandler';
import { hasNoDealTasks } from '@/lib/dealTaskSupport';

/** One deal's tasks: to do first, soonest due first, then the finished ones. */
export function useDealTasks(dealId: string) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['lead-tasks'] });

  const query = useQuery({
    queryKey: ['lead-tasks', 'deal', dealId],
    queryFn: async (): Promise<DealTask[]> => {
      const { data, error } = await supabase
        .from('lead_activities')
        .select(DEAL_TASK_COLUMNS)
        .eq('deal_id', dealId)
        .order('task_completed_at', { ascending: false, nullsFirst: true })
        .order('task_due_date', { ascending: true })
        .limit(200);
      if (hasNoDealTasks(error)) return [];
      if (error) throw error;
      return data as DealTask[];
    },
  });

  const addTask = useMutation({
    mutationFn: async ({ title, dueAt }: { title: string; dueAt: string }) => {
      const { error } = await supabase.rpc('add_deal_task', {
        p_deal_id: dealId,
        p_title: title,
        p_due_at: dueAt,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      void invalidate();
      toast.success('Task added');
    },
    onError: (error) => {
      // PGRST202: the app is ahead of 20261223000718.
      if ((error as { code?: string }).code === 'PGRST202') {
        toast.error('Adding tasks to a deal is not available yet. Please try again later.');
        return;
      }
      errorHandler.captureException(error, { action: 'add_deal_task', component: 'useDealTasks' });
      toast.error('The task was not added. Please try again.');
    },
  });

  const removeTask = useMutation({
    mutationFn: async (taskId: string) => {
      const { error } = await supabase.from('lead_activities').delete().eq('id', taskId);
      if (error) throw error;
    },
    onSuccess: () => toast.success('Task removed'),
    onError: (error) => {
      errorHandler.captureException(error, {
        action: 'remove_deal_task',
        component: 'useDealTasks',
      });
      toast.error('The task was not removed. Please try again.');
    },
    onSettled: invalidate,
  });

  return { ...query, addTask, removeTask };
}
