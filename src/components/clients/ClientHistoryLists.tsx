/**
 * A client's enquiries and deals, each opening the real one (US-715). Nothing
 * is shown for a client who has neither, as one typed in by hand.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import {
  useClientDeals,
  useClientEnquiries,
  type ClientDeal,
  type ClientEnquiry,
} from '@/hooks/useClientHistory';
import { formatDate } from '@/lib/dateFormat';
import { dealPath } from '@/lib/dealPath';
import { dealStageLabel } from '@/lib/deals';
import { leadStatusLabel } from '@/lib/leadStatus';
import { parseCalendarDate } from '@/lib/localDate';

const ENQUIRY_LABEL: Record<string, string> = {
  buyer: 'Looking to buy',
  seller: 'Looking to sell',
  valuation: 'Asked for a home value',
  contact: 'Sent a message',
  open_house: 'Signed in at an open house',
};

const day = (iso: string | null) => (iso ? formatDate(new Date(iso), 'MMM d, yyyy') : null);

function dealProgress(deal: ClientDeal): string {
  if (deal.status === 'lost') return 'Lost';
  if (deal.status !== 'won') return dealStageLabel(deal.side, deal.stage);
  const closed = deal.actual_close_date ? parseCalendarDate(deal.actual_close_date) : null;
  return closed ? `Closed ${formatDate(closed, 'MMM d, yyyy')}` : 'Closed';
}

export function ClientHistoryLists({
  contact,
}: {
  contact: { id: string; lead_id: string | null };
}) {
  const enquiries = useClientEnquiries(contact.id, contact.lead_id);
  const deals = useClientDeals(contact.id);

  return (
    <>
      <HistoryList
        title="Enquiries"
        query={enquiries}
        failed="This client's enquiries did not load."
        row={(e: ClientEnquiry) => ({
          id: e.id,
          to: `/dashboard/leads?lead=${encodeURIComponent(e.id)}`,
          name: ENQUIRY_LABEL[e.lead_type] ?? e.lead_type,
          details: [e.property_address, day(e.created_at), leadStatusLabel(e.status)],
        })}
      />
      <HistoryList
        title="Deals"
        query={deals}
        failed="This client's deals did not load."
        row={(d: ClientDeal) => ({
          id: d.id,
          to: dealPath(d),
          name: d.side === 'sell' ? 'Selling' : 'Buying',
          details: [d.property_address, dealProgress(d)],
        })}
      />
    </>
  );
}

interface HistoryRow {
  id: string;
  to: string;
  name: string;
  details: ReactNode[];
}

function HistoryList<T>({
  title,
  query,
  failed,
  row,
}: {
  title: string;
  query: { data?: T[]; isError: boolean; refetch(): unknown };
  failed: string;
  row(item: T): HistoryRow;
}) {
  if (query.isError) {
    return (
      <SectionLoadError
        message={failed}
        onRetry={() => void query.refetch()}
        retryLabel={`Retry loading ${title.toLowerCase()}`}
      />
    );
  }
  if (!query.data?.length) return null;
  const headingId = `client-${title.toLowerCase()}`;
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h3 id={headingId} className="text-sm font-semibold text-foreground">
        {title}
      </h3>
      <ul className="divide-y divide-border rounded-xl border border-border">
        {query.data.map(row).map(({ id, to, name, details }) => (
          <li key={id}>
            <Link
              to={to}
              className="flex min-h-[44px] items-center gap-3 rounded-xl px-4 py-2 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="min-w-0 flex-1 break-words">
                <span className="block font-medium text-foreground">{name}</span>
                <span className="block text-muted-foreground">
                  {details.filter(Boolean).join(' · ')}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
