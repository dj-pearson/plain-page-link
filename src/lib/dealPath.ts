/** The pipeline page with this deal open, on its own tab. Only an open deal opens. */
export function dealPath(deal: { id: string; side: string }): string {
  return `/dashboard/pipeline?side=${deal.side}&deal=${deal.id}`;
}
