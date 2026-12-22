/** US-706: before a workflow is switched on, the agent reads what it will do. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';
import { blankDraft, newStep, newTrigger, type WorkflowDraft } from '@/lib/workflowDraft';
import { limitStatus } from '@/lib/planLimits';

const { state } = vi.hoisted(() => ({
  state: {
    address: {} as Record<string, unknown>,
    profile: {} as Record<string, unknown>,
    plan: { limits: { workflows: 3, emails_per_month: 500 }, usage: {} } as {
      limits: Record<string, number>;
      usage: Record<string, number>;
    },
  },
}));
vi.mock('@/hooks/useClientEmail', () => ({ usePostalAddress: () => state.address }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => state.profile }));
vi.mock('@/hooks/usePlanUsage', () => ({
  usePlanUsage: () => {
    const status = (k: string) => limitStatus(state.plan.usage[k] ?? 0, state.plan.limits[k]);
    return {
      plan: state.plan,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
      status,
      canAdd: (k: string) => status(k).canAdd,
    };
  },
}));

import SwitchOnReview from './SwitchOnReview';

const onConfirm = vi.fn();
const email = {
  ...newStep('send_email'),
  config: { subject: 'Hello', body: 'Hi {{first_name}},\n\n{{agent_name}}' },
};
const task = { ...newStep('create_task'), config: { title: 'Call {{first_name}}', dueInDays: 0 } };
const draft = (over: Partial<WorkflowDraft> = {}): WorkflowDraft => ({
  ...blankDraft(),
  steps: [task, newStep('wait'), email],
  ...over,
});
const open = (d = draft()) =>
  renderWithProviders(
    <SwitchOnReview draft={d} isBusy={false} onConfirm={onConfirm} onClose={vi.fn()} />
  );
const button = () => screen.getByRole('button', { name: /Switch on|Checking/ });

describe('SwitchOnReview', () => {
  beforeEach(() => {
    onConfirm.mockClear();
    state.address = {
      address: { street: '1 A St' },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };
    state.profile = {
      profile: { full_name: 'Alex Agent', username: 'alex', timezone: 'America/Chicago' },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };
    state.plan = { limits: { workflows: 3, emails_per_month: 500 }, usage: {} };
  });

  it('shows each message as a client gets it, and when', async () => {
    open();
    expect(screen.getByText('Task: Call Sam')).toBeInTheDocument();
    expect(screen.getByText('Within about an hour')).toBeInTheDocument();
    expect(screen.getByText('After 2 days')).toBeInTheDocument();
    expect(screen.getByText(/Hi Sam,\s+Alex Agent/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('{{');
    expect(screen.queryByRole('heading', { name: /Set this up|Worth/ })).not.toBeInTheDocument();
    await userEvent.click(button());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('gives focus back to the button that opened it', async () => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const { unmount } = open();
    expect(opener).not.toHaveFocus();
    unmount();
    await waitFor(() => expect(opener).toHaveFocus());
    opener.remove();
  });

  it('names a missing postal address and does not switch on', () => {
    state.address = { ...state.address, address: null };
    open();
    expect(screen.getByText(/Add your postal address/)).toBeInTheDocument();
    expect(button()).toBeDisabled();
  });

  it('does not ask for an address when nothing is emailed', () => {
    state.address = { ...state.address, address: null };
    open(draft({ steps: [task] }));
    expect(button()).toBeEnabled();
  });

  it('says when the plan does not allow it', () => {
    state.plan.limits = { workflows: 0, emails_per_month: 0 };
    open();
    expect(screen.getByText('Your plan does not include workflows.')).toBeInTheDocument();
    expect(screen.getByText('Your plan does not include email to clients.')).toBeInTheDocument();
    expect(button()).toBeDisabled();
  });

  it('warns about a name, a time zone and a spent allowance without blocking', () => {
    state.profile = { ...state.profile, profile: { full_name: ' ', username: 'alex' } };
    state.plan.usage = { emails_per_month: 500 };
    open();
    expect(screen.getByText(/signed “alex”/)).toBeInTheDocument();
    expect(screen.getByText(/time zone is not set/)).toBeInTheDocument();
    expect(screen.getByText(/used all your client emails/)).toBeInTheDocument();
    expect(button()).toBeEnabled();
  });

  it('does not switch on while the setup is unknown', () => {
    state.address = { ...state.address, address: undefined, isError: true };
    open();
    expect(screen.getByRole('alert')).toHaveTextContent('Your setup could not be checked.');
    expect(screen.queryByText(/Add your postal address/)).not.toBeInTheDocument();
    expect(button()).toBeDisabled();
  });

  it('says a task needs a lead when a deal starts it', () => {
    open(draft({ trigger: newTrigger('deal_stage_changed') }));
    expect(screen.getByText(/Tasks and lead changes need a lead/)).toBeInTheDocument();
  });
});
