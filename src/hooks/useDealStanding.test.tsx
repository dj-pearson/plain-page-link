/** US-743: the "new lead" email to the agent is not contact with the client. */
import { describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createQueryBuilder } from '@/test/mocks/supabase';

const { activity } = vi.hoisted(() => ({ activity: [] as unknown[] }));
// Read once, before the hook reads the clock: a millisecond later is a day short.
const START = Date.now();
const ago = (days: number) => new Date(START - days * 24 * 60 * 60 * 1000).toISOString();
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => {
      if (table === 'lead_activities') return createQueryBuilder({ data: activity, error: null });
      const deal = { id: 'd-1', side: 'buy', stage: 'touring', stage_changed_at: ago(40) };
      const open = { ...deal, expected_close_date: null, lead_id: 'l-1', contacts: null };
      const builder = createQueryBuilder({ data: [open], error: null });
      const won = createQueryBuilder({ data: [], error: null });
      builder.gte = () => won;
      return builder;
    },
  },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'u-1' } }),
}));

import { useDealStanding } from './useDealStanding';

async function quietDays() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useDealStanding(), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  return result.current.data?.quiet.map((q) => q.days);
}

const email = (source: string | null) => ({
  lead_id: 'l-1',
  activity_at: ago(2),
  task_completed_at: null,
  deal_id: null,
  source,
});

describe('useDealStanding', () => {
  it('counts an email the agent logged, and not the one sent to them', async () => {
    activity.splice(0, activity.length, email('notify-lead'));
    expect(await quietDays()).toEqual([40]);
    activity.splice(0, activity.length, email(null));
    expect(await quietDays()).toEqual([]);
  });
});
