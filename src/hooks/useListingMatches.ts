/**
 * Which open buyers a listing suits, and which listings suit a buyer (US-708).
 *
 * Both directions and the counts come from listing_buyer_matches() in the
 * database, which answers for the signed-in agent only. The keys sit under the
 * listings key, so every listing write refreshes them; useDeals does it for
 * deals.
 */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { useAuthStore } from '@/stores/useAuthStore';

type MatchArgs = Database['public']['Functions']['listing_buyer_matches']['Args'];

/** A row of listing_buyer_matches(). The generated types do not describe RETURNS TABLE. */
export interface ListingBuyerMatch {
  listing_id: string;
  deal_id: string;
  contact_id: string;
  lead_id: string | null;
  client_name: string;
  stage: string;
  address: string;
  /** listings.price as the agent typed it. */
  price: string;
  /** False when something the buyer asked for could not be compared; `reason` says what. */
  is_match: boolean;
  /** One line, for the agent. Never contact details. */
  reason: string;
}

export interface ListingMatchCount {
  buyers: number;
  /** Buyers nothing rules out, but something could not be compared. */
  to_check: number;
}

export const listingMatchesKey = (userId: string | undefined) =>
  ['listings', userId, 'matches'] as const;

/** The database does not have the functions yet: the app can go out before its migration. */
const isMissing = (error: unknown) =>
  ['PGRST202', '42883'].includes(String((error as { code?: unknown } | null)?.code));

const shared = {
  staleTime: 30 * 1000,
  retry: (failures: number, error: unknown) => !isMissing(error) && failures < 1,
};

async function fetchMatches(args: MatchArgs): Promise<ListingBuyerMatch[]> {
  const { data, error } = await supabase.rpc('listing_buyer_matches', args);
  if (error) throw error;
  return data as unknown as ListingBuyerMatch[];
}

export const countMatches = (matches: ListingBuyerMatch[]): ListingMatchCount => {
  const buyers = matches.filter((m) => m.is_match).length;
  return { buyers, to_check: matches.length - buyers };
};

/** The count for a listing just saved, or null when it could not be had. */
export async function fetchListingMatchCount(listingId: string): Promise<ListingMatchCount | null> {
  try {
    return countMatches(await fetchMatches({ p_listing_id: listingId }));
  } catch {
    // The save itself worked. The card says the same once it loads.
    return null;
  }
}

const NO_COUNTS: Record<string, ListingMatchCount> = {};

/**
 * Counts for every active listing in one call. A listing with no entry is not
 * active, or the agent has no open buyers, or the counts did not load.
 */
export function useListingMatchCounts() {
  const userId = useAuthStore((s) => s.user?.id);
  const { data, refetch } = useQuery({
    queryKey: [...listingMatchesKey(userId), 'counts'],
    queryFn: async () => {
      const { data: rows, error } = await supabase.rpc('listing_buyer_match_counts');
      if (error) throw error;
      return Object.fromEntries(
        (rows as unknown as (ListingMatchCount & { listing_id: string })[]).map(
          ({ listing_id, ...count }): [string, ListingMatchCount] => [listing_id, count]
        )
      );
    },
    enabled: !!userId,
    ...shared,
  });
  return { counts: data ?? NO_COUNTS, refetch };
}

function useMatches(args: MatchArgs) {
  const userId = useAuthStore((s) => s.user?.id);
  const query = useQuery({
    queryKey: [...listingMatchesKey(userId), args],
    queryFn: () => fetchMatches(args),
    enabled: !!userId,
    ...shared,
  });
  return {
    matches: query.data,
    isError: query.isError,
    isUnavailable: isMissing(query.error),
    refetch: query.refetch,
  };
}

export const useBuyersForListing = (listingId: string) => useMatches({ p_listing_id: listingId });
export const useListingsForDeal = (dealId: string) => useMatches({ p_deal_id: dealId });

/** "3 buyers match, 1 to check", as on a listing card. */
export function matchCountText({ buyers, to_check }: ListingMatchCount): string {
  const people = (n: number) => `${n} ${n === 1 ? 'buyer' : 'buyers'}`;
  if (buyers === 0) return to_check === 0 ? 'No buyers match' : `${people(to_check)} to check`;
  const matching = `${people(buyers)} ${buyers === 1 ? 'matches' : 'match'}`;
  return to_check === 0 ? matching : `${matching}, ${to_check} to check`;
}
