/**
 * Put one appointment on the agent's own calendar (US-726). The private notes
 * stay out of it: a calendar is often shared with an office or a family.
 */
import { CalendarPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { appointmentPerson, type Appointment } from '@/hooks/useAppointments';
import { downloadIcs, googleCalendarUrl } from '@/lib/openHouseCalendar';
import { appointmentEvent } from '../../../supabase/functions/_shared/appointments';

export function AppointmentCalendarMenu({
  appointment,
  about,
}: {
  appointment: Appointment;
  /** Which one, for a screen reader. */
  about: string;
}) {
  const event = appointmentEvent(appointment, appointmentPerson(appointment));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          className="min-h-[44px] gap-1.5 px-3"
          aria-label={`Add to calendar: ${about}`}
        >
          <CalendarPlus className="h-4 w-4" aria-hidden="true" />
          Calendar
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-[17rem]">
        <DropdownMenuItem
          className="min-h-[44px]"
          onSelect={() => downloadIcs(event, `appointment-${appointment.id.slice(0, 8)}.ics`)}
        >
          Apple, Outlook or other (.ics)
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-[44px]" asChild>
          <a href={googleCalendarUrl(event)} target="_blank" rel="noopener noreferrer">
            Google Calendar
          </a>
        </DropdownMenuItem>
        <p className="mb-0 px-2 py-1.5 text-sm text-muted-foreground">
          If you change the appointment, open the .ics file again and the entry moves. Google
          Calendar adds a second one, so change it there instead.
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
