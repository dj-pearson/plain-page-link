/** What is still to do on one deal (US-718): add a task, tick it off, remove it. */
import { useId, useState } from 'react';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { useDealTasks } from '@/hooks/useDealTasks';
import type { DealTask } from '@/hooks/useOpenDealTasks';
import { useLeadActivities } from '@/hooks/useLeadActivities';
import { formatDate } from '@/lib/dateFormat';
import { useAgentTimeZone } from '@/hooks/useAgentTimeZone';
import { agentDateInDays, agentDay, agentDueDateToIso, agentTaskDueAt } from '@/lib/agentDate';
import { timeZoneLabel } from '@/lib/timeZone';
import { needsZoneLabel } from '@/lib/zonedTime';

export function DealTasks({ dealId }: { dealId: string }) {
  const { data: tasks = [], isError, refetch, addTask, removeTask } = useDealTasks(dealId);
  const { completeDealTask, completingTaskId } = useLeadActivities(undefined);
  const [title, setTitle] = useState('');
  // US-740: due days are the agent's own, as on the dashboard and in the email.
  const { timeZone, isLoading: zoneLoading } = useAgentTimeZone();
  const [picked, setPicked] = useState<string | null>(null);
  const due = picked ?? agentDateInDays(1, timeZone);
  const id = useId();

  const dueAt = zoneLoading ? null : agentDueDateToIso(due, timeZone);
  const showZone = !!timeZone && needsZoneLabel(timeZone, new Date());
  const add = () => {
    if (!title.trim() || !dueAt) return;
    addTask.mutate({ title: title.trim(), dueAt }, { onSuccess: () => setTitle('') });
  };

  return (
    <section aria-labelledby={`${id}-heading`} className="border-t border-border pt-4">
      <h3 id={`${id}-heading`} className="text-sm font-semibold text-foreground">
        Tasks
      </h3>
      {isError ? (
        <SectionLoadError message="The tasks did not load." onRetry={() => void refetch()} />
      ) : (
        <ul className="divide-y divide-border">
          {tasks.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              timeZone={timeZone}
              isSaving={
                completingTaskId === task.id ||
                (removeTask.isPending && removeTask.variables === task.id)
              }
              onDone={() => completeDealTask(task.id)}
              onRemove={() => removeTask.mutate(task.id)}
            />
          ))}
        </ul>
      )}
      <form
        className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <div className="flex-1 space-y-1">
          <Label htmlFor={`${id}-title`}>New task</Label>
          <Input
            id={`${id}-title`}
            value={title}
            maxLength={200}
            placeholder="Order the appraisal"
            onChange={(e) => setTitle(e.target.value)}
            className="min-h-[44px]"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-due`}>Due</Label>
          <Input
            id={`${id}-due`}
            type="date"
            value={due}
            aria-describedby={showZone ? `${id}-zone` : undefined}
            onChange={(e) => setPicked(e.target.value)}
            className="min-h-[44px]"
          />
        </div>
        <Button
          type="submit"
          variant="outline"
          className="min-h-[44px]"
          disabled={!title.trim() || !dueAt || addTask.isPending}
        >
          {addTask.isPending ? 'Adding…' : 'Add task'}
        </Button>
      </form>
      {timeZone && showZone && (
        <p id={`${id}-zone`} className="mt-2 text-xs text-muted-foreground">
          Due dates use your saved time zone, {timeZoneLabel(timeZone)}, not this device&apos;s.
        </p>
      )}
    </section>
  );
}

function TaskRow({
  task,
  timeZone,
  isSaving,
  onDone,
  onRemove,
}: {
  task: DealTask;
  timeZone: string | null;
  isSaving: boolean;
  onDone(): void;
  onRemove(): void;
}) {
  const title = task.title || 'Follow up';
  const due = agentTaskDueAt(task.task_due_date, timeZone);
  const shortDate = (at: Date) => formatDate(agentDay(at, timeZone), 'MMM d, yyyy');
  const isLate = !task.task_completed_at && !!due && due.getTime() < Date.now();
  return (
    <li className="flex items-center gap-2 py-2">
      <div className="min-w-0 flex-1 text-sm">
        <p className="mb-0 break-words text-foreground">{title}</p>
        {task.task_completed_at ? (
          <p className="text-muted-foreground">
            Done {shortDate(new Date(task.task_completed_at))}
          </p>
        ) : (
          due && (
            <p className={isLate ? 'text-red-700' : 'text-muted-foreground'}>
              {isLate ? 'Was due' : 'Due'} {shortDate(due)}
            </p>
          )
        )}
      </div>
      {!task.task_completed_at && (
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px] gap-1 px-3"
          disabled={isSaving}
          aria-label={`Mark "${title}" done`}
          onClick={onDone}
        >
          <Check className="h-4 w-4" aria-hidden="true" />
          Done
        </Button>
      )}
      {/* A finished review request stays: it is what stops a deal that is
          reopened and closed again from asking the same client twice. */}
      {task.deal_task === null && (
        <Button
          type="button"
          variant="ghost"
          className="h-11 w-11 shrink-0 p-0"
          disabled={isSaving}
          aria-label={`Remove "${title}"`}
          onClick={onRemove}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      )}
    </li>
  );
}
