/**
 * The two setup steps that no other dashboard query answers (US-723): whether
 * the agent has copied or shared their link, and whether they have brought in
 * any clients. Null means it could not be told, and the step is left out: the
 * app can go out before has_copied_link() (20261223000723) does.
 */
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { LINK_COPIED_EVENT } from '@/lib/activation';

export interface SetupProgress {
  linkCopied: boolean | null;
  /** Any client the agent added or imported, as opposed to made from a lead. */
  clients: number | null;
}

export function useSetupProgress() {
  const userId = useAuthStore((s) => s.user?.id);
  const { data, isPending, refetch } = useQuery({
    queryKey: ['setup-progress', userId],
    queryFn: async (): Promise<SetupProgress> => {
      const [copied, clients] = await Promise.all([
        supabase.rpc('has_copied_link'),
        supabase.from('contacts').select('id').eq('user_id', userId!).is('lead_id', null).limit(1),
      ]);
      return {
        linkCopied: copied.error ? null : copied.data,
        clients: clients.error ? null : clients.data.length,
      };
    },
    enabled: !!userId,
    // Read afresh on each visit: both are done on other pages.
    staleTime: 0,
  });

  // The link can be copied from the header while the checklist is on screen.
  useEffect(() => {
    const reread = () => void refetch();
    window.addEventListener(LINK_COPIED_EVENT, reread);
    return () => window.removeEventListener(LINK_COPIED_EVENT, reread);
  }, [refetch]);

  return { progress: data ?? { linkCopied: null, clients: null }, isLoading: isPending };
}
