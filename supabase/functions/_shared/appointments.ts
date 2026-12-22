/**
 * What an appointment is called (US-725), for the dashboard, the morning email
 * and the calendar entry. The kinds are the CHECK on appointments.kind; a test
 * holds the two together.
 */
import type { CalendarEvent } from './calendar.ts';

export const APPOINTMENT_KINDS = {
  showing: 'Showing',
  buyer_consultation: 'Buyer consultation',
  listing_appointment: 'Listing appointment',
  closing: 'Closing',
  other: 'Appointment',
} as const;

export type AppointmentKind = keyof typeof APPOINTMENT_KINDS;

/** A kind this code does not know (a newer database) is still an appointment. */
export function appointmentKindLabel(kind: string): string {
  return Object.entries(APPOINTMENT_KINDS).find(([k]) => k === kind)?.[1] ?? 'Appointment';
}

/** What of an appointment may leave the dashboard. There is no `notes` here on purpose. */
export interface AppointmentDetails {
  id: string;
  kind: string;
  starts_at: string;
  ends_at: string;
  location: string | null;
  status: string;
  sequence: number;
}

/**
 * The calendar entry. The id never changes and `sequence` rises when it moves,
 * so opening the file again moves the entry instead of adding one.
 */
export function appointmentEvent(a: AppointmentDetails, withWhom: string | null): CalendarEvent {
  return {
    uid: a.id,
    title: `${appointmentKindLabel(a.kind)}${withWhom ? ` with ${withWhom}` : ''}`,
    location: a.location?.trim() || undefined,
    start: new Date(a.starts_at),
    end: new Date(a.ends_at),
    sequence: a.sequence,
    cancelled: a.status === 'cancelled',
  };
}
