/**
 * US-240: at 6pm in Los Angeles a follow-up due tomorrow showed as overdue,
 * because the stored UTC-midnight due date is 5pm today there.
 */
process.env.TZ = 'America/Los_Angeles';

import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderWithProviders, screen, userEvent } from '@/test/test-utils';

const { tasksMock, failState, completeState } = vi.hoisted(() => ({
  tasksMock: { current: [] as unknown[] },
  failState: { isError: false, refetch: vi.fn() },
  completeState: {
    completeTask: vi.fn(),
    completeDealTask: vi.fn(),
    completingTaskId: undefined as string | undefined,
  },
}));

vi.mock('@/hooks/useDueLeadTasks', () => ({
  useDueLeadTasks: () => ({
    data: tasksMock.current,
    isLoading: false,
    isError: failState.isError,
    refetch: failState.refetch,
  }),
}));
vi.mock('@/hooks/useLeadActivities', () => ({
  useLeadActivities: () => ({
    completeTask: completeState.completeTask,
    completeDealTask: completeState.completeDealTask,
    completingTaskId: completeState.completingTaskId,
  }),
}));

vi.mock('@/hooks/useAgentTimeZone', () => ({ useAgentTimeZone: () => ({ timeZone: null }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ profile: { username: 'janedoe' } }) }));

import { DueFollowUps } from './DueFollowUps';

// 6pm on 28 October 2026 in Los Angeles; already the 29th in UTC.
const SIX_PM_LA = new Date('2026-10-29T01:00:00.000Z');

const task = (id: string, task_due_date: string) => ({
  id,
  lead_id: `lead-${id}`,
  title: `Task ${id}`,
  content: null,
  task_due_date,
  task_priority: null,
  leads: { name: `Lead ${id}` },
});

afterEach(() => {
  vi.useRealTimers();
  failState.isError = false;
  failState.refetch.mockReset();
  completeState.completeTask.mockReset();
  completeState.completingTaskId = undefined;
});

describe('DueFollowUps in Los Angeles (US-240)', () => {
  it('does not call a task due tomorrow overdue this evening', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(SIX_PM_LA);
    tasksMock.current = [
      // Written before US-240: the 29th as UTC midnight.
      task('legacy', '2026-10-29T00:00:00+00:00'),
      // Written after: the end of the 29th in LA.
      task('new', '2026-10-30T06:59:59.999+00:00'),
    ];
    renderWithProviders(<DueFollowUps />);

    expect(screen.getByText('Task legacy')).toBeInTheDocument();
    expect(screen.queryByText(/overdue/)).not.toBeInTheDocument();
  });

  it('does call yesterday’s task overdue', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(SIX_PM_LA);
    tasksMock.current = [task('late', '2026-10-28T06:59:59.999+00:00')];
    renderWithProviders(<DueFollowUps />);

    expect(screen.getByText('1 overdue')).toBeInTheDocument();
  });
});

describe('DueFollowUps when the query fails (US-590)', () => {
  it('says the follow-ups did not load instead of rendering nothing', async () => {
    tasksMock.current = [];
    failState.isError = true;
    renderWithProviders(<DueFollowUps />);

    expect(screen.getByRole('alert')).toHaveTextContent(/your follow-ups did not load/i);
    await userEvent.click(screen.getByRole('button', { name: /retry loading follow-ups/i }));
    expect(failState.refetch).toHaveBeenCalledTimes(1);
  });

  it('still renders nothing when nothing is due', () => {
    tasksMock.current = [];
    const { container } = renderWithProviders(<DueFollowUps />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('DueFollowUps Done button on a phone (US-618)', () => {
  it('is 44px tall below sm and names the task it completes', async () => {
    tasksMock.current = [task('a', '2099-01-01T00:00:00+00:00')];
    renderWithProviders(<DueFollowUps />);

    const done = screen.getByRole('button', { name: 'Mark "Task a" done' });
    expect(done.className).toMatch(/(^|\s)h-11(\s|$)/);
    expect(done.className).not.toMatch(/(^|\s)h-8(\s|$)/);

    await userEvent.click(done);
    expect(completeState.completeTask).toHaveBeenCalledWith('a');
  });

  it('disables only the row being completed, so a double tap sends one update', () => {
    tasksMock.current = [
      task('a', '2099-01-01T00:00:00+00:00'),
      task('b', '2099-01-01T00:00:00+00:00'),
    ];
    completeState.completingTaskId = 'a';
    renderWithProviders(<DueFollowUps />);

    const a = screen.getByRole('button', { name: 'Mark "Task a" done' });
    expect(a).toBeDisabled();
    expect(a).toHaveTextContent('Saving');
    expect(screen.getByRole('button', { name: 'Mark "Task b" done' })).toBeEnabled();
  });
});

describe('DueFollowUps with a review task on a deal (US-707)', () => {
  const review = (deals: unknown) => ({
    ...task('r', '2099-01-01T00:00:00+00:00'),
    lead_id: null,
    leads: null,
    deal_id: 'd1',
    deal_task: 'review_request',
    deals,
  });

  it("names and links the client, and shows the agent's review link", async () => {
    tasksMock.current = [
      review({ contact_id: 'c1', contacts: { first_name: 'Dana', last_name: 'Lee' } }),
    ];
    renderWithProviders(<DueFollowUps />);
    expect(screen.getByRole('link', { name: 'Task r' })).toHaveAttribute(
      'href',
      '/dashboard/clients?client=c1'
    );
    expect(screen.getByText(/Dana Lee/)).toBeInTheDocument();
    expect(screen.getByText(`${window.location.origin}/janedoe/review`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy review link' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Mark "Task r" done' }));
    expect(completeState.completeDealTask).toHaveBeenCalledWith('r');
    expect(completeState.completeTask).not.toHaveBeenCalled();
  });

  it('opens the deal itself while the deal is open (US-718)', () => {
    const own = {
      ...review({
        side: 'sell',
        status: 'open',
        contact_id: 'c1',
        contacts: { first_name: 'Dana', last_name: 'Lee' },
      }),
      deal_task: null,
    };
    tasksMock.current = [own];
    renderWithProviders(<DueFollowUps />);
    expect(screen.getByRole('link', { name: 'Task r' })).toHaveAttribute(
      'href',
      '/dashboard/pipeline?side=sell&deal=d1'
    );
    expect(screen.queryByRole('button', { name: 'Copy review link' })).not.toBeInTheDocument();
  });

  it('still works once the client is deleted, and leaves lead tasks alone', () => {
    tasksMock.current = [
      review({ contact_id: null, contacts: null }),
      task('a', '2099-01-01T00:00:00+00:00'),
    ];
    renderWithProviders(<DueFollowUps />);
    expect(screen.getByRole('link', { name: 'Task r' })).toHaveAttribute(
      'href',
      '/dashboard/pipeline'
    );
    expect(screen.getByRole('link', { name: 'Task a' })).toHaveAttribute(
      'href',
      '/dashboard/leads?lead=lead-a'
    );
    expect(screen.getAllByRole('button', { name: 'Copy review link' })).toHaveLength(1);
  });
});
