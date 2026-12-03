/**
 * US-704: legacy MFA backup codes (setup-mfa, verify-mfa, disable-mfa,
 * regenerate-backup-codes), in one place instead of four copies.
 *
 * Before: 8 characters from a 32-symbol set (40 bits), stored as unsalted
 * SHA-256, so a leaked table fell to ~2^40 offline guesses for every user at
 * once. Now:
 *   - new codes are 16 characters (80 bits), shown XXXX-XXXX-XXXX-XXXX;
 *   - with PII_KEYRING set they are stored as `b2.<kid>.<base64url>`:
 *     HMAC-SHA-384 under the keyring's `mfa-backup-codes` subkey, over
 *     `agentbio/mfa-backup/v2|<user id>|<code>`, so a leaked table cannot be
 *     guessed offline without the key, and a code is bound to its user;
 *   - without the keyring (the deploy window before US-694's keyring is set)
 *     they fall back to unsalted SHA-256, which an 80-bit code still survives;
 *   - stored entries in the old format keep verifying until the user
 *     regenerates or, in practice, moves to native MFA (US-085), which drops
 *     the legacy row altogether.
 * The 32-symbol set divides 256, so `byte % 32` is unbiased.
 */
import { hmacKey, type Keyring } from './keyring.ts';

export const BACKUP_CODE_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const BACKUP_CODE_LENGTH = 16;
/** Codes issued before US-704. Still accepted when stored in the old form. */
export const LEGACY_BACKUP_CODE_LENGTH = 8;
export const BACKUP_CODE_COUNT = 10;
export const V2_PREFIX = 'b2.';

const V2_RE = /^b2\.([A-Za-z0-9][A-Za-z0-9_-]{0,15})\.([A-Za-z0-9_-]+)$/;
const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]+$/;

/** What a user typed -> the canonical code (no spaces or dashes, upper case). */
export function normalizeBackupCode(input: string): string {
  return String(input ?? '').replace(/[\s-]/g, '').toUpperCase();
}

/** True when the input looks like a backup code (old or new length), not a 6-digit TOTP. */
export function isBackupCodeShaped(input: string): boolean {
  const c = normalizeBackupCode(input);
  return (c.length === BACKUP_CODE_LENGTH || c.length === LEGACY_BACKUP_CODE_LENGTH) && CODE_RE.test(c);
}

/** `count` new codes of 80 bits each, formatted XXXX-XXXX-XXXX-XXXX. */
export function generateBackupCodes(
  count = BACKUP_CODE_COUNT,
  random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)
): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = random(new Uint8Array(BACKUP_CODE_LENGTH));
    let code = '';
    for (const b of bytes) code += BACKUP_CODE_CHARSET[b % BACKUP_CODE_CHARSET.length];
    codes.push(code.match(/.{4}/g)!.join('-'));
  }
  return codes;
}

function base64Encode(bytes: ArrayBuffer): string {
  let bin = '';
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function base64url(bytes: ArrayBuffer): string {
  return base64Encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(s: string): Uint8Array | null {
  try {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function message(userId: string, code: string): Uint8Array {
  return new TextEncoder().encode(`agentbio/mfa-backup/v2|${userId}|${code}`);
}

/** The pre-US-704 stored form: base64 SHA-256 of the canonical code. */
export async function legacyBackupCodeHash(code: string): Promise<string> {
  return base64Encode(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizeBackupCode(code))));
}

/** Stored form for new codes: keyed and versioned with the keyring, legacy SHA-256 without it. */
export async function hashBackupCodes(codes: string[], userId: string, keyring: Keyring | null): Promise<string[]> {
  if (!keyring) return Promise.all(codes.map(legacyBackupCodeHash));
  const kid = keyring.activeKid;
  const key = await hmacKey(keyring, 'mfa-backup-codes', kid);
  return Promise.all(
    codes.map(async (c) => {
      const mac = await crypto.subtle.sign('HMAC', key, message(userId, normalizeBackupCode(c)) as BufferSource);
      return `${V2_PREFIX}${kid}.${base64url(mac)}`;
    })
  );
}

/**
 * The index of the stored entry this code matches, or -1. A `b2.` entry is
 * checked under the kid it names (crypto.subtle.verify, constant time); an
 * entry under a kid no longer in the ring, or any `b2.` entry without a
 * keyring, cannot match. Anything else is compared as a legacy SHA-256.
 */
export async function findBackupCode(
  input: string,
  stored: readonly string[] | null | undefined,
  userId: string,
  keyring: Keyring | null
): Promise<number> {
  if (!isBackupCodeShaped(input) || !stored?.length) return -1;
  const code = normalizeBackupCode(input);
  let legacy: string | null = null;
  for (let i = 0; i < stored.length; i++) {
    const entry = String(stored[i] ?? '');
    const v2 = V2_RE.exec(entry);
    if (v2) {
      const [, kid, mac] = v2;
      if (!keyring || !keyring.kids.includes(kid)) continue;
      const sig = fromBase64url(mac);
      if (!sig) continue;
      const key = await hmacKey(keyring, 'mfa-backup-codes', kid);
      if (await crypto.subtle.verify('HMAC', key, sig as BufferSource, message(userId, code) as BufferSource)) return i;
    } else if (!entry.startsWith(V2_PREFIX)) {
      legacy ??= await legacyBackupCodeHash(code);
      if (entry === legacy) return i;
    }
  }
  return -1;
}

/** True when any stored entry is in the pre-US-704 form (40-bit code or unkeyed hash). */
export function hasLegacyBackupCodes(stored: readonly string[] | null | undefined): boolean {
  return (stored ?? []).some((e) => !String(e).startsWith(V2_PREFIX));
}
