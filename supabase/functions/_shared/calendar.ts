/**
 * Calendar entries: an .ics file (Apple Calendar, Outlook, most phones) and a
 * Google Calendar link, built from the same fields so the two cannot disagree
 * about the time. Used by the browser for open houses and appointments, and by
 * the email that confirms an appointment to a client (US-727).
 */

export interface CalendarEvent {
  /** Stable id, so re-importing updates the event instead of duplicating it. */
  uid: string;
  title: string;
  description?: string;
  location?: string;
  start: Date;
  end: Date;
  url?: string;
  /** Rises with each change; a calendar ignores a copy no newer than its own. */
  sequence?: number;
  /** The file takes the entry off the calendar. */
  cancelled?: boolean;
  /** Whose event it is. */
  organizer?: { name: string; email: string };
}

/** 20260923T180000Z */
function toIcsUtc(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/** RFC 5545 §3.3.11: backslash, semicolon, comma and newline are escaped. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** A quoted parameter value cannot hold a quote or a line break (§3.2). */
const parameter = (value: string) => value.replace(/["\r\n]/g, ' ').trim();

const octets = new TextEncoder();

/**
 * RFC 5545 §3.1: content lines longer than 75 octets are folded with CRLF and
 * a leading space, never in the middle of a character.
 */
function fold(line: string): string {
  let out = '';
  let used = 0;
  for (const char of line) {
    const size = octets.encode(char).length;
    if (used + size > 75) {
      out += '\r\n ';
      used = 1;
    }
    out += char;
    used += size;
  }
  return out;
}

export function buildIcs(event: CalendarEvent, now: Date = new Date()): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AgentBio//Open House//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${event.cancelled ? 'CANCEL' : 'PUBLISH'}`,
    'BEGIN:VEVENT',
    `UID:${event.uid}@agentbio.net`,
    `DTSTAMP:${toIcsUtc(now)}`,
    `DTSTART:${toIcsUtc(event.start)}`,
    `DTEND:${toIcsUtc(event.end)}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
  ];
  if (event.sequence !== undefined) lines.push(`SEQUENCE:${event.sequence}`);
  if (event.cancelled) lines.push('STATUS:CANCELLED');
  if (event.organizer) {
    lines.push(`ORGANIZER;CN="${parameter(event.organizer.name)}":mailto:${parameter(event.organizer.email)}`);
  }
  if (event.location) lines.push(`LOCATION:${escapeIcsText(event.location)}`);
  if (event.description) lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
  if (event.url) lines.push(`URL:${event.url}`);
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

export function googleCalendarUrl(event: CalendarEvent): string {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: `${toIcsUtc(event.start)}/${toIcsUtc(event.end)}`,
  });
  if (event.location) params.set('location', event.location);
  const details = [event.description, event.url].filter(Boolean).join('\n\n');
  if (details) params.set('details', details);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
