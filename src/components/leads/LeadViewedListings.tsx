import { formatDistanceToNowWithSuffix } from '@/lib/relativeTime';
import { useLeadViewedListings, useListingPageLinks } from '@/hooks/useLeadViewedListings';
import {
  laterListingsHeadline,
  viewedListingsHeadline,
  type ViewedListing,
} from '@/lib/leadViewedListings';

/** How many listings are named before the rest collapse into "and N more". */
export const VIEWED_LISTINGS_SHOWN = 5;

interface LeadViewedListingsProps {
  lead: { user_id: string; visitor_id?: string | null; created_at?: string | null };
}

function ViewedList({ items, links }: { items: ViewedListing[]; links: Record<string, string> }) {
  const shown = items.slice(0, VIEWED_LISTINGS_SHOWN);
  const more = items.length - shown.length;
  return (
    <>
      <ul className="divide-y rounded-lg border">
        {shown.map((item) => {
          const address = item.address ?? 'A listing with no address recorded';
          const link = links[item.listingId];
          return (
            <li
              key={item.listingId}
              className="flex min-h-[44px] items-center justify-between gap-3 px-3"
            >
              {link ? (
                <a
                  href={link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-[44px] min-w-0 items-center text-sm text-primary hover:underline"
                >
                  <span className="truncate">{address}</span>
                  <span className="sr-only"> (opens the public page in a new tab)</span>
                </a>
              ) : (
                <span className="min-w-0 truncate text-sm">{address}</span>
              )}
              <time
                dateTime={item.lastViewedAt}
                className="flex-shrink-0 text-xs text-muted-foreground"
              >
                {formatDistanceToNowWithSuffix(new Date(item.lastViewedAt))}
              </time>
            </li>
          );
        })}
      </ul>
      {more > 0 && (
        <p className="text-xs text-muted-foreground">and {more.toLocaleString('en-US')} more</p>
      )}
    </>
  );
}

/**
 * "Viewed 4 listings before contacting you" on the lead detail (US-531,
 * US-276), and what they have opened since (US-542). Renders nothing for a
 * lead with no visitor id (older leads, kiosk sign-ins, visitors without
 * storage), while loading, on a failed read, or when the visitor opened
 * nothing: absence here is not worth a placeholder.
 */
export function LeadViewedListings({ lead }: LeadViewedListingsProps) {
  const { before, after, isLoading, isError } = useLeadViewedListings(lead);
  const named = [before, after].flatMap((list) => list.slice(0, VIEWED_LISTINGS_SHOWN));
  const links = useListingPageLinks(lead.user_id, [...new Set(named.map((v) => v.listingId))]);
  const beforeHeadline = viewedListingsHeadline(before.length);
  const afterHeadline = laterListingsHeadline(after.length);
  if (isLoading || isError || (!beforeHeadline && !afterHeadline)) return null;

  return (
    <section className="space-y-2" aria-labelledby="lead-viewed-listings-heading">
      <h3
        id="lead-viewed-listings-heading"
        className="font-semibold text-sm text-muted-foreground uppercase tracking-wide"
      >
        Homes they looked at
      </h3>
      {beforeHeadline && (
        <>
          <p className="text-sm font-medium">{beforeHeadline}</p>
          <ViewedList items={before} links={links} />
        </>
      )}
      {afterHeadline && (
        <>
          <p className="text-sm font-medium">{afterHeadline}</p>
          <ViewedList items={after} links={links} />
        </>
      )}
      <p className="text-xs text-muted-foreground">
        From this visitor&apos;s browser only, so views on another device are not counted.
      </p>
    </section>
  );
}
