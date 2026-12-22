/**
 * The look of an agent's page, for a public screen that has only their id: the
 * open house sign-in (US-161). Until the answer comes, and if it never does,
 * the screen is the one it was before the Street Sign look.
 */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { profileLook } from '@/lib/profileLook';
import { useProfileLook } from '@/hooks/useProfileLook';

export function useAgentLook(agentId: string | null | undefined): void {
  const { data } = useQuery({
    queryKey: ['agent-look', agentId],
    queryFn: async () => {
      const { data: row, error } = await supabase
        .from('profiles')
        .select('theme')
        .eq('id', agentId ?? '')
        .maybeSingle();
      if (error) throw error;
      return profileLook(row?.theme);
    },
    enabled: !!agentId,
    retry: false,
    staleTime: Infinity,
  });
  useProfileLook(data ?? 'classic');
}
