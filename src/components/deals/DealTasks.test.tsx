/** US-718: adding, finishing and removing a task on a deal. */
import { it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';
import { toast } from 'sonner';

const db = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  readError: null as { code: string } | null,
  rpcError: null as { code: string } | null,
  rpc: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: async (name: string, args: Record<string, string>) => {
      db.rpc(name, args);
      if (db.rpcError) return { data: null, error: db.rpcError };
      if (name === 'add_deal_task') {
        db.rows.push(row('new', { title: args.p_title, task_due_date: args.p_due_at }));
      } else {
        db.rows = db.rows.map((r) =>
          r.id === args.p_task_id ? { ...r, task_completed_at: '2026-12-20T15:00:00Z' } : r
        );
      }
      return { data: true, error: null };
    },
    from: () => {
      const chain: Record<string, unknown> = {
        limit: async () =>
          db.readError ? { data: null, error: db.readError } : { data: [...db.rows], error: null },
        delete: () => ({
          eq: async (_: string, id: string) => {
            db.rows = db.rows.filter((r) => r.id !== id);
            return { error: null };
          },
        }),
      };
      for (const filter of ['select', 'eq', 'order']) chain[filter] = () => chain;
      return chain;
    },
  },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'agent' } }),
}));
vi.mock('@/hooks/useAgentTimeZone', () => ({
  useAgentTimeZone: () => ({ timeZone: null, isLoading: false }),
}));
vi.mock('@/lib/errorHandler', () => ({ errorHandler: { captureException: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { DealTasks } from './DealTasks';

const row = (id: string, over = {}) => ({
  id,
  deal_id: 'd1',
  deal_task: null,
  title: `Task ${id}`,
  task_due_date: '2099-01-02T12:00:00Z',
  task_completed_at: null,
  ...over,
});
const button = (name: string) => screen.findByRole('button', { name });

beforeEach(() => {
  Object.assign(db, { rows: [], readError: null, rpcError: null });
  vi.clearAllMocks();
});

it('adds a task due at the end of the day picked, finishes one and removes one', async () => {
  db.rows = [row('a')];
  renderWithProviders(<DealTasks dealId="d1" />);
  const user = userEvent;

  await user.type(await screen.findByLabelText('New task'), '  Order appraisal ');
  await user.clear(screen.getByLabelText('Due'));
  await user.type(screen.getByLabelText('Due'), '2099-03-04');
  await user.click(await button('Add task'));
  expect(await screen.findByText('Order appraisal')).toBeInTheDocument();
  expect(db.rpc).toHaveBeenCalledWith('add_deal_task', {
    p_deal_id: 'd1',
    p_title: 'Order appraisal',
    p_due_at: new Date(2099, 2, 4, 23, 59, 59, 999).toISOString(),
  });
  expect(screen.getByLabelText('New task')).toHaveValue('');

  await user.click(await button('Mark "Task a" done'));
  expect(await screen.findByText(/^Done Dec 20, 2026/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Mark "Task a" done' })).not.toBeInTheDocument();

  await user.click(await button('Remove "Order appraisal"'));
  await waitFor(() => expect(screen.queryByText('Order appraisal')).not.toBeInTheDocument());
});

it('does not offer to remove the review request a close wrote', async () => {
  db.rows = [row('r', { deal_task: 'review_request' })];
  renderWithProviders(<DealTasks dealId="d1" />);
  await button('Mark "Task r" done');
  expect(screen.queryByRole('button', { name: 'Remove "Task r"' })).not.toBeInTheDocument();
});

it('stays quiet on a database without deal tasks, and says so when one is added', async () => {
  db.readError = { code: '42703' };
  db.rpcError = { code: 'PGRST202' };
  renderWithProviders(<DealTasks dealId="d1" />);
  await userEvent.type(await screen.findByLabelText('New task'), 'Call the lender');
  await userEvent.click(await button('Add task'));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('not available yet'))
  );
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  // What they typed is still there.
  expect(screen.getByLabelText('New task')).toHaveValue('Call the lender');
});
