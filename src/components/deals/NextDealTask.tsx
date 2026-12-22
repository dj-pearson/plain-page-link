/**
 * The next thing to do on a deal, on its card in the pipeline (US-718). Loaded
 * once a deal has a task: reading a due day in the agent's saved time zone
 * (US-740) is more than the pipeline's first paint has room for.
 */
import type { ReactElement } from 'react';
import { useAgentTimeZone } from '@/hooks/useAgentTimeZone';
import type { DealTask } from '@/hooks/useOpenDealTasks';
import { agentDay, agentTaskDueAt } from '@/lib/agentDate';
import { formatDate } from '@/lib/dateFormat';

export function NextDealTask({ task }: { task: DealTask }): ReactElement | null {
  const { timeZone } = useAgentTimeZone();
  const due = agentTaskDueAt(task.task_due_date, timeZone);
  const isLate = !!due && due < new Date();
  return (
    <p className="mb-0 break-words text-sm text-foreground">
      Next: {task.title || 'Follow up'}
      {due && (
        <span className={isLate ? 'text-red-700' : 'text-muted-foreground'}>
          {isLate ? ', was due ' : ', due '}
          {formatDate(agentDay(due, timeZone), 'MMM d')}
        </span>
      )}
    </p>
  );
}
