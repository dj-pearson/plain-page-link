/**
 * US-714: creating a connection whose client secret then fails to save
 * removes the row, so a retry does not leave a second, secretless one.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createTestQueryClient } from '@/test/test-utils';

const calls: { op: string; arg?: unknown }[] = [];
const invoke = vi.fn();

vi.mock('@/integrations/supabase/client', () => {
  const chain = (op: string) => {
    const c: Record<string, unknown> = {};
    c.insert = (arg: unknown) => (calls.push({ op: 'insert', arg }), c);
    c.update = (arg: unknown) => (calls.push({ op: 'update', arg }), c);
    c.delete = () => (calls.push({ op: 'delete' }), c);
    c.select = (arg: unknown) => (calls.push({ op: `select:${op}`, arg }), c);
    c.eq = (col: string, v: unknown) => (calls.push({ op: 'eq', arg: [col, v] }), c);
    c.order = () => Promise.resolve({ data: [], error: null });
    c.limit = () => Promise.resolve({ data: [], error: null });
    c.single = () => Promise.resolve({ data: { id: 'cfg-1' }, error: null });
    c.then = (res: (v: unknown) => unknown) => res({ error: null });
    return c;
  };
  return { supabase: { from: (t: string) => chain(t) } };
});
vi.mock('@/lib/edgeFunctions', () => ({
  edgeFunctions: { invoke: (...a: unknown[]) => invoke(...a) },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: { id: 'admin-1' }, role: 'admin' }),
}));

import { useSSO } from './useSSO';

function setup() {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useSSO(), { wrapper });
}

describe('createSSOConfig with a client secret (US-714)', () => {
  beforeEach(() => {
    calls.length = 0;
    invoke.mockReset();
  });

  it('never puts the secret in the row write, and sends it to sso-config-secret', async () => {
    invoke.mockResolvedValue({ data: { secretSet: true }, error: null });
    const { result } = setup();
    await act(() =>
      result.current.createSSOConfig.mutateAsync({
        organization_name: 'Org',
        organization_domain: 'org.example',
        sso_provider: 'oidc',
        oidc_client_secret: ' s3cret ',
      })
    );
    const insert = calls.find((c) => c.op === 'insert')!.arg as Record<string, unknown>;
    expect(insert).not.toHaveProperty('oidc_client_secret');
    expect(invoke).toHaveBeenCalledWith('sso-config-secret', {
      body: { configId: 'cfg-1', secret: 's3cret' },
    });
    expect(calls.some((c) => c.op === 'delete')).toBe(false);
  });

  it('removes the new row when the secret cannot be saved', async () => {
    invoke.mockResolvedValue({ data: null, error: new Error('boom') });
    const { result } = setup();
    await expect(
      act(() =>
        result.current.createSSOConfig.mutateAsync({
          organization_name: 'Org',
          organization_domain: 'org.example',
          sso_provider: 'oidc',
          oidc_client_secret: 's3cret',
        })
      )
    ).rejects.toThrow(/was not created/);
    const del = calls.findIndex((c) => c.op === 'delete');
    expect(del).toBeGreaterThan(-1);
    expect(calls[del + 1]).toEqual({ op: 'eq', arg: ['id', 'cfg-1'] });
  });
});
