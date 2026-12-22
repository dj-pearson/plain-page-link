/** A list of appointments with what can be done about each (US-725). */
import { lazy, useState } from 'react';
import { Check, Pencil, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { LazyModal } from '@/components/profile/LazyModal';
import { Button } from '@/components/ui/button';
import {
  appointmentPerson,
  useAppointmentWrites,
  useAppointmentZone,
  type Appointment,
  type AppointmentStatus,
} from '@/hooks/useAppointments';
import { formatOpenHouseWhen } from '@/lib/openHouseSchedule';
import { appointmentKindLabel } from '../../../supabase/functions/_shared/appointments';
import { AppointmentCalendarMenu } from './AppointmentCalendarMenu';
import type { AppointmentFormDialogProps } from './AppointmentFormDialog';

const FormDialog = lazy(() =>
  import('./AppointmentFormDialog').then((m) => ({ default: m.AppointmentFormDialog }))
);

export function LazyAppointmentForm(props: AppointmentFormDialogProps) {
  return (
    <LazyModal onClose={props.onClose}>
      <FormDialog {...props} />
    </LazyModal>
  );
}

const STATUS_NOTES: Record<string, string> = {
  completed: 'Done',
  cancelled: 'Cancelled',
  no_show: 'They did not show up',
};

const SAVED: Record<AppointmentStatus, string> = {
  completed: 'Marked done',
  no_show: 'Marked as a no-show',
  cancelled: 'Appointment cancelled',
  scheduled: 'Back on your list',
};

export function AppointmentRows({
  appointments,
  showPerson = false,
  timeOnly = false,
}: {
  appointments: Appointment[];
  /** Say who it is with: not on that person's own page. */
  showPerson?: boolean;
  /** Leave the day out: the heading says it. */
  timeOnly?: boolean;
}) {
  const { timeZone } = useAppointmentZone();
  const { update } = useAppointmentWrites();
  const [editing, setEditing] = useState<Appointment | null>(null);

  const setStatus = async (appointment: Appointment, status: AppointmentStatus) => {
    try {
      await update.mutateAsync({ id: appointment.id, patch: { status } });
      toast.success(SAVED[status]);
    } catch {
      toast.error('That did not save. Please try again.');
    }
  };

  return (
    <>
      <ul className="divide-y divide-border">
        {appointments.map((a) => {
          const what = appointmentKindLabel(a.kind);
          const person = showPerson ? appointmentPerson(a) : null;
          const when = formatOpenHouseWhen(a.starts_at, a.ends_at, timeZone);
          const isSaving = update.isPending && update.variables.id === a.id;
          const isOpen = a.status === 'scheduled';
          const about = `${what}${person ? ` with ${person}` : ''}, ${when}`;
          return (
            <li
              key={a.id}
              className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 text-sm">
                <p className="mb-0 break-words font-medium text-foreground">
                  {what}
                  {person && ` with ${person}`}
                </p>
                <p className="mb-0 text-foreground">{timeOnly ? when.split(' · ')[1] : when}</p>
                {a.location && (
                  <p className="mb-0 break-words text-muted-foreground">{a.location}</p>
                )}
                {a.notes && (
                  <p className="mb-0 whitespace-pre-line break-words text-muted-foreground">
                    {a.notes}
                  </p>
                )}
                {!isOpen && (
                  <p className="mb-0 text-muted-foreground">{STATUS_NOTES[a.status] ?? ''}</p>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                {isOpen ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-[44px] gap-1.5 px-3"
                      disabled={isSaving}
                      aria-label={`Mark done: ${about}`}
                      onClick={() => void setStatus(a, 'completed')}
                    >
                      <Check className="h-4 w-4" aria-hidden="true" />
                      Done
                    </Button>
                    {new Date(a.starts_at).getTime() < Date.now() && (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-[44px] px-3"
                        disabled={isSaving}
                        aria-label={`Mark as a no-show: ${about}`}
                        onClick={() => void setStatus(a, 'no_show')}
                      >
                        No-show
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      className="min-h-[44px] gap-1.5 px-3"
                      aria-label={`Change or cancel: ${about}`}
                      onClick={() => setEditing(a)}
                    >
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                      Change
                    </Button>
                    <AppointmentCalendarMenu appointment={a} about={about} />
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-[44px] gap-1.5 px-3"
                    disabled={isSaving}
                    aria-label={`Put back on the list: ${about}`}
                    onClick={() => void setStatus(a, 'scheduled')}
                  >
                    <Undo2 className="h-4 w-4" aria-hidden="true" />
                    Undo
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {editing && <LazyAppointmentForm appointment={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
