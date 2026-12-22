/**
 * A client's enquiries and deals, each opening the real one (US-715). Nothing
 * is shown for a client who has neither, as one typed in by hand.
 */
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Unlink } from 'lucide-react';
import { toast } from 'sonner';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  useClientDeals,
  useClientEnquiries,
  useUnlinkEnquiry,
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

const enquiryName = (e: ClientEnquiry) => ENQUIRY_LABEL[e.lead_type] ?? e.lead_type;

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
  const unlink = useUnlinkEnquiry(contact.id);
  const [unlinking, setUnlinking] = useState<ClientEnquiry | null>(null);

  const confirmUnlink = async () => {
    if (!unlinking) return;
    try {
      await unlink.mutateAsync(unlinking.id);
      toast.success('Enquiry unlinked', { description: 'It is still in your leads.' });
    } catch {
      toast.error('The enquiry was not unlinked. Please try again.');
    }
  };

  return (
    <>
      <HistoryList
        title="Enquiries"
        query={enquiries}
        failed="This client's enquiries did not load."
        row={(e: ClientEnquiry) => ({
          id: e.id,
          to: `/dashboard/leads?lead=${encodeURIComponent(e.id)}`,
          name: enquiryName(e),
          details: [e.property_address, day(e.created_at), leadStatusLabel(e.status)],
          action: (
            <Button
              variant="ghost"
              size="icon"
              className="mr-1 h-11 w-11 shrink-0 text-muted-foreground"
              aria-label={`Unlink enquiry: ${[enquiryName(e), day(e.created_at)].filter(Boolean).join(', ')}`}
              disabled={unlink.isPending}
              onClick={() => setUnlinking(e)}
            >
              <Unlink className="h-4 w-4" aria-hidden="true" />
            </Button>
          ),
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
      <AlertDialog open={!!unlinking} onOpenChange={(open) => !open && setUnlinking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unlink this enquiry?</AlertDialogTitle>
            <AlertDialogDescription>
              Do this when the enquiry is from someone else. It stays in your leads, where you can
              add it to the right client. Calls, messages and appointments on it no longer count for
              this client. Deals are not changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it linked</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmUnlink()}>Unlink</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

interface HistoryRow {
  id: string;
  to: string;
  name: string;
  details: ReactNode[];
  action?: ReactNode;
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
        {query.data.map(row).map(({ id, to, name, details, action }) => (
          <li key={id} className="flex items-center">
            <Link
              to={to}
              className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 rounded-xl px-4 py-2 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="min-w-0 flex-1 break-words">
                <span className="block font-medium text-foreground">{name}</span>
                <span className="block text-muted-foreground">
                  {details.filter(Boolean).join(' · ')}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Link>
            {action}
          </li>
        ))}
      </ul>
    </section>
  );
}
