/** Times and wording for the agent's appointments (US-725). */
import { calendarDateInDays, parseCalendarDate } from '@/lib/localDate';
import { isoToWallTime, wallTimeToIso } from '@/lib/zonedTime';
import type { AppointmentKind } from '../../supabase/functions/_shared/appointments';

export interface AppointmentFormValues {
  kind: AppointmentKind;
  contactId: string;
  /** yyyy-MM-dd and HH:mm, where the agent is. */
  date: string;
  start: string;
  end: string;
  location: string;
  notes: string;
}

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const clock = (total: number) =>
  `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
const LAST_MINUTE = 23 * 60 + 59;

/** The next full hour today, or 10 tomorrow morning once it is evening. */
export function defaultAppointmentTimes(timeZone: string, now = new Date()) {
  const { date, time } = isoToWallTime(now.toISOString(), timeZone);
  const next = Math.floor(minutes(time) / 60) + 1;
  if (next > 19) {
    return { date: calendarDateInDays(1, parseCalendarDate(date)!), start: '10:00', end: '11:00' };
  }
  const start = Math.max(next, 8);
  return { date, start: clock(start * 60), end: clock((start + 1) * 60) };
}

/** The end that keeps the length the same when the start moves. */
export function movedEnd(oldStart: string, oldEnd: string, newStart: string): string {
  const length = minutes(oldEnd) - minutes(oldStart);
  if (!newStart || !(length > 0)) return oldEnd;
  return clock(Math.min(minutes(newStart) + length, LAST_MINUTE));
}

/** What is wrong with the times, or the instants to store. */
export function appointmentInstants(
  values: Pick<AppointmentFormValues, 'date' | 'start' | 'end'>,
  timeZone: string
): { error: string } | { starts_at: string; ends_at: string } {
  if (!parseCalendarDate(values.date)) return { error: 'Choose a date.' };
  if (!values.start) return { error: 'Choose a start time.' };
  if (!values.end) return { error: 'Choose an end time.' };
  if (values.end <= values.start) return { error: 'The end time must be after the start time.' };
  return {
    starts_at: wallTimeToIso(values.date, values.start, timeZone),
    ends_at: wallTimeToIso(values.date, values.end, timeZone),
  };
}

/** The first instant of today where the agent is. */
export function startOfAgentToday(timeZone: string, now = new Date()): string {
  return wallTimeToIso(isoToWallTime(now.toISOString(), timeZone).date, '00:00', timeZone);
}

export function isOnAgentToday(startsAt: string, timeZone: string, now = new Date()): boolean {
  return isoToWallTime(startsAt, timeZone).date === isoToWallTime(now.toISOString(), timeZone).date;
}
