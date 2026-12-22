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
import { calendarDateInDays, dueDateToIso, taskDueAt } from '@/lib/localDate';

const shortDate = (date: Date) => formatDate(date, 'MMM d, yyyy');

export function DealTasks({ dealId }: { dealId: string }) {
  const { data: tasks = [], isError, refetch, addTask, removeTask } = useDealTasks(dealId);
  const { completeDealTask, completingTaskId } = useLeadActivities(undefined);
  const [title, setTitle] = useState('');
  const [due, setDue] = useState(() => calendarDateInDays(1));
  const id = useId();

  const dueAt = dueDateToIso(due);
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
            onChange={(e) => setDue(e.target.value)}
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
    </section>
  );
}

function TaskRow({
  task,
  isSaving,
  onDone,
  onRemove,
}: {
  task: DealTask;
  isSaving: boolean;
  onDone(): void;
  onRemove(): void;
}) {
  const title = task.title || 'Follow up';
  const due = taskDueAt(task.task_due_date);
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
