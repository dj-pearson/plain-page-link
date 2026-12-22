/**
 * Sale prices the agent keeps from visitors (US-747). A hidden price is not on
 * the listing at all: listings.price is empty there, and the number is in
 * listing_private_prices, which only the agent can read. The database keeps it
 * that way whatever is written to the listing.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { isMissingTable } from '@/lib/missingTable';

/** Hidden prices by listing id. Null when this database cannot hide one yet. */
type HiddenPrices = ReadonlyMap<string, string> | null;

export function useSalePricePrivacy() {
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();

  const { data, isLoading, refetch } = useQuery({
    // Under the listings key, so every listing write refreshes it.
    queryKey: ['listings', userId, 'hidden-prices'],
    queryFn: async (): Promise<HiddenPrices> => {
      const { data: rows, error } = await supabase
        .from('listing_private_prices')
        .select('listing_id, price')
        .eq('user_id', userId ?? '');
      if (isMissingTable(error)) return null;
      if (error) throw error;
      return new Map(rows.map((row) => [row.listing_id, row.price]));
    },
    enabled: !!userId,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const setHidden = useMutation({
    mutationFn: async ({ listingId, hidden }: { listingId: string; hidden: boolean }) => {
      const { error } = await supabase.rpc('set_listing_price_private', {
        p_listing_id: listingId,
        p_private: hidden,
      });
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['listings', userId] }),
  });

  return {
    hiddenPrices: data ?? null,
    /** False until the database is known to be able to keep the promise. */
    isAvailable: !!data,
    isLoading,
    refetch,
    setHidden,
  };
}
