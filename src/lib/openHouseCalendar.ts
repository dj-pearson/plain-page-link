/** "Add to calendar" in the browser; the entries are built in _shared/calendar.ts. */
import { buildIcs, type CalendarEvent } from '../../supabase/functions/_shared/calendar';

export {
  buildIcs,
  escapeIcsText,
  googleCalendarUrl,
  type CalendarEvent,
} from '../../supabase/functions/_shared/calendar';

/** Triggers a download of the .ics file in the browser. */
export function downloadIcs(event: CalendarEvent, filename = 'open-house.ics'): void {
  const blob = new Blob([buildIcs(event)], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
