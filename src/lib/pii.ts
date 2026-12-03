/**
 * PII Encryption Helpers
 *
 * Encrypts/decrypts individual PII string fields (phone numbers, emails) for
 * storage at rest. The serialized form is a string prefixed with `enc:v1:`
 * followed by base64-encoded JSON of the AES-256-GCM envelope. The prefix lets
 * decryptPII() tell encrypted values from legacy plaintext during the gradual
 * migration period (US-016).
 *
 * Key management (US-066): the crypto happens in the `pii-crypto` Edge
 * Function, which holds the master secret as the PII_ENCRYPTION_KEY function
 * secret. It used to happen here, keyed from VITE_PII_ENCRYPTION_KEY — but Vite
 * inlines every VITE_-prefixed value into the production bundle, so that key
 * was publicly downloadable and the ciphertext was obfuscation rather than
 * encryption. Nothing in this module can decrypt anything on its own now, which
 * is the point.
 *
 * The envelope format did not change, so values written under the old scheme
 * still decrypt.
 */

import { callEdgeFunction } from '@/lib/edgeFunctions';

/** enc:v1 (legacy PBKDF2 envelope) and enc:v2 (US-694, keyring + row-bound AAD). */
const PII_PREFIXES = ['enc:v1:', 'enc:v2:'] as const;

type Nullable<T> = T | null | undefined;

function isEmpty(value: Nullable<string>): value is null | undefined | '' {
  return value === null || value === undefined || value === '';
}

/**
 * One call to pii-crypto on functions.agentbio.net, in the { data, error }
 * shape the helpers below were written against.
 *
 * US-622: these calls used supabase.functions.invoke, which posts to
 * ${VITE_SUPABASE_URL}/functions/v1. Nothing public routes there (US-611 found
 * every review submission failing the same way), so in production lead and
 * contact details never decrypted and a phone number could not be encrypted
 * for saving. callEdgeFunction goes to VITE_FUNCTIONS_URL, the router that
 * serves every function, with the caller's JWT.
 */
async function invokePiiCrypto<T>(
  body: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ data: T | null; error: Error | null }> {
  try {
    const data = await callEdgeFunction<T>('pii-crypto', { body, auth: true, signal });
    return { data, error: null };
  } catch (error) {
    return { data: null, error: error instanceof Error ? error : new Error(String(error)) };
  }
}

/** True if a string looks like an encryptPII() output. */
export function isEncryptedPII(value: Nullable<string>): boolean {
  return typeof value === 'string' && PII_PREFIXES.some((prefix) => value.startsWith(prefix));
}

/**
 * One round trip to pii-crypto. Callers are expected to have filtered out
 * values needing no work — see the batch helpers below.
 */
async function callPiiCrypto(op: 'encrypt', values: (string | null)[], targets: PIITarget[]) {
  const { data, error } = await invokePiiCrypto<{ values: (string | null)[] }>({
    op,
    values,
    targets,
  });

  if (error || !data?.values || data.values.length !== values.length) {
    // Fail closed on encrypt (the caller must not silently write plaintext into
    // an encrypted_* column) and open on decrypt (one unreachable call should
    // not blank a list). Both are handled by the callers below.
    throw error ?? new Error('pii-crypto returned an unexpected response');
  }
  return data.values;
}

/** The encrypted columns the dashboard writes (pii-crypto's BROWSER_ENCRYPT_FIELDS). */
export type PIIField =
  | 'leads.encrypted_email'
  | 'leads.encrypted_phone'
  | 'contacts.encrypted_email'
  | 'contacts.encrypted_phone';

/**
 * Where a value will be stored (US-705). pii-crypto seals it for that column
 * and row (enc:v2), so it opens only there. On an insert, choose the row id
 * with crypto.randomUUID() and insert with it.
 */
export interface PIITarget {
  field: PIIField;
  rowId: string;
}

/**
 * Encrypts a batch of PII strings, each for the row and column it will be
 * stored in (`targets[i]` for `values[i]`), preserving positions. Values that
 * need no work (null/undefined/empty) never leave the browser.
 */
export async function encryptPIIBatch(
  values: Nullable<string>[],
  targets: PIITarget[]
): Promise<(string | null)[]> {
  if (targets.length !== values.length)
    throw new Error('encryptPIIBatch needs one target per value');
  const out: (string | null)[] = values.map((v) => (isEmpty(v) ? (v ?? null) : null));
  const idx: number[] = [];
  const payload: string[] = [];
  const payloadTargets: PIITarget[] = [];

  values.forEach((v, i) => {
    if (!isEmpty(v)) {
      idx.push(i);
      payload.push(v);
      payloadTargets.push(targets[i]);
    }
  });
  if (payload.length === 0) return out;

  const encrypted = await callPiiCrypto('encrypt', payload, payloadTargets);
  // US-694: never write what came back unless it is ciphertext. An older
  // pii-crypto echoed the plaintext back for a value it failed to encrypt.
  if (encrypted.some((v) => !isEncryptedPII(v))) {
    throw new Error('pii-crypto returned a value that is not encrypted; refusing to save it');
  }
  idx.forEach((target, k) => {
    out[target] = encrypted[k];
  });
  return out;
}

/** A lead's contact details, as pii-crypto returns them. */
export interface DecryptedLeadContact {
  id: string;
  email: string | null;
  phone: string | null;
  /** Past the plan's monthly lead allowance: no details were returned. */
  locked?: boolean;
  /** US-707: fields that held a value which would not decrypt; those come back null. */
  undecryptable?: ('email' | 'phone')[];
}

/**
 * US-707: never let ciphertext through to the UI, even from a pii-crypto that
 * predates the fix (the browser ships before the function is redeployed). A
 * value still in an envelope is nulled and named in `undecryptable`, so the
 * form cannot save it back encrypted a second time.
 */
export function withoutCiphertext<T extends DecryptedLeadContact>(row: T): T {
  const bad = (['email', 'phone'] as const).filter((f) => isEncryptedPII(row[f] ?? null));
  if (bad.length === 0) return row;
  const undecryptable = Array.from(new Set([...(row.undecryptable ?? []), ...bad]));
  const out: T = { ...row, undecryptable };
  for (const f of bad) out[f] = null;
  return out;
}

/**
 * Decrypts the contact details of leads the caller owns, addressed by id.
 *
 * US-119: this used to be `decryptPIIBatch(values)` — it posted raw ciphertext
 * and got plaintext back, for any valid JWT, with no check that the caller
 * could ever have read those rows. audit_table_change stores to_jsonb(NEW) for
 * `leads`, so audit_logs holds a copy of every ciphertext ever written; a
 * caller who obtained one could bring it here to be opened. Naming rows instead
 * of values removes the primitive: the function reads the rows itself and
 * filters them to the caller.
 *
 * Ids the caller does not own are absent from the result rather than being an
 * error — the caller zips by id, and an absent row reads as "no contact
 * details".
 *
 * Never throws: an unreachable function returns an empty map, and the callers
 * fall back to showing the row without contact details rather than failing the
 * whole list.
 */
export async function decryptLeadContacts(
  leadIds: string[]
): Promise<Map<string, DecryptedLeadContact>> {
  const out = new Map<string, DecryptedLeadContact>();
  const ids = Array.from(new Set(leadIds.filter((id): id is string => !!id)));
  if (ids.length === 0) return out;

  try {
    const { data, error } = await invokePiiCrypto<{ leads: DecryptedLeadContact[] }>({
      op: 'decrypt_leads',
      leadIds: ids,
    });
    if (error || !data?.leads) return out;
    for (const lead of data.leads) out.set(lead.id, withoutCiphertext(lead));
  } catch {
    // Leave the map empty rather than failing the list render.
  }
  return out;
}

/** A sphere contact's details, as pii-crypto returns them. */
export type DecryptedContactDetails = DecryptedLeadContact;

/**
 * Decrypts the email and phone of contacts (the agent's sphere) the caller
 * owns, addressed by id. Same contract as decryptLeadContacts: never throws,
 * and an id the caller does not own is simply absent from the map.
 */
export async function decryptContactDetails(
  contactIds: string[]
): Promise<Map<string, DecryptedContactDetails>> {
  const out = new Map<string, DecryptedContactDetails>();
  const ids = Array.from(new Set(contactIds.filter((id): id is string => !!id)));
  if (ids.length === 0) return out;

  // pii-crypto takes at most 100 ids a call.
  for (let i = 0; i < ids.length; i += 100) {
    try {
      const { data, error } = await invokePiiCrypto<{ contacts: DecryptedContactDetails[] }>({
        op: 'decrypt_contacts',
        contactIds: ids.slice(i, i + 100),
      });
      if (error || !data?.contacts) continue;
      for (const contact of data.contacts) out.set(contact.id, withoutCiphertext(contact));
    } catch {
      // Leave these rows without details rather than failing the list render.
    }
  }
  return out;
}

/**
 * Decrypts the caller's own profile phone number.
 *
 * Takes no argument on purpose: the row is chosen by the JWT, not by the
 * caller, so there is nothing to point at somebody else's data.
 *
 * Throws when it cannot produce plaintext (US-237). It used to return null on
 * any failure, and useProfile filled the gap with the stored column — which is
 * ciphertext. The profile form then showed `enc:v1:…` as the phone number, and
 * saving ran encryptPII over the ciphertext, so the next successful decrypt
 * returned the first envelope rather than the number. A value pii-crypto hands
 * back still encrypted (corrupt, or written under a rotated key — it returns
 * those untouched) is the same failure.
 */
export async function decryptOwnProfilePhone(): Promise<string | null> {
  const { data, error } = await invokePiiCrypto<{ phone: string | null; undecryptable?: string[] }>(
    {
      op: 'decrypt_profile',
    }
  );
  if (error) throw error;
  if (!data) throw new Error('pii-crypto returned an unexpected response');
  const phone = data.phone ?? null;
  // US-707: pii-crypto now says so rather than returning the ciphertext; the
  // ciphertext check stays for a function deployed before it.
  if (data.undecryptable?.length || isEncryptedPII(phone)) {
    throw new Error('The stored phone number could not be decrypted');
  }
  return phone;
}

/**
 * Encrypts a single PII string. Returns null/undefined/empty inputs unchanged
 * so callers can pass optional fields through transparently.
 *
 * Prefer encryptPIIBatch when handling more than one value — each call is a
 * network round trip.
 */
export async function encryptPII<T extends Nullable<string>>(
  plaintext: T,
  target: PIITarget
): Promise<T | string> {
  if (isEmpty(plaintext)) return plaintext;
  const [result] = await encryptPIIBatch([plaintext], [target]);
  return result as string;
}

/** One of the caller's contacts that a lead already is (US-629). */
export interface ContactMatchForLead {
  id: string;
  first_name: string;
  last_name: string | null;
  /** The lead this contact is already linked to, if any. */
  lead_id: string | null;
  matched_on: 'email' | 'phone' | 'email_and_phone';
}

/** pii-crypto hashes a batch of contacts per call; this caps the round trips. */
const MAX_MATCH_ROUNDS = 8;

/**
 * The caller's contacts with the same email or phone as this lead, strongest
 * match first. pii-crypto compares keyed fingerprints, so nothing is
 * decrypted into the browser; a locked lead never matches.
 *
 * Contacts are fingerprinted lazily, a batch per call, so this asks again
 * while pii-crypto reports `complete: false` (a large sphere's first
 * conversion), up to a fixed number of rounds.
 *
 * Throws when pii-crypto cannot answer; the caller decides whether to go
 * ahead without the check.
 */
export async function findContactsMatchingLead(leadId: string): Promise<ContactMatchForLead[]> {
  let matches: ContactMatchForLead[] = [];
  for (let round = 0; round < MAX_MATCH_ROUNDS; round++) {
    const { data, error } = await invokePiiCrypto<{
      matches: ContactMatchForLead[];
      complete: boolean;
    }>({ op: 'match_contacts_for_lead', leadId });
    if (error) throw error;
    if (!data || !Array.isArray(data.matches)) {
      throw new Error('pii-crypto returned an unexpected response');
    }
    matches = data.matches;
    if (data.complete !== false) break;
  }
  return matches;
}

/** One of the caller's contacts that already has a typed email or phone (US-670). */
export type ContactMatchForDetails = ContactMatchForLead;

/**
 * The client form waits on this before saving, so it is held to fewer rounds
 * and a time budget; past either, the caller saves without the check.
 */
const MAX_DETAILS_ROUNDS = 3;
const DETAILS_BUDGET_MS = 8000;

/**
 * The caller's contacts that already have this email or phone, strongest
 * match first, excluding `excludeContactId` (the contact being edited).
 * pii-crypto compares keyed fingerprints; nothing is decrypted into the
 * browser.
 *
 * Throws when pii-crypto cannot answer within the budget; the form then saves
 * without the check rather than refuse to save.
 */
export async function findContactsMatchingDetails(details: {
  email?: string | null;
  phone?: string | null;
  excludeContactId?: string | null;
}): Promise<ContactMatchForDetails[]> {
  const email = details.email?.trim() || null;
  const phone = details.phone?.trim() || null;
  if (!email && !phone) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DETAILS_BUDGET_MS);
  try {
    let matches: ContactMatchForDetails[] = [];
    for (let round = 0; round < MAX_DETAILS_ROUNDS; round++) {
      const { data, error } = await invokePiiCrypto<{
        matches: ContactMatchForDetails[];
        complete: boolean;
      }>(
        {
          op: 'match_contacts_for_details',
          email,
          phone,
          excludeContactId: details.excludeContactId ?? null,
        },
        controller.signal
      );
      if (error) throw error;
      if (!data || !Array.isArray(data.matches)) {
        throw new Error('pii-crypto returned an unexpected response');
      }
      matches = data.matches;
      // A match found in an incomplete pass is already worth showing.
      if (data.complete !== false || matches.length > 0) break;
    }
    return matches;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks pii-crypto to fingerprint the caller's contacts that have none yet
 * (US-640), newest edits first, so a contact just created or edited is
 * hashed within this one request and the next lead conversion can find it.
 *
 * Fire-and-forget: never throws, and resolves to whether pii-crypto answered.
 * A miss is harmless: scheduled-maintenance hashes whatever is left, and the
 * duplicate check still hashes a batch itself before matching.
 */
export async function indexOwnContacts(): Promise<boolean> {
  const { data, error } = await invokePiiCrypto<{ hashed: number; complete: boolean }>({
    op: 'index_contacts',
  });
  return !error && !!data;
}
