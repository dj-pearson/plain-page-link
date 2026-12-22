/**
 * "Today" and due dates in the agent's own time zone (US-549).
 *
 * A follow-up's due date is read by the morning email job, which works out
 * "due today" in profiles.timezone. The dashboard used the device's clock, so
 * for an agent whose laptop is in another zone (travelling, or never changed)
 * a task due today here could be tomorrow's in the email. The saved zone wins;
 * with none saved (`timeZone` null) it is the device's, as before.
 */
import {
  calendarDateInDays,
  endOfCalendarDay,
  parseCalendarDate,
  taskDueAt,
} from '@/lib/localDate';
import { isoToWallTime, wallTimeToIso } from '@/lib/zonedTime';

/** The last instant of `day` in the zone, or null when it is not a date. */
function endOfAgentDay(day: string, timeZone: string | null): Date | null {
  const date = parseCalendarDate(day);
  if (!timeZone || !date) return endOfCalendarDay(day);
  const nextMidnight = wallTimeToIso(calendarDateInDays(1, date), '00:00', timeZone);
  return new Date(Date.parse(nextMidnight) - 1);
}

/** The date `days` from today where the agent is, `YYYY-MM-DD`: a date input's prefill. */
export function agentDateInDays(
  days: number,
  timeZone: string | null,
  now: Date = new Date()
): string {
  const today = timeZone && parseCalendarDate(isoToWallTime(now.toISOString(), timeZone).date);
  return calendarDateInDays(days, today || now);
}

/**
 * The end of a picked due day where the agent is, as the instant to store; the
 * same instant the morning email calls the end of that day
 * (scheduled-maintenance/digests.ts, editionWindows).
 */
export function agentDueDateToIso(value: string, timeZone: string | null): string | null {
  return endOfAgentDay(value, timeZone)?.toISOString() ?? null;
}

/** Tasks due at or before this are due today or overdue. */
export function endOfAgentToday(timeZone: string | null, now: Date = new Date()): string {
  return agentDueDateToIso(agentDateInDays(0, timeZone, now), timeZone) as string;
}

/** When a stored due date falls due; a bare calendar day ends where the agent is. */
export function agentTaskDueAt(
  stored: string | null | undefined,
  timeZone: string | null
): Date | null {
  return taskDueAt(stored, (day) => endOfAgentDay(day, timeZone));
}

/**
 * The calendar day an instant falls on where the agent is, for formatDate. The
 * end of a day in Los Angeles is already the next day in Tokyo, so formatting
 * the instant itself names the wrong one on a device set there (US-740).
 */
export function agentDay(at: Date, timeZone: string | null): Date {
  return (timeZone && parseCalendarDate(isoToWallTime(at.toISOString(), timeZone).date)) || at;
}

/**
 * An instant's date and time where the agent is, for formatDate, which reads a
 * Date by this device's clock. For showing only: it is another instant. (The
 * hour this device's clocks skip in spring reads as the next one.)
 */
export function agentClock(iso: string, timeZone: string | null): Date {
  if (!timeZone) return new Date(iso);
  const { date, time } = isoToWallTime(iso, timeZone);
  return new Date(`${date}T${time}:00`);
}
