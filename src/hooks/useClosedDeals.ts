/**
 * The deals that have ended (US-707). Apart from useCloseDeal because the
 * pipeline page reads this, and that one brings the client code with it.
 */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import type { Deal } from '@/hooks/useDeals';

export const CLOSED_DEALS_LIMIT = 100;

/** Closed and lost deals, the most recently ended or corrected first. */
export function useClosedDeals(enabled: boolean) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: ['deals', userId, 'closed'],
    queryFn: async (): Promise<Deal[]> => {
      const { data, error } = await supabase
        .from('deals')
        .select('*, contacts(first_name, last_name)')
        .eq('user_id', userId!)
        .in('status', ['won', 'lost'])
        .order('updated_at', { ascending: false })
        .order('id', { ascending: true })
        .limit(CLOSED_DEALS_LIMIT);
      if (error) throw error;
      return data;
    },
    enabled: enabled && !!userId,
    staleTime: 60 * 1000,
  });
}
