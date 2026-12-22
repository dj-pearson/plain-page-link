/**
 * US-727: emailing a client their appointment. That the appointment is the
 * agent's, with this person and at this version is SQL, held by
 * scripts/verify-schema.mjs. These hold that only an id is taken from the
 * browser, what the email says, and that it goes through the shared sender.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { BeginArgs, ClientEmailDeps, Delivery, OutgoingEmail } from '../_shared/client-email.ts';
import {
  appointmentWhen,
  checkAppointmentEmail,
  parseAppointmentEmailRequest,
  sendAppointmentEmail,
  type AppointmentEmailDeps,
  type AppointmentRow,
} from './appointmentEmail.ts';

const AGENT = '11111111-1111-4111-8111-111111111111';
const CONTACT = '22222222-2222-4222-8222-222222222222';
const LEAD = '33333333-3333-4333-8333-333333333333';
const APPT = '55555555-5555-4555-8555-555555555555';
const SEND = '44444444-4444-4444-8444-444444444444';

const row: AppointmentRow = {
  id: APPT,
  contact_id: CONTACT,
  lead_id: null,
  kind: 'showing',
  starts_at: '2026-10-03T19:00:00Z',
  ends_at: '2026-10-03T20:00:00Z',
  location: '9 Oak Ave, Austin',
  status: 'scheduled',
  sequence: 0,
  updated_at: '2026-10-01T10:00:00Z',
  person_name: 'Dana',
};

function setup(
  over: {
    row?: Partial<AppointmentRow> | null;
    zone?: string | null;
    told?: boolean;
    begin?: (args: BeginArgs) => unknown;
    delivery?: Delivery;
  } = {}
) {
  const begin = vi.fn(async (args: BeginArgs) =>
    over.begin
      ? over.begin(args)
      : args._dry_run
        ? { state: 'allowed' }
        : { state: 'claimed', send_id: SEND, attempt: 1 }
  );
  const deliver = vi.fn(
    async (_email: OutgoingEmail): Promise<Delivery> => over.delivery ?? { outcome: 'accepted', providerId: 're_1' }
  );
  const wasTold = vi.fn(async () => over.told ?? false);
  const email: ClientEmailDeps = {
    store: {
      agent: async () => ({
        full_name: 'Alex Agent',
        username: 'alex',
        email_display: null,
        brokerage_name: null,
        license_number: null,
        license_state: null,
      }),
      agentEmail: async () => 'alex@example.com',
      postalAddress: async () => null,
      recipient: async () => ({ encrypted_email: 'enc:dana' }),
      begin,
      finish: async (args) => args._outcome,
    },
    decrypt: async () => 'dana@example.com',
    secret: 'test-secret',
    fromEmail: 'noreply@example.com',
    siteUrl: 'https://site.test',
    functionsUrl: 'https://functions.test',
    deliver,
    report: vi.fn(),
  };
  const deps: AppointmentEmailDeps = {
    agentId: AGENT,
    email,
    store: {
      appointment: async () => (over.row === null ? null : { ...row, ...over.row }),
      agent: async () => ({
        full_name: 'Alex Agent',
        timezone: over.zone === undefined ? 'America/Chicago' : over.zone,
      }),
      wasTold,
    },
  };
  return { deps, begin, deliver, wasTold };
}

const unfold = (ics: string) => ics.replace(/\r\n[ \t]/g, '');

describe('what is taken from the browser', () => {
  it('is one id', () => {
    expect(
      parseAppointmentEmailRequest({ action: 'send', appointment_id: APPT, subject: 'Buy now', location: 'x' })
    ).toEqual({ action: 'send', appointmentId: APPT });
    expect(parseAppointmentEmailRequest({ action: 'check', lead_id: LEAD })).toEqual({
      action: 'check',
      person: { leadId: LEAD },
    });
    for (const bad of [
      null,
      'send',
      { action: 'send' },
      { action: 'send', appointment_id: 'a,b' },
      { action: 'check' },
      { action: 'check', contact_id: CONTACT, lead_id: LEAD },
      { action: 'other', appointment_id: APPT },
    ])
      expect(parseAppointmentEmailRequest(bad)).toBeNull();
  });

  it('and the function never reads the private notes', () => {
    const source = readFileSync('supabase/functions/appointment-email/index.ts', 'utf8');
    const columns = /'(id, contact_id[^']+)'/.exec(source)![1];
    expect(columns).toContain('location');
    expect(columns).not.toContain('notes');
    expect(source).toContain(".eq('user_id', user.id)");
  });
});

describe('the email', () => {
  it('gives what, when with the zone, and where, with the calendar entry', async () => {
    const { deps, begin, deliver } = setup();
    expect(await sendAppointmentEmail(deps, APPT)).toEqual({ status: 'sent', duplicate: false });
    expect(begin.mock.calls[0][0]).toMatchObject({
      _category: 'transactional',
      _purpose: 'appointment',
      _contact_id: CONTACT,
      _lead_id: null,
      _idempotency_key: `appointment:${APPT}:0:${CONTACT}`,
      _dry_run: false,
    });
    const sent = deliver.mock.calls[0][0];
    expect(sent.subject).toBe('Showing on Saturday, October 3, 2026, 2:00 PM to 3:00 PM CDT');
    expect(sent.text).toContain('Hi Dana,\n\nYour showing with Alex Agent is booked.');
    expect(sent.text).toContain('When: Saturday, October 3, 2026, 2:00 PM to 3:00 PM CDT\nWhere: 9 Oak Ave, Austin');
    expect(sent.text).toContain('This is about your appointment with Alex Agent.');
    expect(sent.calendar!.method).toBe('PUBLISH');
    const ics = unfold(sent.calendar!.content);
    for (const line of [
      `UID:${APPT}@agentbio.net`,
      'SEQUENCE:0',
      'DTSTART:20261003T190000Z',
      'DTSTAMP:20261001T100000Z',
      'SUMMARY:Showing with Alex Agent',
      'LOCATION:9 Oak Ave\\, Austin',
    ])
      expect(ics).toContain(line);
    expect(ics).toMatch(/ORGANIZER;CN="?Alex Agent"?:mailto:alex@example\.com/);
  });

  it('says it changed to somebody who had the earlier version, under a new key', async () => {
    const { deps, begin, deliver, wasTold } = setup({ row: { sequence: 3 }, told: true });
    await sendAppointmentEmail(deps, APPT);
    const key = `appointment:${APPT}:3:${CONTACT}`;
    expect(begin.mock.calls[0][0]._idempotency_key).toBe(key);
    // Not counting this version, so a retry writes the same email.
    expect(wasTold).toHaveBeenCalledWith(APPT, CONTACT, key);
    const sent = deliver.mock.calls[0][0];
    expect(sent.subject).toMatch(/^Changed: Showing on/);
    expect(sent.text).toContain('has changed. Here are the new details.');
    expect(unfold(sent.calendar!.content)).toContain('SEQUENCE:3');
  });

  it('takes a cancelled one off their calendar', async () => {
    const { deps, deliver } = setup({ row: { status: 'cancelled', sequence: 1 }, told: true });
    await sendAppointmentEmail(deps, APPT);
    const sent = deliver.mock.calls[0][0];
    expect(sent.subject).toMatch(/^Cancelled: Showing on/);
    expect(sent.text).toContain('has been cancelled.');
    expect(sent.calendar!.method).toBe('CANCEL');
    expect(sent.calendar!.content).toContain('METHOD:CANCEL');
    expect(sent.calendar!.content).toContain('STATUS:CANCELLED');
  });

  it('goes to the lead when there is no client', async () => {
    const { deps, begin } = setup({ row: { contact_id: null, lead_id: LEAD, person_name: null } });
    await sendAppointmentEmail(deps, APPT);
    expect(begin.mock.calls[0][0]).toMatchObject({ _contact_id: null, _lead_id: LEAD });
  });

  it('has no odd spaces in the time', () => {
    expect(appointmentWhen(row.starts_at, row.ends_at, 'America/New_York').time).toBe('3:00 PM to 4:00 PM EDT');
  });
});

describe('when it is not sent', () => {
  it.each([
    ['is not theirs', { row: null }, 'no_appointment'],
    ['is done', { row: { status: 'completed' } }, 'no_appointment'],
    ['is with nobody', { row: { contact_id: null } }, 'nobody'],
    ['has no time zone to state', { zone: null }, 'no_time_zone'],
  ])('an appointment that %s', async (_name, over, reason) => {
    const { deps, begin, deliver } = setup(over);
    expect(await sendAppointmentEmail(deps, APPT)).toMatchObject({ status: 'refused', reason });
    expect(begin).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('gives the reason, a second try, and no answer, each in words', async () => {
    const refused = setup({ begin: () => ({ state: 'refused', reason: 'suppressed' }) });
    expect(await sendAppointmentEmail(refused.deps, APPT)).toMatchObject({
      status: 'refused',
      message: expect.stringContaining('bounced'),
    });
    const twice = setup({ begin: () => ({ state: 'sent', send_id: SEND }) });
    expect(await sendAppointmentEmail(twice.deps, APPT)).toEqual({ status: 'sent', duplicate: true });
    const lost = setup({ delivery: { outcome: 'unknown', code: 'timeout' } });
    expect(await sendAppointmentEmail(lost.deps, APPT)).toMatchObject({ status: 'unknown' });
    // A database without 20261223000727 does not know the purpose.
    const old = setup({ begin: () => ({ state: 'refused', reason: 'invalid_request' }) });
    expect(await sendAppointmentEmail(old.deps, APPT)).toMatchObject({
      message: 'Emailing appointments is not available yet.',
    });
  });
});

describe('asking first', () => {
  it('asks about the person without sending', async () => {
    const { deps, begin, deliver } = setup();
    expect(await checkAppointmentEmail(deps, { leadId: LEAD })).toEqual({ status: 'allowed' });
    expect(begin.mock.calls[0][0]).toMatchObject({
      _user_id: AGENT,
      _lead_id: LEAD,
      _idempotency_key: 'appointment:new',
      _dry_run: true,
    });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('says to set a time zone, and passes a refusal on', async () => {
    expect(await checkAppointmentEmail(setup({ zone: null }).deps, { contactId: CONTACT })).toMatchObject({
      reason: 'no_time_zone',
    });
    const { deps } = setup({ begin: () => ({ state: 'refused', reason: 'lead_locked' }) });
    expect(await checkAppointmentEmail(deps, { leadId: LEAD })).toMatchObject({ reason: 'lead_locked' });
  });
});
