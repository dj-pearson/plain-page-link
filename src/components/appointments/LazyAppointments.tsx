/**
 * The appointments blocks, each in its own download. The dashboard, the client,
 * the lead and the deal all have weight budgets and none of them should fail
 * because this did.
 */
import { lazy, Suspense } from 'react';
import { LazyLoadErrorBoundary } from '@/components/LazyLoadErrorBoundary';
import type { AppointmentsSectionProps } from './AppointmentsSection';

const Section = lazy(() =>
  import('./AppointmentsSection').then((m) => ({ default: m.AppointmentsSection }))
);
const Today = lazy(() =>
  import('./TodaysAppointments').then((m) => ({ default: m.TodaysAppointments }))
);

export function AppointmentsFor(props: AppointmentsSectionProps) {
  return (
    <LazyLoadErrorBoundary fallback={null}>
      <Suspense fallback={null}>
        <Section {...props} />
      </Suspense>
    </LazyLoadErrorBoundary>
  );
}

export function AppointmentsToday() {
  return (
    <LazyLoadErrorBoundary fallback={null}>
      <Suspense fallback={null}>
        <Today />
      </Suspense>
    </LazyLoadErrorBoundary>
  );
}
