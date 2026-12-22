import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { createElement } from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createTestQueryClient } from '@/test/test-utils';
import { createQueryBuilder, type MockQueryResult } from '@/test/mocks/supabase';
import { mockLead, mockLeadRow } from '@/test/fixtures/lead';
import { mockAuthenticatedUser } from '@/test/mocks/auth';

let queryResult: MockQueryResult;
let authUser: { id: string } | null;
const fromMock = vi.fn((_table: string) => createQueryBuilder(queryResult));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: (table: string) => fromMock(table) },
}));

vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: <T>(select: (s: { user: typeof authUser }) => T) => select({ user: authUser }),
}));

// Decryption is an Edge Function call, addressed by lead id since US-119. The
// hook's job is to zip the result back onto the rows; the crypto has its own
// tests in src/lib/pii.test.ts.
vi.mock('@/lib/pii', async () => {
  const { mockLead } = await import('@/test/fixtures/lead');
  return {
    encryptPIIBatch: vi.fn(async (values: (string | null)[]) => values),
    decryptLeadContacts: vi.fn(
      async (ids: string[]) =>
        new Map(ids.map((id) => [id, { id, email: mockLead.email, phone: mockLead.phone }]))
    ),
  };
});

import { buildLeadStatusPatch } from '@/lib/leadStatus';
import { useLeads } from './useLeads';

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QueryClientProvider, { client: createTestQueryClient() }, children);

describe('useLeads', () => {
  beforeEach(() => {
    fromMock.mockClear();
    authUser = { id: mockAuthenticatedUser.id };
    // A stored row, not the decrypted app shape — see mockLeadRow.
    queryResult = { data: [mockLeadRow], error: null };
  });

  it('fetches leads for the authenticated user', async () => {
    const { result } = renderHook(() => useLeads(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.leads).toHaveLength(1);
    expect(result.current.leads[0].email).toBe(mockLead.email);
    expect(fromMock).toHaveBeenCalledWith('leads');
  });

  it('keeps the same list between renders until the data changes', async () => {
    const client = createTestQueryClient();
    const { result, rerender } = renderHook(() => useLeads(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, children),
    });
    await waitFor(() => expect(result.current.leads).toHaveLength(1));
    const first = result.current.leads;
    rerender();
    expect(result.current.leads).toBe(first);
  });

  it('returns an empty list when unauthenticated', async () => {
    authUser = null;
    const { result } = renderHook(() => useLeads(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.leads).toEqual([]);
  });

  it('surfaces an error state when the query fails', async () => {
    queryResult = { data: null, error: { message: 'boom' } };
    const { result } = renderHook(() => useLeads(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it('updateLead resolves with the updated row', async () => {
    const updated = { ...mockLead, status: 'contacted' };
    queryResult = { data: updated, error: null };
    const { result } = renderHook(() => useLeads(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    let returned: unknown;
    await act(async () => {
      returned = await result.current.updateLead.mutateAsync({
        id: mockLead.id,
        status: 'contacted',
      });
    });
    expect(returned).toEqual(updated);
  });

  /** Records every query builder handed out, so a test can inspect the chain. */
  const captureBuilders = () => {
    const builders: Record<string, ReturnType<typeof vi.fn>>[] = [];
    fromMock.mockImplementation((_table: string) => {
      const b = createQueryBuilder(queryResult) as unknown as Record<
        string,
        ReturnType<typeof vi.fn>
      >;
      builders.push(b);
      return b as never;
    });
    return builders;
  };

  // US-588: a teammate's bulk change to the leads assigned to them used to be
  // scoped to user_id alone, matched nothing, and was reported as done.
  // US-739: marking leads contacted in bulk recorded no time at all.
  it('bulkUpdateStatus records first contact only where there is none', async () => {
    const uid = mockAuthenticatedUser.id;
    const { result } = renderHook(() => useLeads(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const before = '2026-03-01T00:00:00.000Z';
    const rows: Record<string, { status: string; contacted_at: string | null }> = {
      a: { status: 'new', contacted_at: null },
      b: { status: 'nurturing', contacted_at: before },
    };
    const scopes: unknown[] = [];
    // A stand-in for the table that applies the filters it is given.
    fromMock.mockImplementation(((_table: string) => {
      let values: object | null = null;
      let ids: string[] = [];
      let uncontacted = false;
      const read = createQueryBuilder(queryResult) as unknown as Record<string, unknown>;
      return Object.assign(read, {
        update: (v: object) => {
          values = v;
          const write = {
            in: (_: string, list: string[]) => ((ids = list), write),
            or: (scope: string) => (scopes.push(scope), write),
            is: () => ((uncontacted = true), write),
            select: async () => {
              const hit = ids.filter((id) => rows[id] && !(uncontacted && rows[id].contacted_at));
              for (const id of hit) Object.assign(rows[id], values);
              return { data: hit.map((id) => ({ id })), error: null };
            },
          };
          return write;
        },
      });
    }) as never);

    const set = async (status: string) => {
      let changed: string[] = [];
      await act(async () => {
        changed = await result.current.bulkUpdateStatus.mutateAsync({
          ids: ['a', 'b', 'gone'],
          patch: { ...buildLeadStatusPatch(status) },
        });
      });
      return changed;
    };

    expect((await set('contacted')).sort()).toEqual(['a', 'b']);
    expect(rows.b).toMatchObject({ status: 'contacted', contacted_at: before });
    const first = rows.a.contacted_at;
    expect(Date.now() - Date.parse(first!)).toBeLessThan(60_000);
    // Both writes reach a teammate's assigned leads.
    expect(scopes).toEqual(Array(2).fill(`user_id.eq.${uid},assigned_to.eq.${uid}`));

    await set('qualified');
    expect(rows.a).toMatchObject({ status: 'qualified', contacted_at: first });

    // Reopened, then given up on: nobody was contacted.
    await set('new');
    expect(rows.a.contacted_at).toBeNull();
    await set('lost');
    expect(rows.a).toMatchObject({ status: 'lost', contacted_at: null });
    fromMock.mockImplementation((_table: string) => createQueryBuilder(queryResult));
  });

  it('bulkUpdateStatus reaches assigned leads and returns the changed ids', async () => {
    const builders = captureBuilders();
    const { result } = renderHook(() => useLeads(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    queryResult = { data: [{ id: 'a' }], error: null };
    builders.length = 0;
    let returned: string[] = [];
    await act(async () => {
      returned = await result.current.bulkUpdateStatus.mutateAsync({
        ids: ['a', 'b'],
        patch: { status: 'lost' },
      });
    });
    expect(returned).toEqual(['a']);
    const uid = mockAuthenticatedUser.id;
    expect(builders[0].or).toHaveBeenCalledWith(`user_id.eq.${uid},assigned_to.eq.${uid}`);
    expect(builders[0].eq).not.toHaveBeenCalledWith('user_id', uid);
    expect(builders[0].select).toHaveBeenCalledWith('id');
    fromMock.mockImplementation((_table: string) => createQueryBuilder(queryResult));
  });

  it('bulkDelete stays owner-only and returns the deleted ids', async () => {
    const builders = captureBuilders();
    const { result } = renderHook(() => useLeads(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    queryResult = { data: [{ id: 'a' }], error: null };
    builders.length = 0;
    let returned: string[] = [];
    await act(async () => {
      returned = await result.current.bulkDelete.mutateAsync(['a', 'b']);
    });
    expect(returned).toEqual(['a']);
    expect(builders[0].eq).toHaveBeenCalledWith('user_id', mockAuthenticatedUser.id);
    expect(builders[0].or).not.toHaveBeenCalled();
    fromMock.mockImplementation((_table: string) => createQueryBuilder(queryResult));
  });

  it('bulk actions send nothing for an empty selection', async () => {
    const builders = captureBuilders();
    const { result } = renderHook(() => useLeads(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      expect(await result.current.bulkDelete.mutateAsync([])).toEqual([]);
      expect(
        await result.current.bulkUpdateStatus.mutateAsync({ ids: [], patch: { status: 'lost' } })
      ).toEqual([]);
    });
    // The success handler refetches the list; no write was ever built.
    for (const b of builders) {
      expect(b.update).not.toHaveBeenCalled();
      expect(b.delete).not.toHaveBeenCalled();
    }
    fromMock.mockImplementation((_table: string) => createQueryBuilder(queryResult));
  });
});
