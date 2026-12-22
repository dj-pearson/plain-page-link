/**
 * The appointments with one client or lead, or on one deal (US-725), with a
 * button to add another. Nothing at all while the database has no such table.
 */
import { useId, useState } from 'react';
import { CalendarPlus } from 'lucide-react';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { Button } from '@/components/ui/button';
import { useAppointments, type AppointmentScope } from '@/hooks/useAppointments';
import type { AppointmentPreset } from './AppointmentFormDialog';
import { AppointmentRows, LazyAppointmentForm } from './AppointmentRows';

const PAST_SHOWN = 3;

export interface AppointmentsSectionProps {
  scope: AppointmentScope;
  preset: AppointmentPreset;
}

export function AppointmentsSection({ scope, preset }: AppointmentsSectionProps) {
  const id = useId();
  const { data, isError, refetch } = useAppointments(scope);
  const [adding, setAdding] = useState(false);
  const [showAll, setShowAll] = useState(false);

  if (!data && !isError) return null;

  // Still to do first, soonest at the top; then what has been, latest first.
  const open = (data ?? []).filter((a) => a.status === 'scheduled').reverse();
  const past = (data ?? []).filter((a) => a.status !== 'scheduled');
  const shownPast = showAll ? past : past.slice(0, PAST_SHOWN);

  return (
    <section aria-labelledby={id} className="space-y-1">
      <div className="flex items-center justify-between gap-3">
        <h3 id={id} className="text-sm font-semibold text-foreground">
          Appointments
        </h3>
        {data && (
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px]"
            onClick={() => setAdding(true)}
          >
            <CalendarPlus className="mr-2 h-4 w-4" aria-hidden="true" />
            Add appointment
          </Button>
        )}
      </div>
      {isError && !data ? (
        <SectionLoadError
          message="The appointments did not load."
          onRetry={() => void refetch()}
          retryLabel="Retry loading appointments"
        />
      ) : (
        <AppointmentRows appointments={[...open, ...shownPast]} />
      )}
      {past.length > shownPast.length && (
        <Button
          type="button"
          variant="ghost"
          className="min-h-[44px] px-3"
          onClick={() => setShowAll(true)}
        >
          Show {past.length - shownPast.length} earlier
        </Button>
      )}
      {adding && <LazyAppointmentForm preset={preset} onClose={() => setAdding(false)} />}
    </section>
  );
}
