/**
 * Cheap, invisible bot signals for the public lead forms (US-220).
 *
 * submit-lead's only defence used to be 5 requests a minute per IP. Every
 * accepted POST stored a lead — spending the agent's monthly allowance, past
 * which real leads are locked — and emailed an auto-reply to whatever address
 * it was given. So a bot filled agents' CRMs with junk and used our domain to
 * mail strangers.
 *
 * Two signals, both invisible to a person:
 *   - a honeypot field hidden off-screen that a human never fills;
 *   - how long the form was open before it was sent (people take seconds).
 * A request that trips either gets the normal success response and nothing is
 * stored or sent, so a bot learns nothing from the answer.
 *
 * A client that sends neither signal (an older page, a direct POST) is not
 * refused on that basis alone; the duplicate check and the per-agent
 * auto-reply cap in submit-lead bound what it can do. Turnstile is the next
 * step if that proves not to be enough.
 */

/** Names the forms send. Deliberately bland so autofill does not touch them. */
import {
  hasLookupKeys,
  lookupHashCandidates,
  normalisePhoneForLookup,
  v1Hash,
  v1LookupHash,
  writeLookupHash,
  type LookupKeys,
} from './lookup-hash.ts';

export const HONEYPOT_FIELD = '_hp';
export const ELAPSED_FIELD = '_elapsed_ms';

/** People do not read, fill and send a form in under this. */
export const MIN_FILL_MS = 3000;

export interface SpamSignals {
  honeypot: string;
  elapsedMs: number | null;
}

export function readSpamSignals(raw: Record<string, unknown> | null | undefined): SpamSignals {
  const hp = raw?.[HONEYPOT_FIELD];
  const elapsed = raw?.[ELAPSED_FIELD];
  return {
    honeypot: typeof hp === 'string' ? hp.trim() : '',
    elapsedMs: typeof elapsed === 'number' && Number.isFinite(elapsed) ? elapsed : null,
  };
}

/** Why a submission looks automated, or null. */
export function botReason(signals: SpamSignals, minFillMs = MIN_FILL_MS): string | null {
  if (signals.honeypot) return 'honeypot';
  if (signals.elapsedMs !== null && signals.elapsedMs < minFillMs) return 'too_fast';
  return null;
}

/**
 * The v1 fingerprint of an email address (US-220): HMAC-SHA256 under a key
 * made from PII_ENCRYPTION_KEY. New rows get h2 once PII_KEYRING is set
 * (US-711, lookup-hash.ts); this stays for matching and backfilling v1 rows.
 */
export async function emailLookupHash(email: string, secret: string): Promise<string> {
  return v1Hash('email', email.trim().toLowerCase(), secret);
}

export { normalisePhoneForLookup };

/** The v1 phone counterpart (US-522). Null when the number does not normalise. */
export async function phoneLookupHash(phone: string, secret: string): Promise<string | null> {
  return v1LookupHash('phone', phone, secret);
}

/** Which stored fingerprints a new enquiry is matched against for the fold. */
export interface RepeatLookup {
  column: 'email_hash' | 'phone_hash';
  /** Every form an earlier lead's hash may be in: h2 under each kid, and v1 (US-711). */
  values: string[];
}

export interface LeadLookupHashes {
  email_hash: string | null;
  phone_hash: string | null;
  /** Null when there is nothing to match on: no key, or neither detail hashes. */
  fold: RepeatLookup | null;
}

/**
 * Both fingerprints submit-lead stores on a new lead, and the one the repeat
 * fold looks up (US-220, US-522): the email when there is one, otherwise the
 * phone. An enquiry that gives an email is never folded by phone alone, so
 * two people sharing a household number but writing from their own addresses
 * stay two leads.
 */
export async function leadLookupHashes(
  contact: { email?: string | null; phone?: string | null },
  keys: LookupKeys
): Promise<LeadLookupHashes> {
  if (!hasLookupKeys(keys)) return { email_hash: null, phone_hash: null, fold: null };
  const [emailHash, phoneHash, emailCandidates, phoneCandidates] = await Promise.all([
    writeLookupHash(keys, 'email', contact.email),
    writeLookupHash(keys, 'phone', contact.phone),
    lookupHashCandidates(keys, 'email', contact.email),
    lookupHashCandidates(keys, 'phone', contact.phone),
  ]);
  const fold: RepeatLookup | null = emailCandidates.length
    ? { column: 'email_hash', values: emailCandidates }
    : phoneCandidates.length
      ? { column: 'phone_hash', values: phoneCandidates }
      : null;
  return { email_hash: emailHash, phone_hash: phoneHash, fold };
}
