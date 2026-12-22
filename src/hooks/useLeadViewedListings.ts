import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { logger } from '@/lib/logger';
import {
  toViewedListings,
  VIEWED_LISTINGS_FETCH_LIMIT,
  type LeadBrowsing,
} from '@/lib/leadViewedListings';
import { buildListingShareUrl } from '@/lib/listingShare';

interface LeadVisitorRef {
  user_id: string;
  visitor_id?: string | null;
  created_at?: string | null;
}

const NOTHING: LeadBrowsing = { before: [], after: [] };

/**
 * The listings this lead's browser opened before the lead was created
 * (US-531), and the ones it opened since (US-542). Reads the agent's own
 * listing_view events; RLS ("Agents read their own interactions") limits them
 * to the agent and to the plan's analytics history window, so a teammate
 * reading an assigned lead sees nothing rather than an error.
 *
 * Two reads, so a lead who keeps browsing cannot push what they looked at
 * before asking past the row limit.
 */
export async function fetchLeadViewedListings(lead: LeadVisitorRef): Promise<LeadBrowsing> {
  const visitorId = lead.visitor_id;
  if (!visitorId) return NOTHING;
  const views = () =>
    supabase
      .from('analytics_events')
      .select('target_id, target_label, occurred_at')
      .eq('user_id', lead.user_id)
      .eq('visitor_id', visitorId)
      .eq('event_type', 'listing_view');
  const newest = (query: ReturnType<typeof views>) =>
    query.order('occurred_at', { ascending: false }).limit(VIEWED_LISTINGS_FETCH_LIMIT);

  // Without a time for the enquiry nothing can be put after it.
  const [before, after] = await Promise.all(
    lead.created_at
      ? [
          newest(views().lte('occurred_at', lead.created_at)),
          newest(views().gt('occurred_at', lead.created_at)),
        ]
      : [newest(views())]
  );
  const error = before.error ?? after?.error;
  if (error) {
    logger.error('Failed to load the listings a lead viewed', error);
    throw error;
  }
  return {
    before: toViewedListings(before.data, lead.created_at),
    after: toViewedListings(after?.data ?? []),
  };
}

export function useLeadViewedListings(lead: LeadVisitorRef | null | undefined) {
  const visitorId = lead?.visitor_id ?? null;
  const query = useQuery({
    queryKey: ['lead-viewed-listings', lead?.user_id, visitorId, lead?.created_at],
    queryFn: () => fetchLeadViewedListings(lead as LeadVisitorRef),
    enabled: !!lead?.user_id && !!visitorId,
    staleTime: 5 * 60 * 1000,
  });
  return {
    ...(query.data ?? NOTHING),
    isLoading: query.isLoading && !!visitorId,
    isError: query.isError,
  };
}

/**
 * The public page of each of these listings that still exists, by id (US-542).
 * An id that is missing was deleted, or could not be looked up: the row then
 * shows its address as plain text.
 */
export function useListingPageLinks(
  ownerId: string | null | undefined,
  listingIds: string[]
): Record<string, string> {
  const ids = [...listingIds].sort();
  const { data } = useQuery({
    queryKey: ['listing-page-links', ownerId, ids],
    enabled: !!ownerId && ids.length > 0,
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<Record<string, string>> => {
      const [listings, owner] = await Promise.all([
        supabase.from('listings').select('id').eq('user_id', ownerId!).in('id', ids),
        supabase.from('profiles').select('username').eq('id', ownerId!).maybeSingle(),
      ]);
      const error = listings.error ?? owner.error;
      if (error) {
        logger.error('Failed to look up the listings a lead viewed', error);
        throw error;
      }
      const username = owner.data?.username;
      if (!username) return {};
      const page = `${window.location.origin}/${username}`;
      return Object.fromEntries(
        (listings.data ?? []).map(({ id }) => [id, buildListingShareUrl(page, id)])
      );
    },
  });
  return data ?? {};
}
