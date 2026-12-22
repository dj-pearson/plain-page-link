/**
 * "Today" and due dates in the agent's own time zone (US-549).
 *
 * A follow-up's due date is read by the morning email job, which works out
 * "due today" in profiles.timezone. The dashboard used the device's clock, so
 * for an agent whose laptop is in another zone (travelling, or never changed)
 * a task due today here could be tomorrow's in the email. The saved zone wins;
 * with none saved (`timeZone` null) it is the device's, as before.
 */
import { calendarDateInDays, dueDateToIso, taskDueAt } from '@/lib/localDate';
import { isoToWallTime, wallTimeToIso } from '@/lib/openHouseSchedule';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The date `days` from today where the agent is, `YYYY-MM-DD`: a date input's prefill. */
export function agentDateInDays(
  days: number,
  timeZone: string | null,
  now: Date = new Date()
): string {
  if (!timeZone) return calendarDateInDays(days, now);
  return addDays(isoToWallTime(now.toISOString(), timeZone).date, days);
}

/**
 * The end of a picked due day where the agent is, as the instant to store; the
 * same instant the morning email calls the end of that day
 * (scheduled-maintenance/digests.ts, editionWindows).
 */
export function agentDueDateToIso(value: string, timeZone: string | null): string | null {
  if (!timeZone) return dueDateToIso(value);
  if (!DAY.test(value) || addDays(value, 0) !== value) return null;
  const nextMidnight = Date.parse(wallTimeToIso(addDays(value, 1), '00:00', timeZone));
  return new Date(nextMidnight - 1).toISOString();
}

/** Tasks due at or before this are due today or overdue. */
export function endOfAgentToday(timeZone: string | null, now: Date = new Date()): string {
  return agentDueDateToIso(agentDateInDays(0, timeZone, now), timeZone) as string;
}

/**
 * When a stored due date falls due. An exact UTC midnight is a bare calendar
 * day from before US-240 (see taskDueAt); it ends where the agent is.
 */
export function agentTaskDueAt(
  stored: string | null | undefined,
  timeZone: string | null
): Date | null {
  const day =
    timeZone && /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?(?:Z|\+00(?::?00)?)$/.exec(stored ?? '');
  const ends = day ? agentDueDateToIso(day[1], timeZone) : null;
  return ends ? new Date(ends) : taskDueAt(stored);
}
