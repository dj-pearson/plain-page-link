/** US-603: the photo upkeep runs for the signed-in agent only, late and in order. */
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { shrink, backfill } = vi.hoisted(() => ({ shrink: vi.fn(), backfill: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: {} },
  supabaseConfig: { url: 'https://db.test', functionsUrl: 'https://fn.test' },
}));
vi.mock('@/lib/shrinkStoredAvatar', () => ({ shrinkStoredAvatar: shrink }));
vi.mock('@/lib/backfillAvatarAppIcons', () => ({ backfillAvatarAppIcons: backfill }));
vi.mock('@/lib/storeAvatarAppIcons', () => ({ storeAvatarAppIcons: vi.fn() }));

import { useAuthStore } from '@/stores/useAuthStore';
import { useAvatarAppIconBackfill } from './useAvatarAppIconBackfill';

describe('useAvatarAppIconBackfill', () => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const signIn = (id: string) =>
    useAuthStore.setState({
      user: { id } as never,
      profile: { id: 'u1', avatar_url: 'old' } as never,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    shrink.mockReset().mockResolvedValue(null);
    backfill.mockReset().mockResolvedValue('present');
    client.setQueryData(['profile', 'u1'], { full_name: 'Jane', avatar_url: 'old' });
    signIn('u1');
  });
  afterEach(() => vi.useRealTimers());

  const settle = async () => {
    await vi.advanceTimersByTimeAsync(4000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(shrink).toHaveBeenCalled());
  };

  it('shows the new photo everywhere the old one was held', async () => {
    shrink.mockResolvedValue('new');
    renderHook(() => useAvatarAppIconBackfill('u1', 'old'), { wrapper });
    expect(shrink).not.toHaveBeenCalled();
    await settle();
    await vi.waitFor(() => expect(useAuthStore.getState().profile?.avatar_url).toBe('new'));
    expect(client.getQueryData(['profile', 'u1'])).toEqual({
      full_name: 'Jane',
      avatar_url: 'new',
    });
    expect(backfill).not.toHaveBeenCalled();
  });

  it('checks the icons when the photo was left as it is', async () => {
    renderHook(() => useAvatarAppIconBackfill('u1', 'old'), { wrapper });
    await settle();
    await vi.waitFor(() => expect(backfill).toHaveBeenCalledTimes(1));
  });

  it("does nothing with another agent's profile left on a shared machine", async () => {
    signIn('u2');
    renderHook(() => useAvatarAppIconBackfill('u1', 'old'), { wrapper });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(shrink).not.toHaveBeenCalled();
  });
});
