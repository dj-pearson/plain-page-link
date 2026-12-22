/** US-703: an agent records consent they hold, and cannot record it over a no. */
import { describe, expect, it, vi } from 'vitest';
import { AGENT_CONSENT_VERSION, AGENT_CONSENT_WORDING } from '../_shared/email-consent.ts';
import {
  handleConsent,
  parseConsentRequest,
  type ConsentRequest,
  type ConsentStore,
  type Standing,
} from './clientConsent.ts';

const CONTACT = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-22T12:00:00Z');
const record = {
  action: 'record',
  contact_id: CONTACT,
  method: 'in_person',
  agreed_on: '2026-12-01',
  confirmed: true,
  statement: AGENT_CONSENT_WORDING,
};
const none: Standing = { suppressed: null, opted_out_at: null, consent: null };

function store(standing: Standing = none, over: Partial<ConsentStore> = {}) {
  return {
    recipient: vi.fn(async () => ({ encrypted_email: 'enc', locked: false })),
    hashEmail: vi.fn(async () => 'hash'),
    standing: vi.fn(async () => standing),
    addConsent: vi.fn(async () => undefined),
    addOptOut: vi.fn(async () => undefined),
    ...over,
  } satisfies ConsentStore;
}
const parse = (raw: unknown) => {
  const parsed = parseConsentRequest(raw, NOW);
  if (parsed.ok === false) throw new Error(parsed.message);
  return parsed.request;
};

describe('parseConsentRequest', () => {
  it('needs how, when, and the statement the agent was shown', () => {
    expect(parse(record)).toMatchObject({ action: 'record', method: 'in_person', agreedOn: '2026-12-01' });
    for (const change of [
      { method: 'guess' },
      { method: 'toString' },
      { agreed_on: '2026-02-30' },
      { agreed_on: '2027-01-01' },
      { agreed_on: undefined },
      { confirmed: false },
      { statement: 'Sure' },
      { contact_id: undefined },
      { lead_id: CONTACT },
      { action: 'unsuppress' },
    ]) {
      expect(parseConsentRequest({ ...record, ...change }, NOW).ok).toBe(false);
    }
  });
});

describe('handleConsent', () => {
  it('stores the statement and when they agreed', async () => {
    const s = store();
    expect((await handleConsent(s, parse(record))).ok).toBe(true);
    expect(s.addConsent).toHaveBeenCalledWith({
      email_hash: 'hash',
      contact_id: CONTACT,
      lead_id: null,
      source: 'agent',
      origin: 'in_person',
      wording_version: AGENT_CONSENT_VERSION,
      wording: AGENT_CONSENT_WORDING,
      agreed_at: '2026-12-01T00:00:00Z',
    });
  });

  it.each([
    ['unsubscribed', store({ ...none, opted_out_at: '2026-12-02T00:00:00Z' })],
    ['blocked', store({ ...none, suppressed: 'complaint' })],
    ['locked', store(none, { recipient: async () => ({ encrypted_email: 'enc', locked: true }) })],
    ['no_email', store(none, { recipient: async () => ({ encrypted_email: null, locked: false }) })],
  ])('will not record consent when the client is %s', async (state, s) => {
    expect(await handleConsent(s, parse(record))).toMatchObject({ ok: false, code: 'cannot_record', status: { state } });
    expect(s.addConsent).not.toHaveBeenCalled();
  });

  it('does not open the address of a locked lead', async () => {
    const s = store(none, { recipient: vi.fn(async () => ({ encrypted_email: 'enc', locked: true })) });
    await handleConsent(s, { action: 'status', recipient: { contactId: CONTACT } });
    expect(s.hashEmail).not.toHaveBeenCalled();
  });

  it('records that they asked to stop, once', async () => {
    const stop: ConsentRequest = { action: 'stop', recipient: { contactId: CONTACT } };
    const s = store();
    await handleConsent(s, stop);
    expect(s.addOptOut).toHaveBeenCalledWith({ email_hash: 'hash', contact_id: CONTACT, lead_id: null, method: 'agent' });
    const already = store({ ...none, opted_out_at: '2026-12-02T00:00:00Z' });
    await handleConsent(already, stop);
    expect(already.addOptOut).not.toHaveBeenCalled();
  });

  it("answers not found for another agent's client", async () => {
    const s = store(none, { recipient: vi.fn(async () => null) });
    expect(await handleConsent(s, parse(record))).toEqual({ ok: false, code: 'not_found' });
  });
});
