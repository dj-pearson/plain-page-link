/**
 * US-711: the keyed fingerprints that find a person again without decrypting
 * anything: leads.email_hash / phone_hash, contacts.email_hash / phone_hash
 * and email_suppressions.email_hash.
 *
 * v1 (US-220, US-522): 64 hex chars, HMAC-SHA256 under a key made by gluing a
 * label to PII_ENCRYPTION_KEY, the password-style secret US-697 retires.
 *
 * h2: `h2:<kid>:<96 hex chars>`, HMAC-SHA-384 (CNSA 2.0) under the keyring's
 * `lookup` subkey (HKDF-SHA-512, US-693) for that kid, over
 * `agentbio/lookup/v2|<field>|<normalised value>`. The field tag keeps an
 * email hash and a phone hash from ever being equal.
 *
 * Writes use h2 under the active kid once PII_KEYRING is set, v1 until then.
 * Every lookup asks for all the forms a stored row can hold: v1 (while the
 * legacy secret is set) and h2 under every kid in the ring, so a match is
 * found across the transition and after the active kid changes. US-712
 * backfills the v1 rows so the legacy secret can go.
 *
 * No Deno globals at module scope, so vitest holds it (lookup-hash.test.ts).
 */
import { hmacKey, hmacKeysAll, loadKeyring, type Keyring } from './keyring.ts';

export type LookupField = 'email' | 'phone';

export interface LookupKeys {
  keyring: Keyring | null;
  /** PII_ENCRYPTION_KEY: makes and matches v1 hashes. */
  legacySecret: string | null | undefined;
}

/** The two keys from the environment. Throws if PII_KEYRING is set but invalid. */
export function lookupKeysFromEnv(): LookupKeys {
  const legacy = Deno.env.get('PII_ENCRYPTION_KEY') ?? Deno.env.get('ENCRYPTION_KEY');
  return { keyring: loadKeyring(), legacySecret: legacy && legacy.trim() ? legacy : null };
}

/**
 * US-718: the owner's confirmation that no v1 fingerprint is left on leads
 * and contacts (`SELECT * FROM get_lookup_hash_status();` shows only h2 for
 * leads.* and contacts.*). Set PII_LOOKUP_V1_RETIRED=true once it does.
 */
export function v1LookupRetiredFromEnv(): boolean {
  return (Deno.env.get('PII_LOOKUP_V1_RETIRED') ?? '').trim().toLowerCase() === 'true';
}

/**
 * The keys for leads and contacts lookups. Once PII_KEYRING is set and the
 * owner has confirmed the backfill, v1 is neither computed nor matched there.
 * email_suppressions keeps the full keys: its v1 rows that US-717 could not
 * re-derive still need the legacy secret.
 */
export function forLeadsAndContacts(keys: LookupKeys, v1Retired: boolean): LookupKeys {
  return keys.keyring && v1Retired ? { keyring: keys.keyring, legacySecret: null } : keys;
}

/** lookupKeysFromEnv(), for leads and contacts (US-718). */
export function leadContactLookupKeysFromEnv(): LookupKeys {
  return forLeadsAndContacts(lookupKeysFromEnv(), v1LookupRetiredFromEnv());
}

/**
 * The keyring for hashing, or null (logged) when PII_KEYRING is invalid, for a
 * caller that must still work on v1 then: recording an opt-out from a v1
 * unsubscribe link must not depend on the keyring being right.
 */
export function keyringOrNullForHashing(where: string): Keyring | null {
  try {
    return loadKeyring();
  } catch (err) {
    console.error(`[${where}] PII_KEYRING is invalid; writing a v1 lookup hash:`, (err as Error).message);
    return null;
  }
}

/** True when a hash can be made at all. */
export function hasLookupKeys(keys: LookupKeys): boolean {
  return !!keys.keyring || !!keys.legacySecret;
}

/**
 * A phone number in E.164 digits (no '+'), or null when it is too short or
 * too long to be one, for matching the same number however it was typed.
 *
 * '+44 20 7946 0958' and '0044 20 7946 0958' carry their country code. A
 * number written without one is read as North American, which is where
 * AgentBio's agents are: '(512) 555-0142', '512.555.0142' and
 * '1-512-555-0142' all become 15125550142. Any other national format is kept
 * as its digits; it still matches itself, just not its international spelling.
 */
export function normalisePhoneForLookup(phone: string): string | null {
  const trimmed = phone.trim();
  let digits = trimmed.replace(/\D/g, '');
  if (!trimmed.startsWith('+')) {
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (digits.length === 10) digits = `1${digits}`;
  }
  // E.164 allows at most 15 digits; fewer than 7 is not a reachable number.
  if (digits.length < 7 || digits.length > 15) return null;
  return digits;
}

/** The form a value is fingerprinted in, or null when there is nothing to fingerprint. */
export function normaliseForLookup(field: LookupField, value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  if (field === 'phone') return normalisePhoneForLookup(value);
  const email = value.trim().toLowerCase();
  return email ? email : null;
}

const enc = new TextEncoder();

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** v1 key labels, unchanged since US-220 / US-522 so stored v1 hashes still match. */
const V1_LABEL: Record<LookupField, string> = {
  email: 'lead-email-lookup:v1:',
  phone: 'lead-phone-lookup:v1:',
};

/** v1 of an already-normalised value. */
export async function v1Hash(field: LookupField, normalised: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(`${V1_LABEL[field]}${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(normalised)));
}

function h2Input(field: LookupField, normalised: string): Uint8Array {
  return enc.encode(`agentbio/lookup/v2|${field}|${normalised}`);
}

async function h2Hash(key: CryptoKey, kid: string, field: LookupField, normalised: string): Promise<string> {
  return `h2:${kid}:${hex(await crypto.subtle.sign('HMAC', key, h2Input(field, normalised) as BufferSource))}`;
}

/** The v1 hash. Kept for matching stored rows, and for writes until PII_KEYRING is set. */
export async function v1LookupHash(field: LookupField, value: string, secret: string): Promise<string | null> {
  const normalised = normaliseForLookup(field, value);
  return normalised ? v1Hash(field, normalised, secret) : null;
}

/**
 * The fingerprint to store: h2 under the active kid when the keyring is set,
 * else v1, else null (no key, or nothing to fingerprint).
 */
export async function writeLookupHash(
  keys: LookupKeys,
  field: LookupField,
  value: string | null | undefined
): Promise<string | null> {
  const normalised = normaliseForLookup(field, value);
  if (!normalised) return null;
  if (keys.keyring) {
    const kid = keys.keyring.activeKid;
    return h2Hash(await hmacKey(keys.keyring, 'lookup', kid), kid, field, normalised);
  }
  if (keys.legacySecret) return v1Hash(field, normalised, keys.legacySecret);
  return null;
}

/**
 * Every fingerprint a stored row for this value may hold: h2 under each kid
 * (active first), then v1. Empty when there is nothing to look up.
 */
export async function lookupHashCandidates(
  keys: LookupKeys,
  field: LookupField,
  value: string | null | undefined
): Promise<string[]> {
  const normalised = normaliseForLookup(field, value);
  if (!normalised) return [];
  const out: string[] = [];
  if (keys.keyring) {
    for (const { kid, key } of await hmacKeysAll(keys.keyring, 'lookup')) {
      out.push(await h2Hash(key, kid, field, normalised));
    }
  }
  if (keys.legacySecret) out.push(await v1Hash(field, normalised, keys.legacySecret));
  return out;
}

/**
 * A PostgREST `in` list: each value quoted, as h2 values contain ':'. Hashes
 * are hex and kids match KID_RE, so a quote or backslash means a bug: throw
 * rather than alter the value.
 */
export function postgrestInList(values: readonly string[]): string {
  for (const v of values) {
    if (/["\\,()]/.test(v)) throw new Error('postgrestInList: unexpected character in a lookup hash');
  }
  return `(${values.map((v) => `"${v}"`).join(',')})`;
}
