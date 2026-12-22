/**
 * The list under "Closed and lost deals" (US-707), with the dialogs it opens.
 * Loaded when the list is: most visits to the pipeline never open it.
 */
import { lazy, useCallback, useState } from 'react';
import { Button } from '@/components/ui/button';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { LazyModal } from '@/components/profile/LazyModal';
import { dealClientName, type Deal } from '@/hooks/useDeals';
import { CLOSED_DEALS_LIMIT, useClosedDeals } from '@/hooks/useClosedDeals';
import { formatDate } from '@/lib/dateFormat';
import { formatPrice } from '@/lib/format';
import { parseCalendarDate } from '@/lib/localDate';

const CloseDealDialog = lazy(() =>
  import('./CloseDealDialog').then((m) => ({ default: m.CloseDealDialog }))
);
const ReopenDealDialog = lazy(() =>
  import('./ReopenDealDialog').then((m) => ({ default: m.ReopenDealDialog }))
);

function outcome(deal: Deal): string {
  if (deal.status === 'lost') return `Lost: ${deal.lost_reason}`;
  const closed = deal.actual_close_date ? parseCalendarDate(deal.actual_close_date) : null;
  return [
    deal.side === 'buy' ? 'Bought' : 'Sold',
    closed && formatDate(closed, 'MMM d, yyyy'),
    deal.final_price !== null && `for ${formatPrice(deal.final_price)}`,
  ]
    .filter(Boolean)
    .join(' ');
}

export function ClosedDealsList({ dealId = null }: { dealId?: string | null }) {
  const [action, setAction] = useState<{ kind: 'correct' | 'reopen'; deal: Deal } | null>(null);
  const { data: deals, isError, refetch } = useClosedDeals();
  const close = () => setAction(null);
  // Runs once, when the row a link asked for is drawn.
  const showRow = useCallback((row: HTMLLIElement | null) => {
    row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
  }, []);

  return (
    <>
      {isError ? (
        <SectionLoadError
          message="Your closed deals did not load."
          onRetry={() => void refetch()}
        />
      ) : !deals ? (
        <p role="status" className="py-2 text-sm text-muted-foreground">
          Loading…
        </p>
      ) : deals.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">
          None yet. Open a deal and choose Mark closed or Mark lost when it ends.
        </p>
      ) : (
        <>
          <ul className="divide-y divide-border">
            {deals.map((deal) => {
              const name = dealClientName(deal);
              return (
                <li
                  key={deal.id}
                  {...(deal.id === dealId && { ref: showRow, tabIndex: -1 })}
                  className="flex flex-col gap-2 rounded-md py-3 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 text-sm">
                    <p className="break-words font-medium text-foreground">{name}</p>
                    {deal.property_address && (
                      <p className="break-words text-muted-foreground">{deal.property_address}</p>
                    )}
                    <p className="break-words text-foreground">{outcome(deal)}</p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    {deal.status === 'won' && (
                      <Button
                        variant="outline"
                        className="min-h-[44px]"
                        aria-label={`Correct details of the deal with ${name}`}
                        onClick={() => setAction({ kind: 'correct', deal })}
                      >
                        Correct details
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      className="min-h-[44px]"
                      aria-label={`Reopen the deal with ${name}`}
                      onClick={() => setAction({ kind: 'reopen', deal })}
                    >
                      Reopen
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
          {deals.length === CLOSED_DEALS_LIMIT && (
            <p className="py-2 text-sm text-muted-foreground">
              Showing the latest {CLOSED_DEALS_LIMIT}.
            </p>
          )}
        </>
      )}
      {action && (
        <LazyModal onClose={close}>
          {action.kind === 'correct' ? (
            <CloseDealDialog deal={action.deal} onClose={close} onDone={close} />
          ) : (
            <ReopenDealDialog deal={action.deal} onClose={close} />
          )}
        </LazyModal>
      )}
    </>
  );
}
