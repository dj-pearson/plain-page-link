/**
 * Email a client the details of their appointment (US-727).
 *
 *   check  may this client or lead be emailed about an appointment, and if not, why
 *   send   sends the appointment as it is saved now: booked, changed or cancelled
 *
 * The browser gives an id and nothing else. The appointment, who it is with and
 * the words are read and written here, so there is no free text to turn into
 * something else, and the private notes are never read. Who may be emailed,
 * the plan's allowance and "each version once" are sendClientEmail's.
 */
import {
  appointmentKey,
  checkClientEmail,
  NEW_APPOINTMENT_KEY,
  REFUSALS,
  sendClientEmail,
  SUBJECT_MAX,
  type ClientEmailDeps,
  type ClientEmailRecipient,
} from '../_shared/client-email.ts';
import { appointmentEvent, appointmentKindLabel, type AppointmentDetails } from '../_shared/appointments.ts';
import { normalizeTimeZone } from '../_shared/timeZone.ts';

export type AppointmentEmailRequest =
  | { action: 'check'; person: ClientEmailRecipient }
  | { action: 'send'; appointmentId: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

export function parseAppointmentEmailRequest(body: unknown): AppointmentEmailRequest | null {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (b.action === 'send') return isUuid(b.appointment_id) ? { action: 'send', appointmentId: b.appointment_id } : null;
  if (b.action !== 'check') return null;
  if (isUuid(b.contact_id) && b.lead_id === undefined) return { action: 'check', person: { contactId: b.contact_id } };
  if (isUuid(b.lead_id) && b.contact_id === undefined) return { action: 'check', person: { leadId: b.lead_id } };
  return null;
}

/** An appointment as read here: everything the email needs, and not `notes`. */
export interface AppointmentRow extends AppointmentDetails {
  contact_id: string | null;
  lead_id: string | null;
  updated_at: string;
  /** The client's or lead's name, for the greeting. */
  person_name: string | null;
}

/** Every method answers for one signed-in agent, and throws when it cannot answer. */
export interface AppointmentEmailStore {
  /** The agent's own appointment. */
  appointment(id: string): Promise<AppointmentRow | null>;
  agent(): Promise<{ full_name: string | null; timezone: string | null } | null>;
  /**
   * Whether this person was emailed another version of this appointment. Not
   * counting `exceptKey`, so that a retry writes the same email.
   */
  wasTold(appointmentId: string, personId: string, exceptKey: string): Promise<boolean>;
}

export interface AppointmentEmailDeps {
  agentId: string;
  store: AppointmentEmailStore;
  email: ClientEmailDeps;
}

export type AppointmentEmailAnswer =
  | { status: 'allowed' }
  /** `duplicate`: they already had this version, and were not sent it again. */
  | { status: 'sent'; duplicate: boolean }
  | { status: 'refused'; reason: string; message: string }
  /** It may have gone. */
  | { status: 'unknown'; message: string };

const NO_ZONE: AppointmentEmailAnswer = {
  status: 'refused',
  reason: 'no_time_zone',
  message: 'Choose your time zone in Settings first, so the email gives the right time.',
};
const NOBODY: AppointmentEmailAnswer = {
  status: 'refused',
  reason: 'nobody',
  message: 'This appointment is not with one of your clients or leads.',
};
/** 'invalid_request' here is a database that does not know this kind of email yet. */
const refused = (r: { reason: string; message: string }): AppointmentEmailAnswer => ({
  status: 'refused',
  reason: r.reason,
  message: r.reason === 'invalid_request' ? 'Emailing appointments is not available yet.' : r.message,
});

export async function checkAppointmentEmail(
  deps: AppointmentEmailDeps,
  person: ClientEmailRecipient
): Promise<AppointmentEmailAnswer> {
  const agent = await deps.store.agent();
  if (!normalizeTimeZone(agent?.timezone)) return NO_ZONE;
  const result = await checkClientEmail(
    deps.email,
    { agentId: deps.agentId, recipient: person, category: 'transactional', purpose: 'appointment' },
    NEW_APPOINTMENT_KEY
  );
  return result.status === 'refused' ? refused(result) : { status: 'allowed' };
}

/** "Saturday, October 3, 2026" and "2:00 PM to 3:00 PM CDT", where the agent is. */
export function appointmentWhen(startsAt: string, endsAt: string, timeZone: string): { day: string; time: string } {
  const [start, end] = [new Date(startsAt), new Date(endsAt)];
  const format = (at: Date, options: Intl.DateTimeFormatOptions) =>
    // Node and Deno put a narrow no-break space before AM; some mail apps show a box.
    new Intl.DateTimeFormat('en-US', { timeZone, ...options }).format(at).replace(/\u202f/g, ' ');
  const clock: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
  return {
    day: format(start, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
    time: `${format(start, clock)} to ${format(end, { ...clock, timeZoneName: 'short' })}`,
  };
}

export function appointmentEmail(
  a: AppointmentRow,
  agentName: string,
  timeZone: string,
  told: boolean
): { subject: string; body: string } {
  const label = appointmentKindLabel(a.kind);
  const what = label.toLowerCase();
  const { day, time } = appointmentWhen(a.starts_at, a.ends_at, timeZone);
  const cancelled = a.status === 'cancelled';
  const first = a.person_name?.trim().split(/\s+/)[0];
  const news = cancelled ? 'has been cancelled' : told ? 'has changed. Here are the new details' : 'is booked';
  const subject = `${cancelled ? 'Cancelled: ' : told ? 'Changed: ' : ''}${label} on ${day}, ${time}`;
  return {
    subject: Array.from(subject).slice(0, SUBJECT_MAX).join(''),
    body: [
      first ? `Hi ${first},` : 'Hello,',
      `Your ${what} with ${agentName} ${news}.`,
      [`When: ${day}, ${time}`, a.location?.trim() && `Where: ${a.location.trim()}`].filter(Boolean).join('\n'),
      cancelled
        ? 'Open the attached file to take it off your calendar. Reply to this email if you have a question.'
        : 'Open the attached file to put it on your calendar. Reply to this email if you need to change anything.',
      agentName,
    ].join('\n\n'),
  };
}

export async function sendAppointmentEmail(
  deps: AppointmentEmailDeps,
  appointmentId: string
): Promise<AppointmentEmailAnswer> {
  const [appointment, agent] = await Promise.all([deps.store.appointment(appointmentId), deps.store.agent()]);
  if (!appointment || (appointment.status !== 'scheduled' && appointment.status !== 'cancelled')) {
    return refused({ reason: 'no_appointment', message: REFUSALS.no_appointment.message });
  }
  const timeZone = normalizeTimeZone(agent?.timezone);
  if (!timeZone) return NO_ZONE;
  // The client, when they are one: the rule the database checks.
  const personId = appointment.contact_id ?? appointment.lead_id;
  if (!personId) return NOBODY;
  const agentName = agent?.full_name?.trim();
  if (!agentName) return refused({ reason: 'agent_name_missing', message: REFUSALS.agent_name_missing.message });

  const idempotencyKey = appointmentKey(appointment.id, appointment.sequence, personId);
  const told = await deps.store.wasTold(appointment.id, personId, idempotencyKey);
  const result = await sendClientEmail(deps.email, {
    agentId: deps.agentId,
    recipient: appointment.contact_id ? { contactId: personId } : { leadId: personId },
    category: 'transactional',
    purpose: 'appointment',
    idempotencyKey,
    ...appointmentEmail(appointment, agentName, timeZone, told),
    calendar: { event: appointmentEvent(appointment, agentName), stamp: new Date(appointment.updated_at) },
  });
  if (result.status === 'sent') return { status: 'sent', duplicate: result.duplicate };
  if (result.status === 'refused') return refused(result);
  if (result.status === 'failed') return refused({ reason: 'failed', message: result.message });
  return { status: 'unknown', message: result.message };
}
