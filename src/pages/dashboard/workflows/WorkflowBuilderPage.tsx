/**
 * One follow-up workflow: what starts it, its steps in order, and who is in it
 * (US-705).
 *
 * This replaced a drag-and-drop canvas whose palette was always empty and which
 * needed a mouse and a wide screen. A workflow runs as a straight line, so it is
 * edited as a list.
 */
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowDown, ArrowLeft, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { LazyLoadErrorBoundary } from '@/components/LazyLoadErrorBoundary';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { PlanLimitNotice } from '@/components/PlanLimitNotice';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { StepFields, TriggerFields } from '@/components/workflows/StepFields';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { useWorkflow } from '@/hooks/useWorkflow';
import { toastSaveError } from '@/lib/planLimitToast';
import {
  STEP_KINDS,
  blankDraft,
  describeStep,
  newStep,
  toDraft,
  toGraph,
  type WorkflowDraft,
} from '@/lib/workflowDraft';
import type { Workflow, WorkflowNode } from '@/types/workflow';
import {
  MAX_STEPS,
  validateWorkflow,
  type StepKind,
} from '../../../../supabase/functions/_shared/workflow-definition';

// Below the editor, and not needed to edit.
const RunHistory = lazy(() =>
  import('@/components/workflows/RunHistory').then((m) => ({ default: m.RunHistory }))
);
const SwitchOnReview = lazy(() => import('@/components/workflows/SwitchOnReview'));

function BackLink() {
  return (
    <Link
      to="/dashboard/workflows"
      className="inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-foreground hover:underline"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      Workflows
    </Link>
  );
}

function Problems({ id, messages }: { id?: string; messages: string[] }) {
  if (messages.length === 0) return null;
  return (
    <ul id={id} className="space-y-1 text-sm font-medium text-destructive">
      {messages.map((m) => (
        <li key={m}>{m}</li>
      ))}
    </ul>
  );
}

export function WorkflowBuilderPage() {
  const { workflowId } = useParams();
  const id = workflowId === 'new' ? undefined : workflowId;
  const state = useWorkflow(id);

  if (id && state.isLoading) {
    return (
      <div className="flex justify-center py-16">
        <LoadingSpinner size="lg" />
      </div>
    );
  }
  if (id && !state.workflow) {
    return (
      <div className="space-y-4">
        <BackLink />
        {state.error ? (
          <SectionLoadError
            message="This workflow did not load."
            onRetry={() => void state.refetch()}
          />
        ) : (
          <p className="text-foreground">This workflow is not here. It may have been deleted.</p>
        )}
      </div>
    );
  }
  return <Editor key={id ?? 'new'} saved={state.workflow ?? null} state={state} />;
}

function Editor({
  saved,
  state,
}: {
  saved: Workflow | null;
  state: ReturnType<typeof useWorkflow>;
}) {
  const navigate = useNavigate();
  const { save, setActive, runs, stopRun } = state;
  const [draft, setDraft] = useState<WorkflowDraft>(() => (saved ? toDraft(saved) : blankDraft()));
  // What the draft is compared with to know whether there is anything to save.
  const [base, setBase] = useState(draft);
  const [showProblems, setShowProblems] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const problemsRef = useRef<HTMLDivElement>(null);

  const isActive = saved?.isActive ?? false;
  const isDirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(base), [draft, base]);
  const isBusy = save.isPending || setActive.isPending;
  useUnsavedChangesWarning(isDirty && !isBusy);

  const problems = useMemo(() => {
    const { nodes, edges } = toGraph(draft);
    return validateWorkflow(nodes, edges);
  }, [draft]);
  const nameMissing = !draft.name.trim();
  const problemsFor = (nodeId: string | null) =>
    showProblems ? problems.filter((p) => p.nodeId === nodeId).map((p) => p.message) : [];

  useEffect(() => {
    if (showProblems) problemsRef.current?.focus();
  }, [showProblems]);

  const complain = () => {
    setShowProblems(true);
    problemsRef.current?.focus();
  };

  /** Saves and returns the id, or null when it could not. */
  const store = async (): Promise<string | null> => {
    const sent = draft;
    try {
      const id = await save.mutateAsync(sent);
      setBase(sent);
      return id;
    } catch (error) {
      toastSaveError(error, 'Your changes were not saved. Check your connection and try again.');
      return null;
    }
  };

  const onSave = async () => {
    // A workflow that is on is running for real people, so it is never saved broken.
    if (nameMissing || (isActive && problems.length > 0)) return complain();
    const id = await store();
    if (!id) return;
    toast.success(isActive ? 'Saved. New steps apply from now on.' : 'Saved');
    if (!saved) navigate(`/dashboard/workflows/${id}`, { replace: true });
  };

  const onSwitch = async () => {
    try {
      if (isActive) {
        await setActive.mutateAsync(false);
        toast.success('Switched off. Everybody in it has been stopped.');
        return;
      }
      if (nameMissing || problems.length > 0) return complain();
      // What is reviewed is what is stored, so it is saved first.
      if (isDirty && !(await store())) return;
      setShowProblems(false);
      setReviewing(true);
    } catch (error) {
      toastSaveError(error, 'That did not work. Check your connection and try again.');
    }
  };

  const onConfirm = async () => {
    try {
      await setActive.mutateAsync(true);
      setReviewing(false);
      toast.success('Switched on');
    } catch (error) {
      toastSaveError(error, 'It was not switched on. Check your connection and try again.');
    }
  };

  const setSteps = (steps: WorkflowNode[]) => setDraft((d) => ({ ...d, steps }));
  const move = (index: number, by: number) => {
    const steps = [...draft.steps];
    const [step] = steps.splice(index, 1);
    steps.splice(index + by, 0, step);
    setSteps(steps);
    setAnnouncement(`${describeStep(step)} is now step ${index + by + 1} of ${steps.length}`);
  };
  const add = (kind: StepKind) => {
    const step = newStep(kind);
    setSteps([...draft.steps, step]);
    requestAnimationFrame(() => document.getElementById(`step-${step.id}`)?.focus());
  };
  const remove = (step: WorkflowNode) => {
    setSteps(draft.steps.filter((s) => s.id !== step.id));
    setAnnouncement(`${describeStep(step)} removed`);
    heading.current?.focus();
  };

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <div>
        <BackLink />
        <h1 className="mt-1 break-words text-2xl font-bold text-foreground">
          {saved ? saved.name : 'New workflow'}
        </h1>
        <p className="mt-2 max-w-prose text-muted-foreground">
          {isActive
            ? 'This workflow is on. Steps run about once an hour, and emails wait for the daytime. An edit applies to everybody who has not reached that step.'
            : 'This workflow is off, and nothing is sent. People join only after you switch it on.'}
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button
            className="min-h-[44px]"
            onClick={() => void onSave()}
            disabled={isBusy || (!isDirty && !!saved)}
          >
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
          {saved && (
            <Button
              variant="outline"
              className="min-h-[44px]"
              onClick={() => void onSwitch()}
              disabled={isBusy}
            >
              {isActive ? 'Switch off' : 'Switch on'}
            </Button>
          )}
        </div>
      </div>

      {saved && !isActive && <PlanLimitNotice limitKey="workflows" />}

      <div ref={problemsRef} tabIndex={-1} className="outline-none">
        {showProblems && (nameMissing || problems.length > 0) && (
          <div role="alert" className="space-y-2">
            <p className="font-medium text-foreground">
              {isActive ? 'Not saved yet. Fix these first:' : 'Fix these first:'}
            </p>
            <Problems
              messages={[
                ...(nameMissing ? ['Give the workflow a name.'] : []),
                ...problems
                  .filter((p) => p.nodeId === null || p.nodeId === draft.trigger.id)
                  .map((p) => p.message),
                ...draft.steps.flatMap((s, i) =>
                  problems
                    .filter((p) => p.nodeId === s.id)
                    .map((p) => `Step ${i + 1}: ${p.message}`)
                ),
              ]}
            />
          </div>
        )}
      </div>
      <p className="sr-only" role="status">
        {announcement}
      </p>

      <div className="space-y-2">
        <Label htmlFor="workflow-name">Name (only you see it)</Label>
        <Input
          id="workflow-name"
          className="h-11"
          maxLength={120}
          value={draft.name}
          onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
        />
      </div>

      <section aria-labelledby="starts-heading" className="space-y-4">
        <h2 id="starts-heading" className="text-lg font-semibold">
          What starts it
        </h2>
        <TriggerFields
          node={draft.trigger}
          onChange={(trigger) => setDraft((d) => ({ ...d, trigger }))}
        />
      </section>

      <section aria-labelledby="steps-heading">
        <h2
          id="steps-heading"
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold outline-none"
        >
          Steps
        </h2>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">
          They run from top to bottom. It stops for anyone who unsubscribes, and when the lead is
          closed or lost.
        </p>
        <ol className="mt-4 divide-y border-y">
          {draft.steps.map((step, i) => {
            const title = STEP_KINDS.find((k) => k.kind === step.subtype)?.label ?? 'Unknown step';
            const wrong = problemsFor(step.id);
            return (
              <li key={step.id} className="space-y-4 py-5">
                <div className="flex items-center justify-between gap-2">
                  <h3
                    id={`step-${step.id}`}
                    tabIndex={-1}
                    className="text-base font-medium outline-none focus-visible:underline"
                  >
                    {i + 1}. {title}
                  </h3>
                  <div className="flex shrink-0">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-11 w-11"
                      disabled={i === 0}
                      aria-label={`Move step ${i + 1} up`}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-11 w-11"
                      disabled={i === draft.steps.length - 1}
                      aria-label={`Move step ${i + 1} down`}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-11 w-11"
                      aria-label={`Remove step ${i + 1}`}
                      onClick={() => remove(step)}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                <StepFields
                  node={step}
                  onChange={(next) =>
                    setSteps(draft.steps.map((s) => (s.id === next.id ? next : s)))
                  }
                />
                <Problems messages={wrong} />
              </li>
            );
          })}
        </ol>
        {draft.steps.length < MAX_STEPS && (
          <div className="mt-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {STEP_KINDS.map(({ kind, label }) => (
              <Button
                key={kind}
                variant="outline"
                className="min-h-[44px]"
                onClick={() => add(kind)}
              >
                <Plus className="mr-2 h-4 w-4 shrink-0" aria-hidden="true" />
                {label}
              </Button>
            ))}
          </div>
        )}
      </section>

      {reviewing && (
        <Suspense fallback={null}>
          <SwitchOnReview
            draft={draft}
            isBusy={setActive.isPending}
            onConfirm={() => void onConfirm()}
            onClose={() => setReviewing(false)}
          />
        </Suspense>
      )}

      {saved && (
        <section aria-labelledby="people-heading">
          <h2 id="people-heading" className="mb-3 text-lg font-semibold">
            Who is in it
          </h2>
          {/* Its own boundary: failing to load must not take the editor, and unsaved work, with it. */}
          <LazyLoadErrorBoundary
            fallback={
              <SectionLoadError
                message="This list did not load. Save your changes, then reload the page."
                onRetry={() => window.location.reload()}
              />
            }
          >
            <Suspense
              fallback={
                <p role="status" className="text-sm text-muted-foreground">
                  Loading…
                </p>
              }
            >
              <RunHistory
                runs={runs.data}
                isLoading={runs.isLoading}
                isError={runs.isError}
                onRetry={() => void runs.refetch()}
                stoppingId={stopRun.isPending ? stopRun.variables : undefined}
                onStop={(run) =>
                  stopRun.mutate(run.id, {
                    onSuccess: () => toast.success('Stopped. Nothing more is sent to them.'),
                    onError: () => toast.error('It was not stopped. Try again.'),
                  })
                }
              />
            </Suspense>
          </LazyLoadErrorBoundary>
        </section>
      )}
    </div>
  );
}

export default WorkflowBuilderPage;
