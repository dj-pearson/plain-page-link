/**
 * The query key of buyer and listing matches (US-708). Apart from
 * useListingMatches because useDeals needs only this, and importing it from
 * there put that whole module in the pipeline page's first load.
 */
export const listingMatchesKey = (userId: string | undefined) =>
  ['listings', userId, 'matches'] as const;
