/**
 * What an appointment is called (US-725), for the dashboard, the morning email
 * and the calendar entry. The kinds are the CHECK on appointments.kind; a test
 * holds the two together.
 */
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
