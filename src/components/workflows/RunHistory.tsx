/**
 * Who is in a workflow, what it has done for them and why it stopped (US-705).
 */
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { RUNS_SHOWN, type WorkflowRun } from '@/hooks/useWorkflow';
import { formatDate } from '@/lib/dateFormat';
import { STOP_REASONS } from '../../../supabase/functions/_shared/workflow-definition';

const isOpen = (run: WorkflowRun) => run.status === 'pending' || run.status === 'running';

function runName(run: WorkflowRun): string {
  if (run.contacts) {
    return [run.contacts.first_name, run.contacts.last_name].filter(Boolean).join(' ');
  }
  return run.leads?.name ?? 'Client removed';
}

/** Why it ended. A refused email's own words are stored on the run. */
export function stopWords(run: Pick<WorkflowRun, 'stop_reason' | 'error_message'>): string {
  const known = STOP_REASONS[run.stop_reason ?? ''];
  if (known && run.error_message && known !== run.error_message) {
    return `${known} ${run.error_message}`;
  }
  return known ?? run.error_message ?? 'It stopped.';
}

const STEP_WORDS: Record<string, string> = {
  completed: 'Done',
  skipped: 'Skipped',
  waiting: 'Trying again',
  failed: 'Not done',
};

function RunState({ run }: { run: WorkflowRun }) {
  if (isOpen(run)) return <Badge variant="secondary">In progress</Badge>;
  if (run.status === 'completed') return <Badge variant="outline">Finished</Badge>;
  if (run.status === 'failed') return <Badge variant="destructive">Needs attention</Badge>;
  return <Badge variant="outline">Stopped</Badge>;
}

interface RunHistoryProps {
  runs: WorkflowRun[] | undefined;
  isLoading: boolean;
  isError: boolean;
  onRetry(): void;
  onStop(run: WorkflowRun): void;
  stoppingId?: string;
}

export function RunHistory({
  runs,
  isLoading,
  isError,
  onRetry,
  onStop,
  stoppingId,
}: RunHistoryProps) {
  if (isError)
    return <SectionLoadError message="Who is in this workflow did not load." onRetry={onRetry} />;
  if (isLoading || !runs) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (runs.length === 0) {
    return (
      <p className="max-w-prose text-muted-foreground">
        Nobody yet. People join from the moment the workflow is switched on; leads and deals you
        already have do not.
      </p>
    );
  }
  return (
    <>
      <ul className="divide-y border-y">
        {runs.map((run) => {
          const steps = run.workflow_execution_steps.filter(
            (s) => s.node_type !== 'trigger' && s.node_type !== 'delay'
          );
          return (
            <li key={run.id} className="py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    <span className="break-words">{runName(run)}</span>
                    <RunState run={run} />
                  </p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Joined {formatDate(new Date(run.created_at!), 'MMM d, yyyy')}
                    {isOpen(run) &&
                      run.next_step_at &&
                      `. Next step after ${formatDate(new Date(run.next_step_at), 'EEE, MMM d, h:mm a')}`}
                  </p>
                  {(run.status === 'cancelled' || run.status === 'failed') && (
                    <p className="mt-1 max-w-prose text-sm">{stopWords(run)}</p>
                  )}
                </div>
                {isOpen(run) && (
                  <Button
                    variant="outline"
                    className="min-h-[44px] shrink-0"
                    disabled={stoppingId === run.id}
                    aria-label={`Stop for ${runName(run)}`}
                    onClick={() => onStop(run)}
                  >
                    Stop
                  </Button>
                )}
              </div>
              {steps.length > 0 && (
                <ul className="mt-2 space-y-1 text-sm">
                  {steps.map((s) => (
                    <li key={s.id} className="break-words">
                      {STEP_WORDS[s.status] ?? s.status}: {s.node_name}
                      {/* The last step's failure is already the reason above. */}
                      {(s.status === 'skipped' || s.status === 'waiting') && s.error_message && (
                        <span className="text-muted-foreground"> ({s.error_message})</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {runs.length === RUNS_SHOWN && (
        <p className="mt-3 text-sm text-muted-foreground">Showing the latest {RUNS_SHOWN}.</p>
      )}
    </>
  );
}
