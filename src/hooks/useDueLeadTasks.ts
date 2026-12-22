import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { useAgentTimeZone } from '@/hooks/useAgentTimeZone';
import { endOfAgentToday } from '@/lib/agentDate';
import type { TaskPriority } from '@/hooks/useLeadActivities';

/**
 * Open follow-up tasks across every lead, for the Overview "Due today" block.
 *
 * Overdue tasks are included deliberately: a reminder that has already slipped
 * is the one the agent most needs to see, and hiding it once its date passes is
 * how a follow-up gets lost (US-103).
 */
export function useDueLeadTasks() {
  // US-549: today where the agent is, the day the morning email goes by. Asked
  // once the saved zone is known (or could not be read, when the device's day
  // is the best there is), so the list does not change under the reader.
  const { timeZone, isLoading: zoneLoading } = useAgentTimeZone();
  const cutoff = endOfAgentToday(timeZone);
  // US-256: keyed by agent, so one agent's cached tasks are never served to
  // the next one to sign in on the same device.
  const userId = useAuthStore((s) => s.user?.id ?? null);

  return useQuery({
    queryKey: ['lead-tasks', 'due', userId, cutoff],
    enabled: !!userId && !zoneLoading,
    queryFn: async () => {
      const read = (columns: string) =>
        supabase
          .from('lead_activities')
          .select(columns)
          .eq('activity_type', 'task')
          .is('task_completed_at', null)
          .lte('task_due_date', cutoff)
          .order('task_due_date', { ascending: true })
          .limit(50);

      let { data, error } = await read(`${LEAD_TASK_COLUMNS}, ${DEAL_TASK_COLUMNS}`);
      // The app can go out before the migration that gives a task a deal
      // (20261222000707). An agent's lead follow-ups must not vanish meanwhile.
      if (error && NO_DEAL_TASKS_CODES.has(error.code)) {
        ({ data, error } = await read(LEAD_TASK_COLUMNS));
      }
      if (error) throw error;
      return (data ?? []) as unknown as DueLeadTask[];
    },
  });
}

const LEAD_TASK_COLUMNS = 'id, lead_id, title, content, task_due_date, task_priority, leads(name)';
const DEAL_TASK_COLUMNS = 'deal_id, deal_task, deals(contact_id, contacts(first_name, last_name))';
/** Unknown column, unknown relationship: the database has no deal tasks yet. */
const NO_DEAL_TASKS_CODES = new Set(['42703', 'PGRST200', 'PGRST204']);

/** A follow-up on a lead or, since US-707, on a deal. */
export interface DueLeadTask {
  id: string;
  lead_id: string | null;
  deal_id?: string | null;
  deal_task?: string | null;
  deals?: {
    /** Null once the client has been deleted. */
    contact_id: string | null;
    contacts: { first_name: string; last_name: string | null } | null;
  } | null;
  title: string | null;
  content: string | null;
  task_due_date: string | null;
  task_priority: TaskPriority | null;
  leads: { name: string } | null;
}
