/**
 * US-740: an agent based in Los Angeles, on a laptop still set to Tokyo. A deal
 * task due today is due the same day on the deal, on its card, in Overview's
 * "Due today" and in the morning email.
 */
process.env.TZ = 'Asia/Tokyo';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, renderHook } from '@testing-library/react';
import { renderWithProviders, screen, waitFor } from '@/test/test-utils';

const h = vi.hoisted(() => ({
  zone: { timeZone: 'America/Los_Angeles' as string | null, isLoading: false },
  rpc: vi.fn(),
  tasks: [] as Record<string, unknown>[],
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabaseConfig: { functionsUrl: '' },
  supabase: {
    rpc: h.rpc,
    from: (table: string) => {
      const rows = () => (table === 'lead_activities' ? h.tasks : [DEAL]);
      const chain: Record<string, unknown> = {
        limit: async () => ({ data: rows(), error: null }),
      };
      for (const f of ['select', 'eq', 'order', 'not', 'is']) chain[f] = () => chain;
      return chain;
    },
  },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'agent' } }),
}));
vi.mock('@/hooks/useAgentTimeZone', () => ({ useAgentTimeZone: () => h.zone }));
vi.mock('@/lib/errorHandler', () => ({ errorHandler: { captureException: vi.fn() } }));

import { useCloseDeal } from '@/hooks/useCloseDeal';
import { endOfAgentToday } from '@/lib/agentDate';
import Pipeline from '@/pages/dashboard/Pipeline';
import { createTestQueryClient } from '@/test/test-utils';
import { QueryClientProvider } from '@tanstack/react-query';
import { DealTasks } from './DealTasks';

const LA = 'America/Los_Angeles';
const DEAL = {
  id: 'd1',
  contacts: { first_name: 'Dana', last_name: 'Lee' },
  side: 'buy',
  stage: 'consultation',
  status: 'open',
  stage_changed_at: '2026-10-20T00:00:00Z',
};
const END_OF_TODAY = '2026-10-27T06:59:59.999Z';
const task = (due: string) => ({
  id: 't1',
  deal_id: 'd1',
  deal_task: null,
  title: 'Order the appraisal',
  task_due_date: due,
  task_completed_at: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  // 10:30am on 26 October in Los Angeles; already the 27th in Tokyo.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-26T17:30:00Z') });
  h.zone = { timeZone: LA, isLoading: false };
  h.tasks = [];
  h.rpc.mockResolvedValue({ data: {}, error: null });
});
afterEach(() => vi.useRealTimers());

it('stores a task due today as the instant Overview and the email call the end of today', async () => {
  renderWithProviders(<DealTasks dealId="d1" />);
  expect(await screen.findByLabelText('Due')).toHaveValue('2026-10-27');
  expect(screen.getByLabelText('Due')).toHaveAccessibleDescription(/your saved time zone/);

  fireEvent.change(screen.getByLabelText('New task'), { target: { value: 'Call the lender' } });
  fireEvent.change(screen.getByLabelText('Due'), { target: { value: '2026-10-26' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
  await waitFor(() =>
    expect(h.rpc).toHaveBeenCalledWith('add_deal_task', {
      p_deal_id: 'd1',
      p_title: 'Call the lender',
      p_due_at: END_OF_TODAY,
    })
  );
  // Overview's cutoff; due-day.test.ts in scheduled-maintenance holds the same
  // value to the end of day the morning email uses.
  expect(endOfAgentToday(LA)).toBe(END_OF_TODAY);
});

it('names that day on the deal and on its card', async () => {
  h.tasks = [task(END_OF_TODAY)];
  const onDeal = renderWithProviders(<DealTasks dealId="d1" />);
  expect(await screen.findByText('Due Oct 26, 2026')).toBeInTheDocument();
  onDeal.unmount();

  renderWithProviders(<Pipeline />);
  expect(await screen.findByText(/due Oct 26$/)).toBeInTheDocument();
  expect(screen.getByText(/Next: Order the appraisal/)).toBeInTheDocument();
});

it('goes by the device while no zone is saved, and waits for one that is loading', async () => {
  h.zone = { timeZone: null, isLoading: true };
  const { rerender } = renderWithProviders(<DealTasks dealId="d1" />);
  fireEvent.change(await screen.findByLabelText('New task'), { target: { value: 'Call' } });
  expect(screen.getByRole('button', { name: 'Add task' })).toBeDisabled();

  h.zone = { timeZone: null, isLoading: false };
  rerender(<DealTasks dealId="d1" />);
  expect(screen.getByLabelText('Due')).toHaveValue('2026-10-28');
  expect(screen.getByRole('button', { name: 'Add task' })).toBeEnabled();
});

it('has the review task of a closed deal fall due in the saved zone too', async () => {
  const client = createTestQueryClient();
  const { result } = renderHook(() => useCloseDeal(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await result.current.closeDeal.mutateAsync({
    dealId: 'd1',
    closeDate: '2026-10-26',
    finalPrice: 1,
    address: '1 Oak',
    markListingSold: false,
  });
  expect(h.rpc).toHaveBeenCalledWith('close_deal', expect.objectContaining({ p_time_zone: LA }));
});
