/**
 * US-702 (PQC 11): TOTP (RFC 6238) in one place.
 *
 * setup-mfa, verify-mfa, disable-mfa and regenerate-backup-codes each carried
 * their own copy. This is the only one now.
 *
 * HMAC-SHA1, 6 digits, 30-second steps: what every authenticator app expects
 * when it scans the otpauth:// QR code. Accepted risk (CRYPTOGRAPHY.md): HMAC
 * is not exposed to Shor's algorithm, Grover leaves a 160-bit key with ~80-bit
 * security, and a code is good for about 90 seconds.
 *
 * Base32 (RFC 4648) is implemented here rather than imported from deno.land,
 * so vitest covers the module (totp.test.ts) with the RFC 6238 test vectors.
 */

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
/** Steps either side of now that still verify (clock drift). */
export const TOTP_DRIFT_STEPS = 1;
/** 160 bits, the HMAC-SHA1 block-size recommendation of RFC 4226. */
export const TOTP_SECRET_BYTES = 20;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32, upper case, without padding (what authenticator apps read). */
export function base32Encode(bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

/** Base32 to bytes; ignores case, spaces and '=' padding. Throws on any other character. */
export function base32Decode(text: string): Uint8Array {
  const clean = text.toUpperCase().replace(/[\s=]/g, '');
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of clean) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new Error('invalid base32');
    buffer = (buffer << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
    buffer &= (1 << bits) - 1;
  }
  return Uint8Array.from(out);
}

/** A new random secret, base32-encoded. */
export function generateTotpSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(TOTP_SECRET_BYTES)));
}

/** The otpauth:// URI an authenticator app scans. Contains the secret: never log it. */
export function totpUri(secret: string, account: string, issuer = 'AgentBio'): string {
  const i = encodeURIComponent(issuer);
  return `otpauth://totp/${i}:${encodeURIComponent(account)}?secret=${secret}&issuer=${i}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
}

/** RFC 4226 HOTP for one counter value. `digits` is 6 unless a test vector needs 8. */
export async function hotp(secret: Uint8Array, counter: bigint, digits = TOTP_DIGITS): Promise<string> {
  const msg = new ArrayBuffer(8);
  new DataView(msg).setBigUint64(0, counter, false);
  const key = await crypto.subtle.importKey('raw', secret as BufferSource, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const offset = mac[mac.length - 1] & 0x0f;
  const binary =
    ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return (binary % 10 ** digits).toString().padStart(digits, '0');
}

/** The code for the step containing `unixSeconds`. */
export async function totpAt(secret: Uint8Array, unixSeconds: number, digits = TOTP_DIGITS): Promise<string> {
  return hotp(secret, BigInt(Math.floor(unixSeconds / TOTP_PERIOD_SECONDS)), digits);
}

/** Compares without stopping at the first differing character. */
function sameCode(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * True when `code` matches the current step or one either side. A code that is
 * not six digits is false. A stored secret that is not base32 throws (the
 * caller answers 500, as before US-702), so a corrupt secret is not counted
 * as the user's failed attempt and does not lock them out.
 */
export async function verifyTotp(
  secret: string,
  code: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  drift: number = TOTP_DRIFT_STEPS
): Promise<boolean> {
  if (!/^\d{6}$/.test(code)) return false;
  const bytes = base32Decode(secret);
  if (bytes.length === 0) throw new Error('empty TOTP secret');
  const step = Math.floor(nowSeconds / TOTP_PERIOD_SECONDS);
  let ok = false;
  for (let i = -drift; i <= drift; i++) {
    // Every step is checked, so the time taken does not say which one matched.
    if (sameCode(await hotp(bytes, BigInt(step + i)), code)) ok = true;
  }
  return ok;
}
