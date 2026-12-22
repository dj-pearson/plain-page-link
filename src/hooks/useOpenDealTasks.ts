/**
 * What is next on each open deal (US-718). Apart from useDealTasks because the
 * pipeline page shows this on first paint and changes a task only in a dialog.
 */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { hasNoDealTasks } from '@/lib/dealTaskSupport';

export interface DealTask {
  id: string;
  deal_id: string;
  /** Null on a task the agent added. */
  deal_task: string | null;
  title: string | null;
  task_due_date: string | null;
  task_completed_at: string | null;
}

export const DEAL_TASK_COLUMNS = 'id, deal_id, deal_task, title, task_due_date, task_completed_at';

/** Every unfinished task on the agent's deals, the soonest due first. */
export function useOpenDealTasks(enabled: boolean) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: ['lead-tasks', 'deals', userId],
    queryFn: async (): Promise<DealTask[]> => {
      const { data, error } = await supabase
        .from('lead_activities')
        .select(DEAL_TASK_COLUMNS)
        .eq('user_id', userId!)
        .not('deal_id', 'is', null)
        .is('task_completed_at', null)
        .order('task_due_date', { ascending: true })
        .limit(1000);
      if (hasNoDealTasks(error)) return [];
      if (error) throw error;
      return data as DealTask[];
    },
    enabled: enabled && !!userId,
    staleTime: 60 * 1000,
  });
}
