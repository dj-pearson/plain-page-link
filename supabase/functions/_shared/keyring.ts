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
  readonly kids: readonly string[];
  /** Raw key bytes by kid. Never log or serialise. */
  readonly keys: ReadonlyMap<string, Uint8Array>;
}

function decodeBase64Strict(value: string, kid: string): Uint8Array {
  // Accept standard and URL-safe alphabets, padded or not; reject anything else
  // (whitespace inside, quotes pasted from a shell, a hex string, ...).
  const normalised = value.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalised)) {
    throw new KeyringError(`PII_KEYRING key "${kid}" is not base64.`);
  }
  const padded = normalised.padEnd(Math.ceil(normalised.length / 4) * 4, '=');
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new KeyringError(`PII_KEYRING key "${kid}" is not base64.`);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Parse PII_KEYRING + PII_ACTIVE_KID. Throws KeyringError on anything that is
 * not exactly right. Error messages name kids, never key material.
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
  const seen = new Set<string>();
  for (const entry of entries) {
    const sep = entry.indexOf(':');
    if (sep <= 0) throw new KeyringError('PII_KEYRING entries must be "kid:base64key", separated by commas.');
    const kid = entry.slice(0, sep).trim();
    const material = entry.slice(sep + 1).trim();
    if (!KID_RE.test(kid)) {
      throw new KeyringError(
        `PII_KEYRING kid "${kid.slice(0, 20)}" is invalid: 1-16 letters, digits, "_" or "-", starting with a letter or digit.`
      );
    }
    if (keys.has(kid)) throw new KeyringError(`PII_KEYRING lists kid "${kid}" twice.`);
    const bytes = decodeBase64Strict(material, kid);
    if (bytes.length !== KEY_BYTES) {
      throw new KeyringError(
        `PII_KEYRING key "${kid}" is ${bytes.length} bytes; it must be exactly ${KEY_BYTES} (openssl rand -base64 32).`
      );
    }
    if (bytes.every((b) => b === 0)) throw new KeyringError(`PII_KEYRING key "${kid}" is all zeros.`);
    const fingerprint = Array.from(bytes).join(',');
    if (seen.has(fingerprint)) throw new KeyringError(`PII_KEYRING key "${kid}" repeats another kid's key.`);
    seen.add(fingerprint);
    keys.set(kid, bytes);
  }

  const active = activeKid?.trim();
  if (!active) throw new KeyringError('PII_ACTIVE_KID is not set; it must name one kid in PII_KEYRING.');
  if (!keys.has(active)) throw new KeyringError(`PII_ACTIVE_KID "${active.slice(0, 20)}" is not in PII_KEYRING.`);

  return { activeKid: active, kids: [...keys.keys()], keys };
}

/**
 * The keyring from the environment, or null when PII_KEYRING is not set (the
 * legacy PII_ENCRYPTION_KEY path still applies). Throws when it is set but
 * invalid, so a misconfiguration surfaces instead of silently writing legacy data.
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
  const bytes = keyring.keys.get(kid);
  if (!bytes) throw new KeyringError(`No key "${kid.slice(0, 20)}" in PII_KEYRING; was it retired too early?`);
  return bytes;
}

/** 32 bytes of subkey for `purpose` under `kid` (default: the active kid). HKDF-SHA-512. */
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

/** Non-extractable AES-256-GCM key for the pii-aead purpose. */
export async function aeadKey(keyring: Keyring, kid = keyring.activeKid): Promise<CryptoKey> {
  const bytes = await deriveSubkeyBytes(keyring, 'pii-aead', kid);
  return crypto.subtle.importKey('raw', bytes as BufferSource, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
}

/** Non-extractable HMAC-SHA-384 key (CNSA 2.0 hash) for a MAC purpose. */
export async function hmacKey(
  keyring: Keyring,
  purpose: Exclude<Purpose, 'pii-aead'>,
  kid = keyring.activeKid
): Promise<CryptoKey> {
  const bytes = await deriveSubkeyBytes(keyring, purpose, kid);
  return crypto.subtle.importKey('raw', bytes as BufferSource, { name: 'HMAC', hash: 'SHA-384' }, false, [
    'sign',
    'verify',
  ]);
}

/** Safe-to-log description: kids and which is active, never key material. */
export function describeKeyring(keyring: Keyring | null): string {
  if (!keyring) return 'PII keyring: not configured (legacy PII_ENCRYPTION_KEY only)';
  return `PII keyring: ${keyring.kids.length} key(s) [${keyring.kids.join(', ')}], active ${keyring.activeKid}`;
}
