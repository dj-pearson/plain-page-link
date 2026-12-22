/** Closed and lost deals, under the pipeline (US-707). Most visits are about the open ones. */
import { lazy, Suspense, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { LazyLoadErrorBoundary } from '@/components/LazyLoadErrorBoundary';
import { useMountOnFirstOpen } from '@/hooks/useMountOnFirstOpen';
import { cn } from '@/lib/utils';

const ClosedDealsList = lazy(() =>
  import('./ClosedDealsList').then((m) => ({ default: m.ClosedDealsList }))
);

interface ClosedDealsProps {
  startOpen?: boolean;
  /** The deal a link came here for (US-715). */
  dealId?: string | null;
}

export function ClosedDeals({ startOpen = false, dealId = null }: ClosedDealsProps) {
  const [isOpen, setIsOpen] = useState(startOpen);
  const { mounted } = useMountOnFirstOpen(isOpen);

  return (
    <section className="border-t border-border pt-2">
      <h2>
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls="closed-deals"
          onClick={() => setIsOpen(!isOpen)}
          className="flex min-h-[44px] items-center gap-2 rounded-md text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown
            className={cn('h-4 w-4 transition-transform', !isOpen && '-rotate-90')}
            aria-hidden="true"
          />
          Closed and lost deals
        </button>
      </h2>
      <div id="closed-deals" hidden={!isOpen}>
        {mounted && (
          <LazyLoadErrorBoundary>
            <Suspense
              fallback={
                <p role="status" className="py-2 text-sm text-muted-foreground">
                  Loading…
                </p>
              }
            >
              <ClosedDealsList dealId={dealId} />
            </Suspense>
          </LazyLoadErrorBoundary>
        )}
      </div>
    </section>
  );
}
