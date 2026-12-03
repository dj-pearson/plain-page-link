/**
 * US-693 (PQC 2): the versioned PII keyring.
 *
 * Before this, one password-style secret (PII_ENCRYPTION_KEY, at least 16
 * characters) did three jobs: it was stretched with PBKDF2 into the AES key, and
 * it was also the key material for the lead/contact lookup HMACs and the
 * marketing unsubscribe HMAC. It had no key id. Rotating it would have broken
 * every lookup hash and every unsubscribe link already sent, so in practice it
 * could never be rotated.
 *
 * The keyring fixes the key side of that:
 *
 *  - PII_KEYRING holds one or more *random* 256-bit keys, each with a key id:
 *        PII_KEYRING="k2026a:<base64 of 32 bytes>,k2027a:<base64 of 32 bytes>"
 *    Generate a key with `openssl rand -base64 32`.
 *  - PII_ACTIVE_KID names the key new data is written under. Every other key
 *    is kept only so older data still reads.
 *  - Nothing uses a keyring key directly. Each purpose gets its own subkey via
 *    HKDF-SHA-512 with a distinct info label, so the AEAD key, the lookup-hash
 *    key and the unsubscribe key are independent: knowing one reveals nothing
 *    about another, and one purpose can move to a new kid without the others.
 *
 * Why HKDF and not PBKDF2: the input is already a uniformly random 256-bit
 * key, so stretching adds no security, only cost (pii-crypto's batch caps
 * exist because of it). HKDF-SHA-512 is the NIST SP 800-56C extract-then-expand
 * construction. 256-bit outputs keep about 128-bit strength under Grover,
 * which meets CNSA 2.0.
 *
 * Validation fails closed. A keyring that is set but malformed throws, rather
 * than letting a function quietly fall back to the legacy key and write data
 * nobody can rotate. An unset PII_KEYRING returns null, which lets the legacy
 * enc:v1 path keep working until US-694 moves writes over.
 *
 * Error messages never contain key material. A value is echoed only when it
 * has already passed the kid syntax check, so a swapped "key:kid" entry or a
 * key pasted into PII_ACTIVE_KID is described by position and length only.
 *
 * Raw key bytes are held in a module-private WeakMap, not on the Keyring object,
 * so logging or serialising a Keyring can never print them. Derived CryptoKeys
 * are non-extractable and cached per (kid, purpose) for batch callers.
 *
 * Pure apart from loadKeyring(), the one function that reads Deno.env; tests
 * call keyringFromEnv with their own getter.
 */

export const KEY_BYTES = 32;
export const MAX_KEYS = 8;
const KID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/;
const HKDF_SALT = new TextEncoder().encode('agentbio-keyring-v2');

/** Every purpose a subkey can be derived for. Adding one is a reviewed change. */
export const PURPOSES = ['pii-aead', 'lookup', 'unsubscribe', 'oauth-state', 'mfa-backup-codes'] as const;
export type Purpose = (typeof PURPOSES)[number];
export type MacPurpose = Exclude<Purpose, 'pii-aead'>;

export function hkdfInfo(purpose: Purpose): Uint8Array {
  return new TextEncoder().encode(`agentbio/${purpose}/v2`);
}

export class KeyringError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyringError';
  }
}

export interface Keyring {
  readonly activeKid: string;
  /** Every kid, in PII_KEYRING order. Callers that verify (MACs, old data) may need all of them. */
  readonly kids: readonly string[];
}

/** Raw key bytes, reachable only from this module. */
const RAW = new WeakMap<Keyring, ReadonlyMap<string, Uint8Array>>();
/** Derived CryptoKeys per keyring, keyed `${kid}/${purpose}`. */
const DERIVED = new WeakMap<Keyring, Map<string, Promise<CryptoKey>>>();

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/**
 * Strict base64: one alphabet per value (standard, or URL-safe), optional
 * correct padding, and canonical (re-encoding gives the same string, so unused
 * trailing bits are zero). Anything else is refused rather than guessed at.
 */
function decodeBase64Strict(value: string, where: string): Uint8Array {
  const bad = new KeyringError(`PII_KEYRING ${where}: the key is not canonical base64.`);
  const urlSafe = /[-_]/.test(value);
  if (urlSafe && /[+/]/.test(value)) throw bad;
  const std = urlSafe ? value.replace(/-/g, '+').replace(/_/g, '/') : value;
  const unpadded = std.replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]+$/.test(unpadded) || unpadded.length % 4 === 1) throw bad;
  if (std.length !== unpadded.length && std.length % 4 !== 0) throw bad; // padding present but wrong
  const padded = unpadded.padEnd(Math.ceil(unpadded.length / 4) * 4, '=');
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw bad;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (encodeBase64(bytes).replace(/=+$/, '') !== unpadded) throw bad;
  return bytes;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** A kid is echoed in messages only once it is known to be kid-shaped. */
function showKid(kid: string): string {
  return KID_RE.test(kid) ? `"${kid}"` : `(an invalid value, ${kid.length} characters)`;
}

/**
 * Parse PII_KEYRING + PII_ACTIVE_KID. Throws KeyringError on anything that is
 * not exactly right. Error messages never contain key material.
 */
export function parseKeyring(raw: string, activeKid: string | undefined): Keyring {
  const entries = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (entries.length === 0) throw new KeyringError('PII_KEYRING is set but holds no keys.');
  if (entries.length > MAX_KEYS) {
    throw new KeyringError(`PII_KEYRING holds ${entries.length} keys; at most ${MAX_KEYS}. Retire old kids.`);
  }

  const keys = new Map<string, Uint8Array>();
  entries.forEach((entry, i) => {
    const where = `entry ${i + 1}`;
    const sep = entry.indexOf(':');
    if (sep < 0) throw new KeyringError(`PII_KEYRING ${where}: expected "kid:base64key" (entries separated by commas).`);
    const kid = entry.slice(0, sep).trim();
    const material = entry.slice(sep + 1).trim();
    if (!KID_RE.test(kid)) {
      throw new KeyringError(
        `PII_KEYRING ${where}: the kid is invalid (${kid.length} characters; 1-16 letters, digits, "_" or "-", starting with a letter or digit). Is the entry written "kid:key", in that order?`
      );
    }
    if (keys.has(kid)) throw new KeyringError(`PII_KEYRING lists kid "${kid}" twice.`);
    const bytes = decodeBase64Strict(material, `kid "${kid}"`);
    if (bytes.length !== KEY_BYTES) {
      throw new KeyringError(
        `PII_KEYRING kid "${kid}": the key is ${bytes.length} bytes; it must be exactly ${KEY_BYTES} (openssl rand -base64 32).`
      );
    }
    if (bytes.every((b) => b === bytes[0])) {
      throw new KeyringError(`PII_KEYRING kid "${kid}": the key is one repeated byte, not a random key.`);
    }
    for (const [other, otherBytes] of keys) {
      if (sameBytes(bytes, otherBytes)) throw new KeyringError(`PII_KEYRING kid "${kid}" repeats kid "${other}"'s key.`);
    }
    keys.set(kid, bytes);
  });

  const active = activeKid?.trim();
  if (!active) throw new KeyringError('PII_ACTIVE_KID is not set; it must name one kid in PII_KEYRING.');
  if (!keys.has(active)) throw new KeyringError(`PII_ACTIVE_KID ${showKid(active)} is not a kid in PII_KEYRING.`);

  const keyring: Keyring = Object.freeze({ activeKid: active, kids: Object.freeze([...keys.keys()]) });
  RAW.set(keyring, keys);
  return keyring;
}

/**
 * The keyring from the environment, or null when PII_KEYRING is not set (the
 * legacy PII_ENCRYPTION_KEY path still applies). Throws when it is set but
 * invalid, so a misconfiguration surfaces instead of silently writing legacy data.
 *
 * US-694 note: once enc:v2 writes ship, a write path must treat null as an
 * error (see requireKeyring), or an env var lost on redeploy would quietly send
 * writes back to enc:v1.
 */
export function keyringFromEnv(get: (name: string) => string | undefined): Keyring | null {
  const raw = get('PII_KEYRING');
  if (raw === undefined || raw.trim() === '') {
    if (get('PII_ACTIVE_KID')?.trim()) {
      throw new KeyringError('PII_ACTIVE_KID is set but PII_KEYRING is not.');
    }
    return null;
  }
  return parseKeyring(raw, get('PII_ACTIVE_KID'));
}

/** As keyringFromEnv, but a missing keyring is an error. For write paths. */
export function requireKeyring(get: (name: string) => string | undefined): Keyring {
  const keyring = keyringFromEnv(get);
  if (!keyring) throw new KeyringError('PII_KEYRING is not set; refusing to write data without the keyring.');
  return keyring;
}

/**
 * keyringFromEnv over the real Deno environment, for function code. The two
 * names are read literally so src/env-example.test.ts sees them.
 */
export function loadKeyring(): Keyring | null {
  const env: Record<string, string | undefined> = {
    PII_KEYRING: Deno.env.get('PII_KEYRING'),
    PII_ACTIVE_KID: Deno.env.get('PII_ACTIVE_KID'),
  };
  return keyringFromEnv((name) => env[name]);
}

function keyBytes(keyring: Keyring, kid: string): Uint8Array {
  const bytes = RAW.get(keyring)?.get(kid);
  if (!bytes) throw new KeyringError(`No key ${showKid(kid)} in PII_KEYRING; was it retired too early?`);
  return bytes;
}

/**
 * 32 bytes of subkey for `purpose` under `kid` (default: the active kid),
 * HKDF-SHA-512. Exposed for tests and interop checks; production code uses
 * aeadKey / hmacKey, which never hand out bytes.
 */
export async function deriveSubkeyBytes(keyring: Keyring, purpose: Purpose, kid = keyring.activeKid): Promise<Uint8Array> {
  if (!PURPOSES.includes(purpose)) throw new KeyringError(`Unknown keyring purpose "${String(purpose)}".`);
  const ikm = await crypto.subtle.importKey('raw', keyBytes(keyring, kid) as BufferSource, 'HKDF', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-512', salt: HKDF_SALT as BufferSource, info: hkdfInfo(purpose) as BufferSource },
    ikm,
    KEY_BYTES * 8
  );
  return new Uint8Array(bits);
}

function cached(keyring: Keyring, id: string, make: () => Promise<CryptoKey>): Promise<CryptoKey> {
  let cache = DERIVED.get(keyring);
  if (!cache) DERIVED.set(keyring, (cache = new Map()));
  let key = cache.get(id);
  if (!key) {
    key = make();
    cache.set(id, key);
    key.catch(() => cache?.delete(id));
  }
  return key;
}

/** Non-extractable AES-256-GCM key for the pii-aead purpose. */
export function aeadKey(keyring: Keyring, kid = keyring.activeKid): Promise<CryptoKey> {
  return cached(keyring, `${kid}/pii-aead`, async () => {
    const bytes = await deriveSubkeyBytes(keyring, 'pii-aead', kid);
    return crypto.subtle.importKey('raw', bytes as BufferSource, { name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
  });
}

/**
 * Non-extractable HMAC-SHA-384 key (CNSA 2.0 hash) for a MAC purpose.
 * Values a MAC produces should carry the kid (e.g. `h2:<kid>:...`) so they can
 * be verified after the active kid changes; see hmacKeysAll.
 */
export function hmacKey(keyring: Keyring, purpose: MacPurpose, kid = keyring.activeKid): Promise<CryptoKey> {
  return cached(keyring, `${kid}/${purpose}`, async () => {
    const bytes = await deriveSubkeyBytes(keyring, purpose, kid);
    return crypto.subtle.importKey('raw', bytes as BufferSource, { name: 'HMAC', hash: 'SHA-384' }, false, [
      'sign',
      'verify',
    ]);
  });
}

/** The MAC key for `purpose` under every kid, active first: for lookups and verifying old tokens. */
export async function hmacKeysAll(keyring: Keyring, purpose: MacPurpose): Promise<{ kid: string; key: CryptoKey }[]> {
  const order = [keyring.activeKid, ...keyring.kids.filter((k) => k !== keyring.activeKid)];
  return Promise.all(order.map(async (kid) => ({ kid, key: await hmacKey(keyring, purpose, kid) })));
}

/** Safe-to-log description: kids and which is active, never key material. */
export function describeKeyring(keyring: Keyring | null): string {
  if (!keyring) return 'PII keyring: not configured (legacy PII_ENCRYPTION_KEY only)';
  return `PII keyring: ${keyring.kids.length} key(s) [${keyring.kids.join(', ')}], active ${keyring.activeKid}`;
}
