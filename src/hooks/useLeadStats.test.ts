/**
 * US-546: the unfiltered Leads chips count the leads assigned to a teammate;
 * Analytics, which calls the same function, keeps counting the caller's own.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createTestQueryClient } from '@/test/test-utils';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: <T>(select: (s: { user: { id: string } }) => T) => select({ user: { id: 'me' } }),
}));

import { useLeadStats } from './useLeadStats';

const run = (options?: Parameters<typeof useLeadStats>[0]) =>
  renderHook(() => useLeadStats(options), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: createTestQueryClient() }, children),
  }).result;
const args = () => rpc.mock.calls.map(([, a]) => a);

describe('useLeadStats', () => {
  beforeEach(() => {
    rpc.mockReset();
    rpc.mockResolvedValue({ data: { total: 9 }, error: null });
  });

  it('asks for the assigned leads too when the list shows them', async () => {
    const result = run({ includeAssigned: true });
    await waitFor(() => expect(result.current.stats?.total).toBe(9));
    expect(args()).toEqual([expect.objectContaining({ p_include_assigned: true })]);
  });

  it('counts only the caller’s own leads for Analytics', async () => {
    const result = run({ since: new Date('2026-12-01T00:00:00Z') });
    await waitFor(() => expect(result.current.stats?.total).toBe(9));
    expect(args()[0]).not.toHaveProperty('p_include_assigned');
  });

  it('leaves it out beside an assignee filter', async () => {
    const result = run({ includeAssigned: true, assignee: 'unassigned' });
    await waitFor(() => expect(result.current.stats?.total).toBe(9));
    expect(args()[0]).not.toHaveProperty('p_include_assigned');
  });

  it('counts the caller’s own when the database does not take the flag yet', async () => {
    rpc.mockImplementation(async (_fn: string, a: object) =>
      'p_include_assigned' in a
        ? { data: null, error: { code: 'PGRST202', message: 'no function' } }
        : { data: { total: 2 }, error: null }
    );
    const result = run({ includeAssigned: true });
    await waitFor(() => expect(result.current.stats?.total).toBe(2));
  });
});
