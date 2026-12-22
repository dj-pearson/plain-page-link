/** US-717: a client still opens while the database has no touch_never column. */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const { select } = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ select }) } }));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'u-1' } }),
}));
vi.mock('@/lib/pii', () => ({ decryptContactDetails: async () => new Map() }));

import { useContact } from './useContacts';

it('reads the client again without the column', async () => {
  select.mockImplementation((columns: string) => {
    const result = columns.includes('touch_never')
      ? { data: null, error: { code: '42703' } }
      : { data: { id: 'c-1', first_name: 'Pat', household: [] }, error: null };
    const query = { eq: () => query, maybeSingle: async () => result };
    return query;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useContact('c-1'), { wrapper });
  await waitFor(() => expect(result.current.data?.first_name).toBe('Pat'));
  expect(result.current.data?.touch_never).toBeUndefined();
});
