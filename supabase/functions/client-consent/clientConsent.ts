/**
 * An agent records that a client agreed to marketing email, or asked for it to
 * stop (US-703). Sends nothing.
 *
 *   status  what is on record for one of the agent's own clients
 *   record  the agent says this person agreed: how, when, and a confirmation
 *           of the exact statement shown to them
 *   stop    this person told the agent to stop
 *
 * An opt-out is final here. An agent cannot record consent over it, or the
 * unsubscribe link would only last until the agent disagreed.
 */
import {
  AGENT_CONSENT_VERSION,
  AGENT_CONSENT_WORDING,
  isConsentMethod,
  type ConsentMethod,
} from '../_shared/email-consent.ts';
import type { ClientEmailRecipient } from '../_shared/client-email.ts';

export interface ConsentOnRecord {
  source: 'form' | 'agent';
  origin: string;
  agreed_at: string;
}

export type ConsentStatus =
  /** Marketing email may be sent, as far as this person is concerned. */
  | { state: 'agreed'; consent: ConsentOnRecord }
  | { state: 'none' }
  | { state: 'unsubscribed'; since: string }
  /** Bounced, marked as spam, or turned off for all of AgentBio. */
  | { state: 'blocked' }
  | { state: 'no_email' }
  /** A lead over the plan's allowance, or a client made from one. */
  | { state: 'locked' };

export type ConsentRequest = { recipient: ClientEmailRecipient } & (
  | { action: 'status' }
  | { action: 'stop' }
  | { action: 'record'; method: ConsentMethod; agreedOn: string }
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** A real calendar date, not before 2000 and not after today anywhere on earth. */
function isPastDate(value: unknown, now: Date): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== value) return false;
  return value >= '2000-01-01' && at <= now.getTime() + DAY_MS / 2;
}

export function parseConsentRequest(
  raw: unknown,
  now: Date
): { ok: true; request: ConsentRequest } | { ok: false; message: string } {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const { contact_id: contactId, lead_id: leadId } = body;
  const ids = [contactId, leadId].filter((id) => id !== undefined && id !== null);
  if (ids.length !== 1 || typeof ids[0] !== 'string' || !UUID_RE.test(ids[0])) {
    return { ok: false, message: 'Say which client this is about' };
  }
  const recipient: ClientEmailRecipient = contactId ? { contactId: ids[0] } : { leadId: ids[0] };

  if (body.action === 'status' || body.action === 'stop') {
    return { ok: true, request: { action: body.action, recipient } };
  }
  if (body.action !== 'record') return { ok: false, message: 'Unknown action' };
  if (!isConsentMethod(body.method)) return { ok: false, message: 'Say how they agreed' };
  if (!isPastDate(body.agreed_on, now)) return { ok: false, message: 'Give the date they agreed' };
  // The statement itself comes back, so what is stored is what the agent read.
  if (body.confirmed !== true || body.statement !== AGENT_CONSENT_WORDING) {
    return { ok: false, message: 'Confirm the statement before saving' };
  }
  return { ok: true, request: { action: 'record', recipient, method: body.method, agreedOn: body.agreed_on } };
}

export interface Standing {
  suppressed: string | null;
  opted_out_at: string | null;
  consent: ConsentOnRecord | null;
}

/** Every method throws when it cannot answer. */
export interface ConsentStore {
  recipient(to: ClientEmailRecipient): Promise<{ encrypted_email: string | null; locked: boolean } | null>;
  /** The keyed hash of the opened address, or null when it holds none. */
  hashEmail(ciphertext: string): Promise<string | null>;
  standing(emailHash: string): Promise<Standing>;
  addConsent(row: {
    email_hash: string;
    source: 'agent';
    origin: ConsentMethod;
    wording_version: string;
    wording: string;
    agreed_at: string;
    contact_id: string | null;
    lead_id: string | null;
  }): Promise<void>;
  addOptOut(row: { email_hash: string; method: 'agent'; contact_id: string | null; lead_id: string | null }): Promise<void>;
}

export type ConsentOutcome =
  | { ok: true; status: ConsentStatus }
  | { ok: false; code: 'not_found' | 'cannot_record'; status?: ConsentStatus };

function statusOf(standing: Standing): ConsentStatus {
  if (standing.opted_out_at) return { state: 'unsubscribed', since: standing.opted_out_at };
  if (standing.suppressed) return { state: 'blocked' };
  if (standing.consent) return { state: 'agreed', consent: standing.consent };
  return { state: 'none' };
}

export async function handleConsent(store: ConsentStore, request: ConsentRequest): Promise<ConsentOutcome> {
  const recipient = await store.recipient(request.recipient);
  if (!recipient) return { ok: false, code: 'not_found' };

  const answer = (status: ConsentStatus): ConsentOutcome =>
    request.action === 'status' ? { ok: true, status } : { ok: false, code: 'cannot_record', status };
  if (recipient.locked) return answer({ state: 'locked' });
  const emailHash = recipient.encrypted_email ? await store.hashEmail(recipient.encrypted_email) : null;
  if (!emailHash) return answer({ state: 'no_email' });

  const before = statusOf(await store.standing(emailHash));
  if (request.action === 'status') return { ok: true, status: before };

  const row = {
    email_hash: emailHash,
    contact_id: request.recipient.contactId ?? null,
    lead_id: request.recipient.leadId ?? null,
  };
  if (request.action === 'stop') {
    if (before.state !== 'unsubscribed') await store.addOptOut({ ...row, method: 'agent' });
  } else {
    if (before.state === 'unsubscribed' || before.state === 'blocked') {
      return { ok: false, code: 'cannot_record', status: before };
    }
    await store.addConsent({
      ...row,
      source: 'agent',
      origin: request.method,
      wording_version: AGENT_CONSENT_VERSION,
      wording: AGENT_CONSENT_WORDING,
      agreed_at: `${request.agreedOn}T00:00:00Z`,
    });
  }
  return { ok: true, status: statusOf(await store.standing(emailHash)) };
}
