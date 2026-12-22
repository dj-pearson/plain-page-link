/**
 * The pipeline page with this deal open, on its own tab. One that has ended is
 * shown in the list of closed and lost deals instead.
 */
export function dealPath(deal: { id: string; side: string; status?: string }): string {
  const ended = deal.status && deal.status !== 'open' ? '&closed=1' : '';
  return `/dashboard/pipeline?side=${deal.side}&deal=${deal.id}${ended}`;
}
