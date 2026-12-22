/** US-723: what the checklist is told, and that a database behind the app says nothing. */
import { it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

type Answer = { data: unknown; error: { code: string } | null };
const db = vi.hoisted(() => ({
  copied: null as unknown as Answer,
  clients: null as unknown as Answer,
  filters: [] as unknown[],
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: async (name: string) => (name === 'has_copied_link' ? db.copied : null),
    from: () => {
      const chain: Record<string, unknown> = { limit: async () => db.clients };
      for (const f of ['select', 'eq', 'is']) {
        chain[f] = (...args: unknown[]) => (db.filters.push([f, ...args]), chain);
      }
      return chain;
    },
  },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'agent' } }),
}));

import { useSetupProgress } from './useSetupProgress';
import { LINK_COPIED_EVENT } from '@/lib/activation';

const run = () =>
  renderHook(() => useSetupProgress(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    ),
  }).result;

beforeEach(() => {
  db.copied = { data: false, error: null };
  db.clients = { data: [{ id: 'c1' }], error: null };
  db.filters = [];
});

it('reads both, leaves out clients made from a lead, and notices a copy', async () => {
  const result = run();
  expect(result.current.isLoading).toBe(true);
  await waitFor(() =>
    expect(result.current).toMatchObject({
      isLoading: false,
      progress: { linkCopied: false, clients: 1 },
    })
  );
  expect(db.filters).toContainEqual(['is', 'lead_id', null]);

  db.copied = { data: true, error: null };
  act(() => void window.dispatchEvent(new Event(LINK_COPIED_EVENT)));
  await waitFor(() => expect(result.current.progress.linkCopied).toBe(true));
});

it('says it cannot tell when the function or the table is not there', async () => {
  db.copied = { data: null, error: { code: 'PGRST202' } };
  db.clients = { data: null, error: { code: '42P01' } };
  const result = run();
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.progress).toEqual({ linkCopied: null, clients: null });
});
