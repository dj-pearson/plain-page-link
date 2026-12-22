/**
 * US-703: sending email to a client in the agent's name. The rules themselves
 * (consent, lock, quota, one key one email) are SQL and are held by
 * scripts/verify-schema.mjs against a real Postgres. These hold what this
 * module adds: it fails closed, it cannot be talked past the category rule, it
 * reports the provider's answer honestly, agent text cannot break out of a
 * header or the HTML, and nothing about a person is logged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bodyHtml,
  checkClientEmail,
  clientEmailDeps,
  deliverThroughResend,
  fromHeader,
  REFUSALS,
  senderName,
  sendClientEmail,
  type BeginArgs,
  type ClientEmailDeps,
  type ClientEmailInput,
  type Delivery,
  type OutgoingEmail,
} from './client-email.ts';
import { emailLookupHash } from './spam-guard.ts';
import { verifyUnsubscribe } from './marketing-unsubscribe.ts';

const AGENT = '11111111-1111-4111-8111-111111111111';
const CONTACT = '22222222-2222-4222-8222-222222222222';
const LEAD = '33333333-3333-4333-8333-333333333333';
const SEND = '44444444-4444-4444-8444-444444444444';
const SECRET = 'test-secret';

const marketing: ClientEmailInput = {
  agentId: AGENT,
  recipient: { contactId: CONTACT },
  category: 'marketing',
  purpose: 'check_in',
  subject: 'Checking in',
  body: 'Hi Dana,\n\nHow is the new place?',
  idempotencyKey: 'workflow:run:step',
};
const reply: ClientEmailInput = {
  ...marketing,
  category: 'transactional',
  purpose: 'requested_reply',
  answersLeadId: LEAD,
};

const agentRow = {
  full_name: 'Alex Agent',
  username: 'alex',
  email_display: null as string | null,
  brokerage_name: 'Good & Sons Realty',
  license_number: '12345',
  license_state: 'TX',
};
const address = { street: '1 Main St', city: 'Austin', region: 'TX', postal_code: '78701' };

function setup(
  over: {
    begin?: (args: BeginArgs) => unknown;
    delivery?: Delivery | Error;
    finish?: string | null | Error;
    store?: Partial<ClientEmailDeps['store']>;
    deps?: Partial<ClientEmailDeps>;
  } = {}
) {
  const begin = vi.fn(async (args: BeginArgs) =>
    over.begin ? over.begin(args) : { state: 'claimed', send_id: SEND, attempt: 1 }
  );
  const finish = vi.fn(async (args: { _outcome: string }) => {
    if (over.finish instanceof Error) throw over.finish;
    return over.finish === undefined ? args._outcome : over.finish;
  });
  const deliver = vi.fn(async (_email: OutgoingEmail): Promise<Delivery> => {
    if (over.delivery instanceof Error) throw over.delivery;
    return over.delivery ?? { outcome: 'accepted', providerId: 're_1' };
  });
  const report = vi.fn();
  const deps: ClientEmailDeps = {
    store: {
      agent: async () => agentRow,
      agentEmail: async () => 'alex@example.com',
      postalAddress: async () => address,
      recipient: async () => ({ encrypted_email: 'enc:dana' }),
      begin,
      finish,
      ...over.store,
    },
    decrypt: async () => 'dana@example.com',
    secret: SECRET,
    fromEmail: 'AgentBio <noreply@agentbio.net>',
    siteUrl: 'https://site.test',
    functionsUrl: 'https://functions.test',
    deliver,
    report,
    ...over.deps,
  };
  return { deps, begin, finish, deliver, report };
}

const fail = async () => {
  throw { code: '42P01', message: 'relation for dana@example.com does not exist' };
};

describe('what is sent', () => {
  it('comes from the agent via AgentBio, answers to the agent, and carries the full footer', async () => {
    const { deps, deliver, finish } = setup();
    expect(await sendClientEmail(deps, marketing)).toEqual({ status: 'sent', sendId: SEND, duplicate: false });

    const email = deliver.mock.calls[0][0];
    expect(email.from).toBe('"Alex Agent via AgentBio" <noreply@agentbio.net>');
    expect(email.to).toBe('dana@example.com');
    expect(email.replyTo).toBe('alex@example.com');
    for (const part of ['Alex Agent', 'License 12345 (TX)', '1 Main St, Austin, TX 78701', 'Unsubscribe']) {
      expect(email.text).toContain(part);
      expect(email.html).toContain(part);
    }
    expect(email.text).toContain('Good & Sons Realty');
    expect(email.html).toContain('Good &amp; Sons Realty');

    const oneClick = new URL(email.headers['List-Unsubscribe'].slice(1, -1));
    expect(oneClick.origin + oneClick.pathname).toBe('https://functions.test/email-unsubscribe');
    expect(email.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(await verifyUnsubscribe('client', SEND, oneClick.searchParams.get('t') as string, SECRET)).toBe(true);
    expect(email.text).toContain(`https://site.test/unsubscribe${oneClick.search}`);
    expect(email.providerKey).toBe(`client-email/${SEND}/1`);
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({ _outcome: 'sent', _provider_id: 're_1', _attempt: 1 }));
  });

  it('answers to the address the agent publishes when there is one', async () => {
    const { deps, deliver } = setup({
      store: { agent: async () => ({ ...agentRow, email_display: 'team@alex.example' }) },
    });
    await sendClientEmail(deps, marketing);
    expect(deliver.mock.calls[0][0].replyTo).toBe('team@alex.example');
  });

  it('asks the database with hashes and ciphertext, never the address', async () => {
    const { deps, begin } = setup();
    await sendClientEmail(deps, marketing);
    const args = begin.mock.calls[0][0];
    expect(args._email_hash).toBe(await emailLookupHash('dana@example.com', SECRET));
    expect(args._agent_email_hash).toBe(await emailLookupHash('alex@example.com', SECRET));
    expect(args._encrypted_email).toBe('enc:dana');
    expect(JSON.stringify(args)).not.toContain('dana@example.com');
  });
});

describe('agent text in headers and HTML', () => {
  it('cannot add a header or a second address', async () => {
    const { deps, deliver } = setup({
      store: {
        agent: async () => ({
          ...agentRow,
          full_name: 'Eve"\r\nBcc: all@example.com <boss@bank.com>\u202e\\',
          email_display: 'eve@example.com\r\nBcc: x@example.com',
        }),
      },
    });
    await sendClientEmail(deps, { ...marketing, subject: 'Hello\r\nBcc: x@example.com' });
    const email = deliver.mock.calls[0][0];
    expect(email.from).toBe('"Eve Bcc: allexample.com bossbank.com via AgentBio" <noreply@agentbio.net>');
    expect(email.subject).toBe('Hello Bcc: x@example.com');
    expect(email.replyTo).toBe('alex@example.com');
  });

  it('escapes HTML and links only web addresses', () => {
    const html = bodyHtml('<img src=x onerror=a()>\nSee https://a.test/?q=1&b="x". javascript:alert(1)');
    expect(html).not.toContain('<img');
    expect(html).toContain('<a href="https://a.test/?q=1&amp;b="');
    expect(html.match(/<a /g)).toHaveLength(1);
  });

  it('caps the name and refuses a platform address that is not one', () => {
    expect(senderName({ full_name: 'x'.repeat(500), username: null })).toHaveLength(60);
    expect(senderName({ full_name: ' "" ', username: 'alex' })).toBe('alex');
    expect(fromHeader('A', 'noreply@agentbio.net')).toBe('"A via AgentBio" <noreply@agentbio.net>');
    expect(fromHeader('A', 'a@b.c, d@e.f')).toBeNull();
  });
});

describe('refusals', () => {
  it.each([
    ['no subject', { subject: ' \n ' }],
    ['a long subject', { subject: 'x'.repeat(151) }],
    ['a long body', { body: 'x'.repeat(10_001) }],
    ['no key', { idempotencyKey: undefined }],
    ['two recipients', { recipient: { contactId: CONTACT, leadId: LEAD } }],
    ['a bare address', { recipient: 'dana@example.com' }],
    ['an unknown purpose', { purpose: 'newsletter' }],
    ['marketing called transactional', { category: 'transactional' }],
    ['a reply with no enquiry named', { category: 'transactional', purpose: 'requested_reply' }],
    ['a calendar entry on a newsletter', { calendar: { event: {}, stamp: new Date() } }],
    ['an appointment called marketing', { purpose: 'appointment' }],
    ['an appointment that names an enquiry', { category: 'transactional', purpose: 'appointment', answersLeadId: LEAD }],
    ['a reply called marketing', { purpose: 'requested_reply', answersLeadId: LEAD }],
  ])('refuses %s before reading anything', async (_name, change) => {
    const { deps, begin, deliver } = setup();
    const result = await sendClientEmail(deps, { ...marketing, ...change } as unknown as ClientEmailInput);
    expect(result).toMatchObject({ status: 'refused', reason: 'invalid_request' });
    expect(begin).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('passes the enquiry on for a reply', async () => {
    const { deps, begin } = setup();
    await sendClientEmail(deps, reply);
    expect(begin.mock.calls[0][0]).toMatchObject({ _category: 'transactional', _answers_lead_id: LEAD });
  });

  it.each(['no_consent', 'unsubscribed', 'suppressed', 'no_postal_address', 'lead_locked', 'quota_used'] as const)(
    'returns the database reason %s in plain words and sends nothing',
    async (reason) => {
      const { deps, deliver, finish } = setup({ begin: () => ({ state: 'refused', reason }) });
      expect(await sendClientEmail(deps, marketing)).toEqual({ status: 'refused', reason, ...REFUSALS[reason] });
      expect(deliver).not.toHaveBeenCalled();
      expect(finish).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['the agent', { store: { agent: fail } }],
    ['the account address', { store: { agentEmail: fail } }],
    ['the postal address table', { store: { postalAddress: fail } }],
    ['the client', { store: { recipient: fail } }],
    ['the rules (function missing)', { store: { begin: fail } }],
    ['the ciphertext', { deps: { decrypt: fail } }],
    ['the key', { deps: { secret: undefined } }],
    ['an answer it does not know', { begin: () => ({ state: 'refused', reason: 'new_rule' }) }],
    ['an empty answer', { begin: () => null }],
    ['a claim without an id', { begin: () => ({ state: 'claimed' }) }],
  ])('sends nothing when it cannot read %s', async (_name, over) => {
    const { deps, deliver, report } = setup(over as Parameters<typeof setup>[0]);
    expect(await sendClientEmail(deps, marketing)).toMatchObject({
      status: 'refused',
      reason: 'not_available',
      retryable: true,
    });
    expect(deliver).not.toHaveBeenCalled();
    expect(JSON.stringify(report.mock.calls)).not.toContain('dana');
  });

  it('refunds and refuses when the postal address goes missing after the check', async () => {
    const { deps, deliver, finish } = setup({ store: { postalAddress: async () => null } });
    expect(await sendClientEmail(deps, marketing)).toMatchObject({ reason: 'no_postal_address' });
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({ _outcome: 'failed' }));
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe("the provider's answer", () => {
  it('reports a refusal by the provider as failed', async () => {
    const { deps, finish } = setup({ delivery: { outcome: 'rejected', code: 'http_422' } });
    expect(await sendClientEmail(deps, marketing)).toMatchObject({ status: 'failed', code: 'http_422', retryable: true });
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({ _outcome: 'failed', _error_code: 'http_422' }));
  });

  it.each([
    ['a timeout', { delivery: { outcome: 'unknown', code: 'timeout' } as Delivery }],
    ['a thrown error', { delivery: new Error('to dana@example.com') }],
    ['a refusal of a repeat', { delivery: { outcome: 'rejected', code: 'http_422' } as Delivery, finish: 'unknown' }],
    ['a failure it could not record', { delivery: { outcome: 'rejected', code: 'http_422' } as Delivery, finish: new Error('x') }],
  ])('calls %s unknown, never failed', async (_name, over) => {
    const { deps, report } = setup(over);
    expect(await sendClientEmail(deps, marketing)).toMatchObject({ status: 'unknown', sendId: SEND, retryable: true });
    expect(JSON.stringify(report.mock.calls)).not.toContain('dana');
  });

  it('is still sent when only the record of it failed', async () => {
    const { deps, report } = setup({ finish: new Error('down') });
    expect(await sendClientEmail(deps, marketing)).toMatchObject({ status: 'sent' });
    expect(report).toHaveBeenCalledWith('finish', 'error');
  });

  it('does not send a key again', async () => {
    for (const [state, want] of [
      ['sent', { status: 'sent', duplicate: true }],
      ['unknown', { status: 'unknown', retryable: false }],
      ['in_progress', { status: 'refused', reason: 'in_progress', retryable: true }],
    ] as const) {
      const { deps, deliver } = setup({ begin: () => ({ state, send_id: SEND }) });
      expect(await sendClientEmail(deps, marketing)).toMatchObject(want);
      expect(deliver).not.toHaveBeenCalled();
    }
  });
});

describe('checkClientEmail', () => {
  it('asks without sending', async () => {
    const { deps, begin, deliver } = setup({ begin: () => ({ state: 'allowed' }) });
    expect(await checkClientEmail(deps, marketing, 'listing:1:2')).toEqual({ status: 'allowed' });
    expect(begin.mock.calls[0][0]).toMatchObject({ _dry_run: true, _idempotency_key: 'listing:1:2' });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('gives the refusal, and says when the key has gone already', async () => {
    const refused = setup({ begin: () => ({ state: 'refused', reason: 'no_consent' }) });
    expect(await checkClientEmail(refused.deps, marketing)).toMatchObject({ reason: 'no_consent' });
    const sent = setup({ begin: () => ({ state: 'sent', send_id: SEND }) });
    expect(await checkClientEmail(sent.deps, marketing, 'listing:1:2')).toEqual({ status: 'already_sent' });
    const broken = setup({ store: { begin: fail } });
    expect(await checkClientEmail(broken.deps, marketing)).toMatchObject({ reason: 'not_available' });
  });
});

describe('deliverThroughResend', () => {
  const email = { from: 'f', to: 'dana@example.com', replyTo: 'r', subject: 's', text: 't', html: 'h', headers: {}, providerKey: 'k' };
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [200, 'accepted'],
    [422, 'rejected'],
    [429, 'rejected'],
    [409, 'unknown'],
    [500, 'unknown'],
  ])('reads HTTP %i as %s', async (status, outcome) => {
    const fetchMock = vi.fn(async () => new Response('{"id":"re_9"}', { status }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await deliverThroughResend(email, 'key')).outcome).toBe(outcome);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('k');
  });

  it('attaches a calendar entry when there is one, and nothing otherwise (US-727)', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await deliverThroughResend(email, 'key');
    await deliverThroughResend({ ...email, calendar: { content: 'SUMMARY:Café', method: 'CANCEL' } }, 'key');
    const [plain, withEntry] = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body as string));
    expect(plain).not.toHaveProperty('attachments');
    expect(withEntry.attachments).toEqual([
      {
        filename: 'appointment.ics',
        content: Buffer.from('SUMMARY:Café', 'utf8').toString('base64'),
        content_type: 'text/calendar; charset=utf-8; method=CANCEL',
      },
    ]);
  });

  it('does not know when nobody answers, and knows when there is no key', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('reset'); }));
    expect(await deliverThroughResend(email, 'key')).toEqual({ outcome: 'unknown', code: 'network' });
    expect(await deliverThroughResend(email, undefined)).toEqual({ outcome: 'rejected', code: 'no_api_key' });
  });
});

describe('logging', () => {
  beforeEach(() => {
    (globalThis as Record<string, unknown>).Deno = { env: { get: () => undefined } };
  });
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).Deno;
    vi.restoreAllMocks();
  });

  it('prints a step and a code only', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { deps } = setup({ store: { recipient: fail } });
    const real = clientEmailDeps({} as never, 'test');
    await sendClientEmail({ ...deps, report: real.report }, marketing);
    expect(error.mock.calls).toEqual([['[client-email] begin failed (42P01)']]);
  });
});
