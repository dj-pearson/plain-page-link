/**
 * How many different homes each lead opened before getting in touch (US-541),
 * for the score.
 *
 * One call for the whole page of leads, from lead_listing_view_counts(), which
 * counts what the lead detail lists (LeadViewedListings). Everything that shows
 * a score reads it here, so the list, the detail and the report agree. A lead
 * missing from the map counts as 0: no visitor id, nothing opened, or views
 * this reader may not see (a teammate cannot read the owner's page events).
 */
import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { logger } from '@/lib/logger';

/** The database does not have the function yet: the app can go out before its migration. */
const isMissing = (error: { code?: string }) =>
  ['PGRST202', '42883'].includes(String(error.code));

const NO_VIEWS: Record<string, number> = {};

export function useLeadListingViews(leads: readonly { id: string; visitor_id?: string | null }[]) {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const ids = useMemo(
    () =>
      leads
        .filter((l) => l.visitor_id)
        .map((l) => l.id)
        .sort(),
    [leads]
  );

  const { data } = useQuery({
    queryKey: ['lead-listing-views', userId, ids],
    enabled: !!userId && ids.length > 0,
    staleTime: 5 * 60 * 1000,
    // Loading another page must not drop the scores already on screen.
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<Record<string, number>> => {
      const { data, error } = await supabase.rpc('lead_listing_view_counts', { p_lead_ids: ids });
      if (error) {
        if (isMissing(error)) return NO_VIEWS;
        // The score is still worth showing without it.
        logger.error('Failed to count the listings leads viewed', error);
        throw error;
      }
      const rows = (data ?? []) as unknown as { lead_id: string; listing_views: number }[];
      return Object.fromEntries(rows.map((row) => [row.lead_id, row.listing_views]));
    },
  });

  return data ?? NO_VIEWS;
}
