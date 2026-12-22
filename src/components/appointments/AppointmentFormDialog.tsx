/**
 * Add, change or cancel one appointment (US-725). Loaded when first opened.
 *
 * Dates and times are typed as the agent's own clock reads and stored as
 * instants, like open houses.
 */
import { useId, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import LoadingSpinner from '@/components/ui/LoadingSpinner';
import { Textarea } from '@/components/ui/textarea';
import { ClientPicker } from '@/components/deals/ClientPicker';
import {
  appointmentPerson,
  useAppointmentWrites,
  useAppointmentZone,
  type Appointment,
} from '@/hooks/useAppointments';
import { emailAppointment, type AppointmentPerson } from '@/hooks/useAppointmentEmail';
import { contactName, useContacts } from '@/hooks/useContacts';
import { supabase } from '@/integrations/supabase/client';
import {
  appointmentInstants,
  defaultAppointmentTimes,
  movedEnd,
  type AppointmentFormValues,
} from '@/lib/appointments';
import { timeZoneLabel } from '@/lib/timeZone';
import { isoToWallTime } from '@/lib/zonedTime';
import { AppointmentEmailTick } from './AppointmentEmailTick';
import {
  APPOINTMENT_KINDS,
  type AppointmentKind,
} from '../../../supabase/functions/_shared/appointments';

/** What a new appointment starts from, depending on where it was opened. */
export interface AppointmentPreset {
  kind?: AppointmentKind;
  contactId?: string | null;
  leadId?: string;
  dealId?: string;
  listingId?: string | null;
  location?: string | null;
  /** Who it is with, when that is already settled. */
  personName?: string;
}

export interface AppointmentFormDialogProps {
  /** The one to change; without it, a new one. */
  appointment?: Appointment;
  preset?: AppointmentPreset;
  onClose(): void;
}

export function AppointmentFormDialog(props: AppointmentFormDialogProps) {
  const { timeZone, isSaved, isLoading } = useAppointmentZone();
  const { appointment, preset } = props;
  const person = appointment ? appointmentPerson(appointment) : (preset?.personName ?? null);

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent className="overflow-y-auto sm:max-w-lg">
        <DialogHeader className="text-left">
          <DialogTitle>{appointment ? 'Change appointment' : 'Add an appointment'}</DialogTitle>
          <DialogDescription>
            {person ? `With ${person}. ` : ''}Only you see this, unless you email it.
          </DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <div className="flex justify-center py-8">
            <LoadingSpinner />
          </div>
        ) : (
          <AppointmentForm {...props} timeZone={timeZone} zoneIsSaved={isSaved} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function initialValues(
  { appointment, preset }: AppointmentFormDialogProps,
  timeZone: string
): AppointmentFormValues {
  if (appointment) {
    const start = isoToWallTime(appointment.starts_at, timeZone);
    return {
      kind: appointment.kind as AppointmentKind,
      contactId: appointment.contact_id ?? '',
      date: start.date,
      start: start.time,
      end: isoToWallTime(appointment.ends_at, timeZone).time,
      location: appointment.location ?? '',
      notes: appointment.notes ?? '',
    };
  }
  return {
    kind: preset?.kind ?? 'showing',
    contactId: preset?.contactId ?? '',
    ...defaultAppointmentTimes(timeZone),
    location: preset?.location ?? '',
    notes: '',
  };
}

/** The address of the listing it is about, to start the place from. */
function useListingAddress(listingId: string | null | undefined) {
  return useQuery({
    queryKey: ['appointment-listing', listingId],
    enabled: !!listingId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('listings')
        .select('address, city')
        .eq('id', listingId!)
        .maybeSingle();
      if (error) throw error;
      return data ? [data.address, data.city].filter(Boolean).join(', ') : null;
    },
  }).data;
}

function AppointmentForm({
  timeZone,
  zoneIsSaved,
  ...props
}: AppointmentFormDialogProps & { timeZone: string; zoneIsSaved: boolean }) {
  const { appointment, preset, onClose } = props;
  const id = useId();
  const { create, update } = useAppointmentWrites();
  const { contacts } = useContacts();
  const [values, setValues] = useState(() => initialValues(props, timeZone));
  const [placeTouched, setPlaceTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [emailing, setEmailing] = useState(false);
  const [sending, setSending] = useState(false);
  const isSaving = create.isPending || update.isPending || sending;

  const wantsAddress = !appointment && !preset?.location;
  const listingAddress = useListingAddress(wantsAddress ? preset?.listingId : null);
  const location = placeTouched ? values.location : values.location || (listingAddress ?? '');

  const set = (patch: Partial<AppointmentFormValues>) => setValues((v) => ({ ...v, ...patch }));
  // A lead or client it was opened from is not changed here.
  const canChoosePerson = appointment
    ? !appointment.lead_id && !appointment.deal_id
    : !preset?.personName;

  const leadId = appointment ? appointment.lead_id : preset?.leadId;
  const chosen = contacts.find((c) => c.id === values.contactId);
  const personName =
    (chosen && contactName(chosen)) ||
    (appointment ? appointmentPerson(appointment) : preset?.personName) ||
    'them';
  const emailTo: AppointmentPerson | null = values.contactId
    ? { contact_id: values.contactId }
    : leadId
      ? { lead_id: leadId }
      : null;
  const typed = appointmentInstants(values, timeZone);
  const isOver = 'ends_at' in typed && new Date(typed.ends_at).getTime() <= Date.now();

  const wasOver = !!appointment && new Date(appointment.ends_at).getTime() <= Date.now();

  /** After the save, which stands whatever the email does. */
  const finish = async (saved: string, id: string, canEmail: boolean) => {
    if (emailing && emailTo && canEmail) {
      setSending(true);
      const { ok, message } = await emailAppointment(id, personName);
      if (ok) toast.success(`${saved}. ${message}`);
      else toast.warning(`${saved}. ${message}`, { duration: 10_000 });
    } else {
      toast.success(saved);
    }
    onClose();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const when = appointmentInstants(values, timeZone);
    if ('error' in when) {
      setError(when.error);
      return;
    }
    setError(null);
    const input = {
      kind: values.kind,
      ...when,
      location: location.trim() || null,
      notes: values.notes.trim() || null,
    };
    let savedId: string;
    try {
      if (appointment) {
        savedId = appointment.id;
        await update.mutateAsync({
          id: savedId,
          patch: canChoosePerson ? { ...input, contact_id: values.contactId || null } : input,
        });
      } else {
        savedId = await create.mutateAsync({
          ...input,
          contact_id: values.contactId || null,
          lead_id: preset?.leadId ?? null,
          deal_id: preset?.dealId ?? null,
          listing_id: preset?.listingId ?? null,
        });
      }
    } catch {
      setError('This did not save. Check your connection and try again.');
      return;
    }
    await finish(appointment ? 'Appointment changed' : 'Appointment added', savedId, !isOver);
  };

  const cancelIt = async () => {
    if (!appointment) return;
    try {
      await update.mutateAsync({ id: appointment.id, patch: { status: 'cancelled' } });
    } catch {
      setError('This was not cancelled. Check your connection and try again.');
      return;
    }
    await finish('Appointment cancelled', appointment.id, !wasOver);
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-kind`}>What is it?</Label>
        <select
          id={`${id}-kind`}
          value={values.kind}
          onChange={(e) => set({ kind: e.target.value as AppointmentKind })}
          className="h-11 w-full rounded-md border border-input bg-background px-3 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm"
        >
          {Object.entries(APPOINTMENT_KINDS).map(([kind, label]) => (
            <option key={kind} value={kind}>
              {kind === 'other' ? 'Something else' : label}
            </option>
          ))}
        </select>
      </div>

      {canChoosePerson && contacts.length > 0 && (
        <ClientPicker
          label="Who with? (optional)"
          value={values.contactId}
          onChange={(contactId) => {
            set({ contactId });
            // Ticked for somebody else.
            setEmailing(false);
          }}
        />
      )}

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <div className="col-span-2 space-y-1.5 sm:col-span-1">
          <Label htmlFor={`${id}-date`}>Date</Label>
          <Input
            id={`${id}-date`}
            type="date"
            className="min-h-[44px]"
            value={values.date}
            aria-describedby={`${id}-zone`}
            onChange={(e) => set({ date: e.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-start`}>Starts</Label>
          <Input
            id={`${id}-start`}
            type="time"
            className="min-h-[44px]"
            value={values.start}
            aria-describedby={`${id}-zone`}
            onChange={(e) =>
              set({
                start: e.target.value,
                end: movedEnd(values.start, values.end, e.target.value),
              })
            }
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-end`}>Ends</Label>
          <Input
            id={`${id}-end`}
            type="time"
            className="min-h-[44px]"
            value={values.end}
            onChange={(e) => set({ end: e.target.value })}
          />
        </div>
      </div>
      <p id={`${id}-zone`} className="text-sm text-muted-foreground">
        {zoneIsSaved
          ? `Times are in ${timeZoneLabel(timeZone)}.`
          : `Times are in this device's time zone, ${timeZoneLabel(timeZone)}.`}
      </p>

      <div className="space-y-1.5">
        <Label htmlFor={`${id}-place`}>Where</Label>
        <Input
          id={`${id}-place`}
          className="min-h-[44px]"
          maxLength={300}
          placeholder="Address, or a video link"
          value={location}
          onChange={(e) => {
            setPlaceTouched(true);
            set({ location: e.target.value });
          }}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`${id}-notes`}>Private notes</Label>
        <Textarea
          id={`${id}-notes`}
          rows={2}
          maxLength={2000}
          placeholder="Lockbox code, gate code, what to bring"
          value={values.notes}
          onChange={(e) => set({ notes: e.target.value })}
        />
      </div>

      {emailTo && !confirmingCancel && (
        <AppointmentEmailTick
          person={emailTo}
          name={personName}
          isOver={isOver}
          checked={emailing}
          onChange={setEmailing}
        />
      )}

      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}

      {confirmingCancel ? (
        <div className="space-y-3 border-t border-border pt-4">
          <p className="text-sm text-foreground">Cancel this appointment?</p>
          {emailTo && (
            <AppointmentEmailTick
              person={emailTo}
              name={personName}
              isOver={wasOver}
              isCancelling
              checked={emailing}
              onChange={setEmailing}
            />
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              onClick={() => {
                setConfirmingCancel(false);
                setEmailing(false);
              }}
            >
              Keep it
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-[44px]"
              disabled={isSaving}
              onClick={() => void cancelIt()}
            >
              Yes, cancel it
            </Button>
          </div>
        </div>
      ) : (
        <DialogFooter className="gap-2 sm:space-x-0">
          {appointment?.status === 'scheduled' && (
            <Button
              type="button"
              variant="ghost"
              className="min-h-[44px] text-red-700 hover:bg-red-50 sm:mr-auto"
              onClick={() => {
                setConfirmingCancel(true);
                setEmailing(false);
              }}
            >
              Cancel appointment
            </Button>
          )}
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>
            Close
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={isSaving}>
            {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            {appointment ? 'Save changes' : 'Add appointment'}
          </Button>
        </DialogFooter>
      )}
    </form>
  );
}
