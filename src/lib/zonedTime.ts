/**
 * Wall-clock time in an IANA zone to and from an instant, using only Intl.
 *
 * Moved out of openHouseSchedule.ts (US-549) so a follow-up's due date can use
 * it without downloading the open-house wording with it.
 */
import { detectBrowserTimeZone } from '@/lib/timeZone';

interface WallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    formatterCache.set(timeZone, f);
  }
  return f;
}

/** The wall-clock fields of `at` as seen in `timeZone`. */
export function wallParts(at: Date, timeZone: string): WallParts {
  const parts = formatterFor(timeZone).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    // Some engines still print midnight as 24 under h23.
    hour: get('hour') % 24,
    minute: get('minute'),
  };
}

/** Milliseconds `timeZone` is ahead of UTC at `at`. */
function offsetMs(at: Date, timeZone: string): number {
  const p = wallParts(at, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  // Drop seconds/ms from `at` so they do not leak into the offset.
  const floored = Math.floor(at.getTime() / 60000) * 60000;
  return asUtc - floored;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * "2026-11-14" + "13:00" in "America/Chicago" → the ISO instant.
 *
 * A time skipped by a spring-forward gap moves forward by the gap (2:30 on
 * the night clocks jump from 2:00 to 3:00 becomes 3:30); a time repeated by a
 * fall-back resolves to its first occurrence.
 */
export function wallTimeToIso(date: string, time: string, timeZone: string): string {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  // Two passes settle every zone, including across a DST change between the
  // guess and the answer.
  const first = guess - offsetMs(new Date(guess), timeZone);
  const second = guess - offsetMs(new Date(first), timeZone);
  const shows = (at: number) => {
    const p = wallParts(new Date(at), timeZone);
    return p.year === y && p.month === mo && p.day === d && p.hour === h && p.minute === mi;
  };
  // Either pass can be the right one: in a zone behind UTC, a valid time on
  // the spring-forward day whose naive UTC guess falls before the transition
  // is answered by the second pass, not the first. Keep whichever reads back
  // as the asked wall time. An hour earlier is also tried, so a time repeated
  // by a fall-back resolves to its first occurrence.
  const hour = 60 * 60 * 1000;
  const matches = [first, second, first - hour, second - hour].filter(shows);
  if (matches.length > 0) return new Date(Math.min(...matches)).toISOString();
  // Spring-forward gap: no instant shows the asked wall time; the later
  // candidate is the asked time moved forward by the gap.
  return new Date(Math.max(first, second)).toISOString();
}

/** An ISO instant → its date ("yyyy-MM-dd") and time ("HH:mm") in `timeZone`. */
export function isoToWallTime(iso: string, timeZone: string): { date: string; time: string } {
  const p = wallParts(new Date(iso), timeZone);
  return {
    date: `${p.year}-${pad(p.month)}-${pad(p.day)}`,
    time: `${pad(p.hour)}:${pad(p.minute)}`,
  };
}

/**
 * True when the times should carry the zone's name: the visitor's clock reads
 * differently from the agent's at that instant, so "1:00 PM" alone would be
 * read as the visitor's 1:00 PM.
 */
export function needsZoneLabel(
  timeZone: string,
  at: Date,
  viewerZone: string | null = detectBrowserTimeZone()
): boolean {
  if (!viewerZone || viewerZone === timeZone) return false;
  return offsetMs(at, timeZone) !== offsetMs(at, viewerZone);
}
