/**
 * Today's appointments on the dashboard (US-725), in the agent's time zone,
 * with a button to add one. Loaded lazily by Overview.
 */
import { useState } from 'react';
import { CalendarPlus } from 'lucide-react';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { appointmentPerson, useAppointments, useAppointmentZone } from '@/hooks/useAppointments';
import { isOnAgentToday } from '@/lib/appointments';
import { formatOpenHouseWhen } from '@/lib/openHouseSchedule';
import { appointmentKindLabel } from '../../../supabase/functions/_shared/appointments';
import { AppointmentRows, LazyAppointmentForm } from './AppointmentRows';

export function TodaysAppointments() {
  const { data, isError, refetch } = useAppointments('from_today');
  const { timeZone } = useAppointmentZone();
  const [adding, setAdding] = useState(false);

  // Still loading, or a database without appointments.
  if (!data && !isError) return null;

  const today = (data ?? []).filter((a) => isOnAgentToday(a.starts_at, timeZone));
  const next = (data ?? []).find((a) => a.status === 'scheduled' && !today.includes(a));
  const nextPerson = next && appointmentPerson(next);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-3">
        <CardTitle className="text-base sm:text-lg">Today&apos;s appointments</CardTitle>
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
      </CardHeader>
      <CardContent className="space-y-2">
        {isError && !data ? (
          <SectionLoadError
            message="Your appointments did not load."
            onRetry={() => void refetch()}
            retryLabel="Retry loading your appointments"
          />
        ) : today.length > 0 ? (
          <AppointmentRows appointments={today} showPerson timeOnly />
        ) : (
          <p className="mb-0 text-sm text-foreground">Nothing booked today.</p>
        )}
        {next && (
          <p className="mb-0 break-words text-sm text-muted-foreground">
            Next: {appointmentKindLabel(next.kind)}
            {nextPerson && ` with ${nextPerson}`},{' '}
            {formatOpenHouseWhen(next.starts_at, next.ends_at, timeZone)}
          </p>
        )}
      </CardContent>
      {adding && <LazyAppointmentForm preset={{}} onClose={() => setAdding(false)} />}
    </Card>
  );
}
