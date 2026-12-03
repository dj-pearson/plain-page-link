/**
 * Server-side PII / secret encryption for Edge Functions (Deno).
 *
 * Mirrors the algorithm and serialized envelope used by the frontend
 * `src/lib/encryption.ts` + `src/lib/pii.ts`: AES-256-GCM with a key
 * derived via PBKDF2-SHA256 (100k iterations). The serialized form is a
 * string prefixed with `enc:v1:` followed by base64-encoded JSON of the
 * envelope, so encryptSecret/decryptSecret are migration-aware — legacy
 * plaintext values (no prefix) are returned unchanged on decrypt.
 *
 * Highly sensitive secrets (TOTP/MFA seeds, OAuth tokens) MUST be encrypted
 * at rest with this module rather than stored as plaintext.
 *
 * US-694: encryptField / decryptField (bottom of this file) are the API for
 * new code. They write enc:v2 (see envelope.ts) when PII_KEYRING is set and read
 * v1, v2 and plaintext. encryptSecret / decryptSecret are the legacy v1 path.
 *
 * Key management: the master secret comes from the PII_ENCRYPTION_KEY
 * (falls back to ENCRYPTION_KEY) Edge Function secret. Set it via
 * `supabase secrets set PII_ENCRYPTION_KEY=...`. In production this should
 * live in a secrets manager / Supabase Vault.
 */

import { decryptV2, encryptV2, isV2, type FieldContext } from './envelope.ts';
import { loadKeyring, type Keyring } from './keyring.ts';

export type { EncryptedField, FieldContext } from './envelope.ts';

const PREFIX = 'enc:v1:';
const ENCRYPTION_VERSION = 1;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const KEY_ITERATIONS = 100000;
const TAG_LENGTH = 16;

interface EncryptedEnvelope {
  ciphertext: string; // base64
  iv: string; // base64(salt || iv)
  tag: string; // base64
  version: number;
}

function getMasterKey(): string {
  const key = Deno.env.get('PII_ENCRYPTION_KEY') ?? Deno.env.get('ENCRYPTION_KEY');
  if (!key || key.length < 16) {
    throw new Error(
      'PII_ENCRYPTION_KEY is missing or too short (min 16 chars); cannot encrypt secrets at rest.'
    );
  }
  return key;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const passwordKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: KEY_ITERATIONS, hash: 'SHA-256' },
    passwordKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypts a secret string and returns the serialized `enc:v1:` form.
 * Empty/nullish inputs are returned unchanged.
 */
export async function encryptSecret(plaintext: string | null | undefined): Promise<string | null | undefined> {
  if (plaintext === null || plaintext === undefined || plaintext === '') return plaintext;

  const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const key = await deriveKey(getMasterKey(), salt);

  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext))
  );
  const ciphertext = encrypted.slice(0, encrypted.length - TAG_LENGTH);
  const tag = encrypted.slice(encrypted.length - TAG_LENGTH);

  const combinedIV = new Uint8Array(salt.length + iv.length);
  combinedIV.set(salt);
  combinedIV.set(iv, salt.length);

  const envelope: EncryptedEnvelope = {
    ciphertext: bytesToBase64(ciphertext),
    iv: bytesToBase64(combinedIV),
    tag: bytesToBase64(tag),
    version: ENCRYPTION_VERSION,
  };
  return PREFIX + btoa(unescape(encodeURIComponent(JSON.stringify(envelope))));
}

/**
 * Decrypts a value produced by encryptSecret. Legacy plaintext (no prefix)
 * is returned unchanged so reads work transparently during migration.
 */
export async function decryptSecret(value: string | null | undefined): Promise<string | null | undefined> {
  if (value === null || value === undefined || value === '') return value;
  // An enc:v2 value is bound to its row; opening it needs decryptField(value, ctx).
  if (isV2(value)) throw new Error('enc:v2 values are decrypted with decryptField(value, { field, rowId }).');
  if (!value.startsWith(PREFIX)) return value; // legacy plaintext

  const json = decodeURIComponent(escape(atob(value.slice(PREFIX.length))));
  const envelope = JSON.parse(json) as EncryptedEnvelope;

  const combinedIV = base64ToBytes(envelope.iv);
  const salt = combinedIV.slice(0, SALT_LENGTH);
  const iv = combinedIV.slice(SALT_LENGTH);
  const key = await deriveKey(getMasterKey(), salt);

  const ciphertext = base64ToBytes(envelope.ciphertext);
  const tag = base64ToBytes(envelope.tag);
  const combined = new Uint8Array(ciphertext.length + tag.length);
  combined.set(ciphertext);
  combined.set(tag, ciphertext.length);

  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, combined);
  return new TextDecoder().decode(decrypted);
}

/** True if a value is ciphertext in either envelope (enc:v1 or enc:v2). */
export function isEncrypted(value: string | null | undefined): boolean {
  return typeof value === 'string' && (value.startsWith(PREFIX) || isV2(value));
}

// ---------------------------------------------------------------------------
// US-694: field-aware encryption. New code uses encryptField / decryptField.
// ---------------------------------------------------------------------------

let keyringCache: { keyring: Keyring | null } | null = null;
let warnedNoKeyring = false;

/** The keyring for this isolate; env does not change while it runs. Throws when misconfigured. */
function keyring(): Keyring | null {
  keyringCache ??= { keyring: loadKeyring() };
  return keyringCache.keyring;
}

/** Test hook: forget the cached keyring after changing the environment. */
export function resetKeyringCacheForTests(): void {
  keyringCache = null;
  warnedNoKeyring = false;
}

/**
 * Encrypts a value for one field of one row.
 *
 * With PII_KEYRING configured (US-693) this writes enc:v2: AES-256-GCM under
 * the active kid, bound to table, column and row id. Without it, it falls back
 * to enc:v1 under PII_ENCRYPTION_KEY and warns once per isolate. That keeps
 * lead capture working through the deploy window before the owner sets the
 * keyring. The re-encryption job (US-695) moves those values to v2 later, and
 * US-697 removes the fallback. A keyring that is set but invalid throws: it
 * never silently falls back.
 */
export async function encryptField(
  plaintext: string | null | undefined,
  ctx: FieldContext
): Promise<string | null | undefined> {
  if (plaintext === null || plaintext === undefined || plaintext === '') return plaintext;
  const ring = keyring();
  if (ring) return encryptV2(plaintext, ctx, ring);
  if (!warnedNoKeyring) {
    warnedNoKeyring = true;
    console.warn('[encryption] PII_KEYRING is not set; writing legacy enc:v1. See docs/deploy/DEPLOYMENT.md §2.3.');
  }
  return encryptSecret(plaintext);
}

/**
 * Decrypts a value read from one field of one row: enc:v2 (checked against
 * the row it was read from), enc:v1 (legacy), or legacy plaintext (returned
 * unchanged). Throws when a ciphertext will not open, so callers decide
 * whether that means "no details" or an error.
 */
export async function decryptField(
  value: string | null | undefined,
  ctx: FieldContext
): Promise<string | null | undefined> {
  if (isV2(value)) {
    const ring = keyring();
    if (!ring) throw new Error('An enc:v2 value needs PII_KEYRING, which is not set.');
    return decryptV2(value, ctx, ring);
  }
  return decryptSecret(value);
}
