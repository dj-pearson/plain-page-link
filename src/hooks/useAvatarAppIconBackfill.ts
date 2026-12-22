/**
 * Brings a photo uploaded by an older version up to date, once the dashboard
 * has settled: a full-size original is replaced by a shrunk copy (US-603,
 * src/lib/shrinkStoredAvatar.ts), and a photo without home-screen icons gets
 * them (US-492, src/lib/backfillAvatarAppIcons.ts).
 *
 * Both are downloaded only when the timer fires, so they are not part of the
 * dashboard's first load.
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabaseConfig } from '@/integrations/supabase/client';
import { logger } from '@/lib/logger';
import { useAuthStore } from '@/stores/useAuthStore';

/** Out of the way of the dashboard's own first requests. */
const START_DELAY_MS = 4000;

export function useAvatarAppIconBackfill(
  userId: string | null | undefined,
  avatarUrl: string | null | undefined
): void {
  const queryClient = useQueryClient();
  // The persisted profile is shown before the session is checked, and on a
  // shared machine it can be someone else's.
  const isOwn = useAuthStore((s) => !!s.user && s.user.id === userId);

  useEffect(() => {
    if (!userId || !avatarUrl || !isOwn) return;

    const run = async () => {
      const { shrinkStoredAvatar } = await import('@/lib/shrinkStoredAvatar');
      const newUrl = await shrinkStoredAvatar(userId, avatarUrl);
      if (newUrl) {
        // Only where the old photo is still the one held: the agent may have
        // uploaded another since.
        const swap = <T extends { avatar_url?: string | null }>(held: T): T =>
          held.avatar_url === avatarUrl ? { ...held, avatar_url: newUrl } : held;
        queryClient.setQueryData<{ avatar_url?: string | null } | null | undefined>(
          ['profile', userId],
          (held) => (held ? swap(held) : held)
        );
        useAuthStore.setState((s) => (s.profile?.id === userId ? { profile: swap(s.profile) } : s));
        return;
      }

      const [{ backfillAvatarAppIcons }, { storeAvatarAppIcons }] = await Promise.all([
        import('@/lib/backfillAvatarAppIcons'),
        import('@/lib/storeAvatarAppIcons'),
      ]);
      await backfillAvatarAppIcons(userId, avatarUrl, {
        storageBase: supabaseConfig.url,
        fetchImpl: (input, init) => fetch(input, init),
        store: (uid, objectName, photo) => storeAvatarAppIcons('avatars', uid, objectName, photo),
      });
    };

    const timer = setTimeout(() => {
      // Offline, or a deploy replaced the chunks: a later visit tries again.
      run().catch((error) => logger.warn('Photo upkeep did not run', { error }));
    }, START_DELAY_MS);
    return () => clearTimeout(timer);
  }, [userId, avatarUrl, isOwn, queryClient]);
}
