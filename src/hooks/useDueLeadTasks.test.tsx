/** US-707: lead follow-ups still load while the database has no deal tasks. */
import { it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const h = vi.hoisted(() => ({ selects: [] as string[], code: '' }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => {
      let columns = '';
      const chain: Record<string, unknown> = {
        select: (c: string) => (h.selects.push((columns = c)), chain),
        limit: async () =>
          h.code && columns.includes('deal')
            ? { data: null, error: { code: h.code, message: 'no' } }
            : { data: [{ id: 't1' }], error: null },
      };
      for (const filter of ['eq', 'is', 'lte', 'order']) chain[filter] = () => chain;
      return chain;
    },
  },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'agent' } }),
}));

import { useDueLeadTasks } from './useLeadActivities';

const run = () =>
  renderHook(() => useDueLeadTasks(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        {children}
      </QueryClientProvider>
    ),
  }).result;

beforeEach(() => {
  h.selects = [];
  h.code = '';
});

it.each(['42703', 'PGRST200'])('asks again without the deal on %s', async (code) => {
  h.code = code;
  const result = run();
  await waitFor(() => expect(result.current.data).toEqual([{ id: 't1' }]));
  expect(h.selects).toHaveLength(2);
});

it('asks once when the deal is there, and still fails on any other error', async () => {
  const ok = run();
  await waitFor(() => expect(ok.current.data).toEqual([{ id: 't1' }]));
  expect(h.selects).toHaveLength(1);
  h.code = '57014';
  const failed = run();
  await waitFor(() => expect(failed.current.isError).toBe(true));
});
