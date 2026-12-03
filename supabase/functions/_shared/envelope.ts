/**
 * US-694 (PQC 3): the enc:v2 field envelope.
 *
 *     enc:v2:<kid>:<base64url(iv[12] || ciphertext || tag[16])>
 *
 * - AES-256-GCM under the keyring's pii-aead subkey for <kid> (US-693):
 *   HKDF-SHA-512 from a random 256-bit key. No PBKDF2, so a v2 value costs one
 *   AES operation instead of a 100k-iteration key stretch.
 * - 96-bit random IV per value. At AgentBio's volume (well under 2^32 values
 *   per key) random IVs are far inside the GCM collision bound.
 * - Associated data binds the ciphertext to where it lives:
 *       agentbio/enc/v2|<kid>|<table>.<column>|<rowId>
 *   A value copied to another row, another column or another table, or with
 *   its kid header edited, fails authentication instead of decrypting. Under
 *   v1 a locked lead's ciphertext pasted into a contact opened there (US-254);
 *   under v2 it cannot open at all.
 * - AES-GCM is not key-committing. That is acceptable here because the kid in
 *   the header selects exactly one key we generated: no party can supply a
 *   second key for the same ciphertext.
 *
 * Pure (no Deno globals): the keyring is passed in. encryption.ts wires it
 * to the environment.
 */
import { aeadKey, type Keyring } from './keyring.ts';

export const V2_PREFIX = 'enc:v2:';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Every column that may hold an enc:v2 value, and what identifies its row.
 * The AAD names table and column literally, so adding one is a reviewed
 * change rather than whatever a caller passes.
 */
export const ENCRYPTED_FIELDS = {
  'leads.encrypted_email': 'leads.id',
  'leads.encrypted_phone': 'leads.id',
  'contacts.encrypted_email': 'contacts.id',
  'contacts.encrypted_phone': 'contacts.id',
  'profiles.phone': 'profiles.id',
  'user_mfa_settings.totp_secret': 'user_mfa_settings.user_id',
  // US-703: long-lived tokens to the owner's Google, Bing and Yandex accounts.
  'gsc_oauth_credentials.access_token': 'gsc_oauth_credentials.id',
  'gsc_oauth_credentials.refresh_token': 'gsc_oauth_credentials.id',
  'ga4_oauth_credentials.access_token': 'ga4_oauth_credentials.id',
  'ga4_oauth_credentials.refresh_token': 'ga4_oauth_credentials.id',
  'bing_webmaster_oauth_credentials.access_token': 'bing_webmaster_oauth_credentials.id',
  'bing_webmaster_oauth_credentials.refresh_token': 'bing_webmaster_oauth_credentials.id',
  'yandex_webmaster_oauth_credentials.access_token': 'yandex_webmaster_oauth_credentials.id',
  'yandex_webmaster_oauth_credentials.refresh_token': 'yandex_webmaster_oauth_credentials.id',
  // US-714: the enterprise SSO OIDC client secret.
  'enterprise_sso_config.oidc_client_secret': 'enterprise_sso_config.id',
} as const;
export type EncryptedField = keyof typeof ENCRYPTED_FIELDS;

/** Where a value lives: the field and its row's id (a uuid; see ENCRYPTED_FIELDS for which column). */
export interface FieldContext {
  field: EncryptedField;
  rowId: string;
}

export class EnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvelopeError';
  }
}

function checkContext(ctx: FieldContext): void {
  if (!ctx || !Object.prototype.hasOwnProperty.call(ENCRYPTED_FIELDS, ctx.field)) {
    throw new EnvelopeError(`Not an encrypted field: ${String(ctx?.field)}`);
  }
  if (typeof ctx.rowId !== 'string' || !UUID_RE.test(ctx.rowId)) {
    throw new EnvelopeError(`${ctx.field}: the row id must be a uuid`);
  }
}

export function associatedData(kid: string, ctx: FieldContext): Uint8Array {
  return new TextEncoder().encode(`agentbio/enc/v2|${kid}|${ctx.field}|${ctx.rowId.toLowerCase()}`);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) throw new EnvelopeError('enc:v2 payload is not base64url');
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '='));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export type V2Value = `enc:v2:${string}`;

export function isV2(value: unknown): value is V2Value {
  return typeof value === 'string' && value.startsWith(V2_PREFIX);
}

/** The kid an enc:v2 value was written under, or null if it is not one. */
export function v2Kid(value: string): string | null {
  if (!isV2(value)) return null;
  const rest = value.slice(V2_PREFIX.length);
  const sep = rest.indexOf(':');
  return sep > 0 ? rest.slice(0, sep) : null;
}

export async function encryptV2(plaintext: string, ctx: FieldContext, keyring: Keyring): Promise<string> {
  checkContext(ctx);
  const kid = keyring.activeKid;
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: associatedData(kid, ctx) as BufferSource, tagLength: TAG_BYTES * 8 },
      await aeadKey(keyring, kid),
      new TextEncoder().encode(plaintext)
    )
  );
  const payload = new Uint8Array(IV_BYTES + sealed.length);
  payload.set(iv);
  payload.set(sealed, IV_BYTES);
  return `${V2_PREFIX}${kid}:${toBase64Url(payload)}`;
}

/**
 * Opens an enc:v2 value for `ctx`. Throws EnvelopeError when the value is
 * malformed, names a kid the keyring no longer holds, or does not
 * authenticate for this table/column/row. It never returns the ciphertext or
 * an empty string in place of the plaintext.
 */
export async function decryptV2(value: string, ctx: FieldContext, keyring: Keyring): Promise<string> {
  checkContext(ctx);
  const kid = v2Kid(value);
  if (!kid) throw new EnvelopeError('Not an enc:v2 value');
  if (!keyring.kids.includes(kid)) {
    // Echo the kid only if it is kid-shaped; the value came from the database.
    const shown = /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(kid) ? `"${kid}"` : '(an invalid kid)';
    throw new EnvelopeError(`enc:v2 value is under kid ${shown}, which is not in PII_KEYRING`);
  }
  const payload = fromBase64Url(value.slice(V2_PREFIX.length + kid.length + 1));
  if (payload.length < IV_BYTES + TAG_BYTES) throw new EnvelopeError('enc:v2 payload is too short');
  try {
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: payload.slice(0, IV_BYTES) as BufferSource,
        additionalData: associatedData(kid, ctx) as BufferSource,
        tagLength: TAG_BYTES * 8,
      },
      await aeadKey(keyring, kid),
      payload.slice(IV_BYTES) as BufferSource
    );
    return new TextDecoder().decode(plain);
  } catch {
    throw new EnvelopeError(`enc:v2 value does not open for ${ctx.field} on this row`);
  }
}
