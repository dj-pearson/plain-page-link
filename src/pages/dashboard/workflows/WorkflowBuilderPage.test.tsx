/**
 * US-705: a workflow is edited as a list, never saved broken while it is
 * running, and shows each person in it with the reason it stopped.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor, within } from '@/test/test-utils';
import type { WorkflowRun } from '@/hooks/useWorkflow';
import type { Workflow } from '@/types/workflow';

const { hook, params, navigate, toastMock } = vi.hoisted(() => ({
  hook: { value: {} as Record<string, unknown> },
  params: { workflowId: 'wf-1' },
  navigate: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/hooks/useWorkflow', () => ({ RUNS_SHOWN: 50, useWorkflow: () => hook.value }));
vi.mock('@/components/PlanLimitNotice', () => ({ PlanLimitNotice: () => null }));
vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('react-router-dom', async (original) => ({
  ...(await original<typeof import('react-router-dom')>()),
  useParams: () => params,
  useNavigate: () => navigate,
}));

// The review has tests of its own; here it only has to be asked.
vi.mock('@/components/workflows/SwitchOnReview', () => ({
  default: ({ onConfirm }: { onConfirm: () => void }) => (
    <button onClick={onConfirm}>Confirm the review</button>
  ),
}));

import WorkflowBuilderPage from './WorkflowBuilderPage';

const workflow = (over: Partial<Workflow> = {}): Workflow => ({
  id: 'wf-1',
  name: 'New buyers',
  description: '',
  nodes: [
    { id: 't', type: 'trigger', subtype: 'lead_created', label: '', config: { leadTypes: [] } },
    {
      id: 'a',
      type: 'action',
      subtype: 'send_email',
      label: '',
      config: { subject: 'Hello', body: 'Hi {{first_name}}' },
    },
    { id: 'w', type: 'delay', subtype: 'wait', label: '', config: { duration: 2, unit: 'days' } },
    {
      id: 'k',
      type: 'action',
      subtype: 'create_task',
      label: '',
      config: { title: 'Call', dueInDays: 0, priority: 'medium' },
    },
  ],
  edges: [
    { source: 't', target: 'a' },
    { source: 'a', target: 'w' },
    { source: 'w', target: 'k' },
  ],
  isActive: false,
  version: 1,
  updatedAt: '',
  ...over,
});

const run = (over: Partial<WorkflowRun>): WorkflowRun => ({
  id: 'r1',
  status: 'running',
  stop_reason: null,
  error_message: null,
  next_step_at: '2026-12-24T15:00:00Z',
  created_at: '2026-12-22T15:00:00Z',
  completed_at: null,
  leads: { name: 'Jane Doe' },
  contacts: null,
  workflow_execution_steps: [],
  ...over,
});

const save = vi.fn();
const setActive = vi.fn();
const stopRun = vi.fn();

function open(saved: Workflow | null, runs: WorkflowRun[] = []) {
  params.workflowId = saved ? saved.id : 'new';
  hook.value = {
    workflow: saved ?? undefined,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    runs: { data: runs, isLoading: false, isError: false, refetch: vi.fn() },
    save: { mutateAsync: save, isPending: false },
    setActive: { mutateAsync: setActive, isPending: false },
    stopRun: { mutate: stopRun, isPending: false },
  };
  return renderWithProviders(<WorkflowBuilderPage />);
}

const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));

describe('WorkflowBuilderPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    save.mockResolvedValue('wf-1');
    setActive.mockResolvedValue(undefined);
  });

  it('saves a new workflow and opens it, without switching it on', async () => {
    open(null);
    expect(screen.queryByRole('button', { name: 'Switch on' })).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^Name/), 'Follow up');
    await click('Send an email');
    await userEvent.type(screen.getByLabelText('Subject'), 'Hello');
    save.mockResolvedValue('wf-2');
    await click('Save');

    expect(save.mock.calls[0][0]).toMatchObject({
      name: 'Follow up',
      steps: [{ subtype: 'send_email', config: { subject: 'Hello' } }],
    });
    expect(navigate).toHaveBeenCalledWith('/dashboard/workflows/wf-2', { replace: true });
    expect(setActive).not.toHaveBeenCalled();
  });

  it('lets a half-finished workflow be saved while it is off, but not switched on', async () => {
    open(workflow());
    await userEvent.clear(screen.getByLabelText('Subject'));
    await click('Save');
    expect(save).toHaveBeenCalledTimes(1);

    await click('Switch on');
    expect(setActive).not.toHaveBeenCalled();
    expect(within(screen.getByRole('alert')).getByText('Step 1: Write the subject.')).toBeVisible();
  });

  it('does not save a broken step into a workflow that is running', async () => {
    open(workflow({ isActive: true }));
    await userEvent.clear(screen.getByLabelText('Subject'));
    await click('Save');
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Not saved yet');
  });

  it('saves, then shows the review, before switching on, and stops if saving fails', async () => {
    open(workflow());
    await userEvent.type(screen.getByLabelText('Subject'), ' there');
    save.mockRejectedValueOnce(new Error('offline'));
    await click('Switch on');
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(setActive).not.toHaveBeenCalled();

    await click('Switch on');
    const confirm = await screen.findByRole('button', { name: 'Confirm the review' });
    expect(save).toHaveBeenCalledTimes(2);
    expect(setActive).not.toHaveBeenCalled();
    await userEvent.click(confirm);
    await waitFor(() => expect(setActive).toHaveBeenCalledWith(true));
  });

  it('puts a detail in where the cursor is', async () => {
    open(workflow());
    const box = screen.getByLabelText<HTMLTextAreaElement>('Message');
    box.setSelectionRange(3, box.value.length);
    await click('Listing address');
    expect(box).toHaveValue('Hi {{listing_address}}');
  });

  it('moves and removes steps with buttons', async () => {
    open(workflow());
    await click('Move step 3 up');
    expect(screen.getByText('Task: Call is now step 2 of 3')).toBeInTheDocument();
    await click('Remove step 1');
    await click('Save');
    expect(save.mock.calls[0][0].steps.map((s: { id: string }) => s.id)).toEqual(['k', 'w']);
  });

  it('shows who is in it, what failed and why it stopped', async () => {
    open(workflow({ isActive: true }), [
      run({}),
      run({
        id: 'r2',
        status: 'cancelled',
        stop_reason: 'no_consent',
        error_message: 'This client has not agreed to marketing email from you.',
        leads: { name: 'Sam Lee' },
        workflow_execution_steps: [
          {
            id: 's',
            node_id: 'a',
            node_type: 'action',
            node_name: 'Email: Hello',
            status: 'failed',
            error_message: 'This client has not agreed to marketing email from you.',
            created_at: '',
          },
        ],
      }),
      run({ id: 'r3', status: 'failed', stop_reason: 'step_failed', error_message: 'No answer.' }),
    ]);
    const [first, second, third] = within(screen.getByRole('region', { name: 'Who is in it' }))
      .getAllByRole('listitem')
      .filter((li) => li.className.includes('py-4'));
    expect(first).toHaveTextContent(/Jane Doe.*In progress.*Next step after/);
    expect(second).toHaveTextContent(/Stopped/);
    expect(second).toHaveTextContent('This client has not agreed to marketing email from you.');
    expect(second).toHaveTextContent('Not done: Email: Hello');
    expect(second).not.toHaveTextContent('Done:');
    expect(third).toHaveTextContent(/Needs attention.*A step failed four times\. No answer\./);

    await click('Stop for Jane Doe');
    expect(stopRun.mock.calls[0][0]).toBe('r1');
    expect(within(second).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says a deleted workflow is not here', () => {
    open(workflow());
    hook.value = { ...hook.value, workflow: null };
    renderWithProviders(<WorkflowBuilderPage />);
    expect(screen.getByText(/may have been deleted/)).toBeInTheDocument();
  });
});
