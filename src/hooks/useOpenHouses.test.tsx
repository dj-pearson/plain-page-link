import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
  supabaseConfig: { url: '', functionsUrl: '', anonKey: '' },
}));

import { usePublicOpenHouse } from './useOpenHouses';

const read = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { result } = renderHook(() => usePublicOpenHouse('oh1'), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  return result.current;
};

describe('usePublicOpenHouse (US-661)', () => {
  const answers: Record<string, { data?: unknown; error?: unknown }> = {};
  beforeEach(() => {
    rpc
      .mockReset()
      .mockImplementation((name: string) =>
        Promise.resolve({ data: null, error: null, ...answers[name] })
      );
    answers.get_public_open_house = { data: [] };
  });

  it('gives the open house, asking nothing more', async () => {
    answers.get_public_open_house = { data: [{ id: 'oh1' }] };
    expect((await read()).data).toEqual({ id: 'oh1' });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('tells one that has ended from one that is not there', async () => {
    answers.open_house_sign_in_ended = { data: true };
    expect((await read()).data).toBe('ended');
    answers.open_house_sign_in_ended = { data: false };
    expect((await read()).data).toBeNull();
  });

  it('still answers when the database does not have the new function yet', async () => {
    answers.open_house_sign_in_ended = { data: null, error: { code: 'PGRST202' } };
    const { data, isError } = await read();
    expect(data).toBeNull();
    expect(isError).toBe(false);
  });
});
