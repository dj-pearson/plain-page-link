/**
 * US-705: onboarding saves the phone through useAuthStore.updateProfile, so
 * the store seals it for the agent's own row before it reaches profiles.phone.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  updates: [] as Record<string, unknown>[],
  encryptPII: vi.fn(async (v: string) => `enc:v2:ka:sealed(${v.length})`),
}));

vi.mock('@/lib/ownProfile', () => ({
  fetchOwnProfile: async () => ({ data: { id: 'u', username: 'jane' }, error: null }),
}));
vi.mock('@/lib/audit', () => ({ logAuditEvent: vi.fn() }));
vi.mock('@/lib/pii', () => ({
  encryptPII: h.encryptPII,
  isEncryptedPII: (v: string | null) => typeof v === 'string' && /^enc:v[12]:/.test(v),
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
    from: () => ({
      update: (u: Record<string, unknown>) => {
        h.updates.push(u);
        return {
          eq: () => ({
            select: () => ({ single: async () => ({ data: { id: 'u' }, error: null }) }),
          }),
        };
      },
    }),
  },
}));

const USER = { id: 'aaaaaaaa-0000-4000-8000-000000000000', email: 'a@example.test' };

async function store() {
  vi.resetModules();
  localStorage.clear();
  const { useAuthStore } = await import('./useAuthStore');
  useAuthStore.setState({ user: USER as never });
  return useAuthStore;
}

describe('useAuthStore.updateProfile seals the phone (US-705)', () => {
  beforeEach(() => {
    h.updates.length = 0;
    h.encryptPII.mockClear();
  });

  it('encrypts a typed phone for profiles.phone on the agent’s row', async () => {
    const s = await store();
    await s.getState().updateProfile({ phone: '555-0100', full_name: 'Jane' });
    expect(h.encryptPII).toHaveBeenCalledWith('555-0100', {
      field: 'profiles.phone',
      rowId: USER.id,
    });
    expect(h.updates[0]).toEqual({ phone: 'enc:v2:ka:sealed(8)', full_name: 'Jane' });
  });

  it('leaves updates without a phone, and ciphertext, alone', async () => {
    const s = await store();
    await s.getState().updateProfile({ full_name: 'Jane' });
    await s.getState().updateProfile({ phone: 'enc:v2:ka:abc' });
    expect(h.encryptPII).not.toHaveBeenCalled();
    expect(h.updates).toEqual([{ full_name: 'Jane' }, { phone: 'enc:v2:ka:abc' }]);
  });

  it('does not write when encryption fails', async () => {
    h.encryptPII.mockRejectedValueOnce(new Error('pii-crypto down'));
    const s = await store();
    await expect(s.getState().updateProfile({ phone: '555' })).rejects.toThrow('pii-crypto down');
    expect(h.updates).toEqual([]);
  });
});
