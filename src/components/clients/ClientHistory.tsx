/**
 * Where a client's enquiries and deals go on their record (US-715). The lists
 * load after it: they bring the deal stages with them, and a client opens to be
 * read or phoned first.
 */
import { lazy, Suspense } from 'react';
import { LazyLoadErrorBoundary } from '@/components/LazyLoadErrorBoundary';

const ClientHistoryLists = lazy(() =>
  import('./ClientHistoryLists').then((m) => ({ default: m.ClientHistoryLists }))
);

export function ClientHistory({ contact }: { contact: { id: string; lead_id: string | null } }) {
  return (
    <LazyLoadErrorBoundary
      fallback={
        <p role="alert" className="text-sm text-muted-foreground">
          Their enquiries and deals did not load. Close this and open it again.
        </p>
      }
    >
      <Suspense fallback={null}>
        <ClientHistoryLists contact={contact} />
      </Suspense>
    </LazyLoadErrorBoundary>
  );
}
