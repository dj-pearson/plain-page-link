/**
 * US-693: the PII keyring parses fail-closed, never leaks key material, and
 * derives independent subkeys.
 */
import { describe, expect, it } from 'vitest';
import {
  aeadKey,
  deriveSubkeyBytes,
  describeKeyring,
  hmacKey,
  hmacKeysAll,
  keyringFromEnv,
  KeyringError,
  parseKeyring,
  PURPOSES,
  requireKeyring,
} from './keyring';

/** Deterministic, non-uniform 32-byte test keys (never real ones). */
function testBytes(seed: number): Uint8Array {
  return Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + seed * 11 + 3) & 0xff);
}
function b64(bytes: Uint8Array, urlSafe = false): string {
  const s = btoa(String.fromCharCode(...bytes));
  return urlSafe ? s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : s;
}
const A = b64(testBytes(1));
const B = b64(testBytes(2));
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** The KeyringError a call throws; fails the test if it does not throw one. */
function errorOf(fn: () => unknown): KeyringError {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(KeyringError);
  return caught as KeyringError;
}

describe('parseKeyring', () => {
  it('parses one or more kid:key entries and the active kid', () => {
    const kr = parseKeyring(`k1:${A}, k2:${B}`, 'k2');
    expect(kr.activeKid).toBe('k2');
    expect(kr.kids).toEqual(['k1', 'k2']);
  });

  it('accepts URL-safe unpadded base64 and real openssl-style output', () => {
    const bytes = testBytes(9);
    bytes[0] = 0xfb; // forces "+"/"-" in the encoding
    expect(() => parseKeyring(`k1:${b64(bytes, true)}`, 'k1')).not.toThrow();
    const random = crypto.getRandomValues(new Uint8Array(32));
    expect(() => parseKeyring(`k1:${b64(random)}`, 'k1')).not.toThrow();
  });

  it.each([
    ['empty', '  , ', 'k1', /no keys/],
    ['no separator', A, 'k1', /expected "kid:base64key"/],
    ['leading colon', `:${A}`, 'k1', /kid is invalid \(0 characters/],
    ['bad kid', `bad kid:${A}`, 'k1', /kid is invalid/],
    ['kid with a dot', `k.1:${A}`, 'k1', /kid is invalid/],
    ['17-character kid', `${'k'.repeat(17)}:${A}`, 'k1', /kid is invalid \(17 characters/],
    ['duplicate kid', `k1:${A},k1:${B}`, 'k1', /twice/],
    ['not base64', `k1:not*base64!`, 'k1', /not canonical base64/],
    ['quoted key', `k1:"${A}"`, 'k1', /not canonical base64/],
    ['whitespace inside the key', `k1:${A.slice(0, 10)} ${A.slice(10)}`, 'k1', /not canonical base64/],
    ['mixed alphabets', `k1:${A.slice(0, 40)}-+${A.slice(42)}`, 'k1', /not canonical base64/],
    ['length % 4 == 1', `k1:${A.replace(/=+$/, '')}AA`.slice(0, 3 + 45), 'k1', /not canonical base64/],
    ['bad padding', 'k1:A===', 'k1', /not canonical base64/],
    ['short key (16 bytes)', `k1:${b64(testBytes(1).slice(0, 16))}`, 'k1', /16 bytes; it must be exactly 32/],
    ['long key (48 bytes)', `k1:${btoa('x'.repeat(48))}`, 'k1', /48 bytes/],
    ['password-style secret', 'k1:correct-horse-battery-staple', 'k1', /bytes|base64/],
    ['all-zero key', `k1:${b64(new Uint8Array(32))}`, 'k1', /one repeated byte/],
    ['one repeated byte', `k1:${b64(new Uint8Array(32).fill(7))}`, 'k1', /one repeated byte/],
    ['same key under two kids', `k1:${A},k2:${A}`, 'k1', /repeats kid "k1"/],
    ['missing active kid', `k1:${A}`, undefined, /PII_ACTIVE_KID is not set/],
    ['active kid not in ring', `k1:${A}`, 'k9', /PII_ACTIVE_KID "k9" is not a kid/],
    ['too many keys', Array.from({ length: 9 }, (_, i) => `k${i}:${b64(testBytes(i + 1))}`).join(','), 'k0', /at most 8/],
  ])('refuses %s', (_name, raw, active, message) => {
    expect(errorOf(() => parseKeyring(raw, active)).message).toMatch(message);
  });

  it('refuses non-canonical base64 that atob would silently accept', () => {
    // The last base64 character carries 4 unused bits for a 32-byte key; set one.
    const canonical = A; // ends in "=" with 43 data characters
    const last = canonical[42];
    const idx = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(last);
    const tweaked = canonical.slice(0, 42) + 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[idx ^ 1] + '=';
    expect(atob(tweaked)).toBe(atob(canonical)); // same bytes...
    expect(errorOf(() => parseKeyring(`k1:${tweaked}`, 'k1')).message).toMatch(/not canonical/); // ...still refused
  });

  describe('never puts key material in an error message', () => {
    const key = A.replace(/=+$/, '');
    const probes: [string, string, string | undefined][] = [
      ['wrong length', `k1:${b64(testBytes(3).slice(0, 31))}`, 'k1'],
      ['swapped key:kid', `${A}:k2026a`, 'k2026a'],
      ['swapped, unpadded', `${key}:k2026a`, 'k2026a'],
      ['key pasted into PII_ACTIVE_KID', `k1:${A}`, A],
      ['unpadded key pasted into PII_ACTIVE_KID', `k1:${A}`, key],
      ['key pasted as kid with no key', `${key}`, 'k1'],
    ];
    it.each(probes)('%s', (_name, raw, active) => {
      const message = errorOf(() => parseKeyring(raw, active)).message;
      // No 8-character run of any key may appear.
      for (const secret of [A, key, b64(testBytes(3).slice(0, 31))]) {
        for (let i = 0; i + 8 <= secret.length; i++) expect(message).not.toContain(secret.slice(i, i + 8));
      }
    });
  });

  it('keeps raw key bytes off the returned object', () => {
    const kr = parseKeyring(`k1:${A}`, 'k1');
    expect(Object.keys(kr).sort()).toEqual(['activeKid', 'kids']);
    expect(JSON.stringify(kr)).not.toContain(A.slice(0, 8));
    expect(Object.isFrozen(kr)).toBe(true);
  });
});

describe('keyringFromEnv / requireKeyring', () => {
  const env = (vars: Record<string, string>) => (k: string) => vars[k];

  it('is null when PII_KEYRING is unset, so the legacy key still applies', () => {
    expect(keyringFromEnv(env({ PII_ENCRYPTION_KEY: 'legacy-secret-xyz' }))).toBeNull();
    expect(keyringFromEnv(env({ PII_KEYRING: '   ', PII_ACTIVE_KID: '  ' }))).toBeNull();
  });

  it('fails closed when set but invalid', () => {
    expect(() => keyringFromEnv(env({ PII_KEYRING: 'k1:short', PII_ACTIVE_KID: 'k1' }))).toThrow(KeyringError);
  });

  it('fails closed when only the active kid is set', () => {
    expect(() => keyringFromEnv(env({ PII_ACTIVE_KID: 'k1' }))).toThrow(/PII_KEYRING is not/);
  });

  it('parses a valid ring', () => {
    expect(keyringFromEnv(env({ PII_KEYRING: `k1:${A}`, PII_ACTIVE_KID: 'k1' }))?.activeKid).toBe('k1');
  });

  it('requireKeyring treats a missing ring as an error (for write paths)', () => {
    expect(() => requireKeyring(env({}))).toThrow(/refusing to write/);
    expect(requireKeyring(env({ PII_KEYRING: `k1:${A}`, PII_ACTIVE_KID: 'k1' })).activeKid).toBe('k1');
  });
});

describe('subkeys (HKDF-SHA-512)', () => {
  const kr = parseKeyring(`k1:${A},k2:${B}`, 'k1');

  it('differ per purpose', async () => {
    const out = await Promise.all(PURPOSES.map((p) => deriveSubkeyBytes(kr, p)));
    expect(new Set(out.map(hex)).size).toBe(PURPOSES.length);
    for (const b of out) expect(b).toHaveLength(32);
  });

  it('differ per kid for the same purpose', async () => {
    const [k1, k2] = await Promise.all([deriveSubkeyBytes(kr, 'pii-aead', 'k1'), deriveSubkeyBytes(kr, 'pii-aead', 'k2')]);
    expect(hex(k1)).not.toBe(hex(k2));
  });

  it('are deterministic and never equal the raw key', async () => {
    const a = await deriveSubkeyBytes(kr, 'lookup');
    expect(hex(a)).toBe(hex(await deriveSubkeyBytes(kr, 'lookup')));
    expect(hex(a)).not.toBe(hex(testBytes(1)));
  });

  it('match the RFC 5869 construction (independent HKDF-SHA-512 recomputation)', async () => {
    // Extract: PRK = HMAC-SHA512(salt, IKM); Expand: T(1) = HMAC-SHA512(PRK, info || 0x01).
    const enc = new TextEncoder();
    const hmac = async (key: Uint8Array, data: Uint8Array) => {
      const k = await crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-512' }, false, [
        'sign',
      ]);
      return new Uint8Array(await crypto.subtle.sign('HMAC', k, data as BufferSource));
    };
    const prk = await hmac(enc.encode('agentbio-keyring-v2'), testBytes(1));
    const info = enc.encode('agentbio/unsubscribe/v2');
    const t1 = await hmac(prk, new Uint8Array([...info, 1]));
    expect(hex(await deriveSubkeyBytes(kr, 'unsubscribe'))).toBe(hex(t1.slice(0, 32)));
  });

  it('refuse an unknown kid or purpose', async () => {
    await expect(deriveSubkeyBytes(kr, 'pii-aead', 'gone')).rejects.toThrow(/No key "gone"/);
    await expect(deriveSubkeyBytes(kr, 'pii-aead', A)).rejects.toThrow(/invalid value/);
    await expect(deriveSubkeyBytes(kr, 'nope' as never)).rejects.toThrow(/Unknown keyring purpose/);
  });

  it('produce working, non-extractable AES-256-GCM and HMAC-SHA-384 keys, cached per kid and purpose', async () => {
    const key = await aeadKey(kr);
    expect(key).toBe(await aeadKey(kr, 'k1'));
    expect(key).not.toBe(await aeadKey(kr, 'k2'));
    expect(key.extractable).toBe(false);
    expect((key.algorithm as AesKeyAlgorithm).length).toBe(256);
    const iv = new Uint8Array(12);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode('hi'));
    expect(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct))).toBe('hi');

    const mac = await hmacKey(kr, 'lookup');
    expect(mac.extractable).toBe(false);
    expect((mac.algorithm as HmacKeyAlgorithm).hash.name).toBe('SHA-384');
    expect(new Uint8Array(await crypto.subtle.sign('HMAC', mac, new Uint8Array([1])))).toHaveLength(48);
  });

  it('hmacKeysAll returns every kid, active first', async () => {
    const kr2 = parseKeyring(`k1:${A},k2:${B}`, 'k2');
    const all = await hmacKeysAll(kr2, 'unsubscribe');
    expect(all.map((x) => x.kid)).toEqual(['k2', 'k1']);
    expect(all[0].key).toBe(await hmacKey(kr2, 'unsubscribe'));
  });
});

describe('describeKeyring', () => {
  it('names kids but never key material', () => {
    const s = describeKeyring(parseKeyring(`k1:${A},k2:${B}`, 'k2'));
    expect(s).toBe('PII keyring: 2 key(s) [k1, k2], active k2');
    expect(s).not.toContain(A.slice(0, 8));
    expect(describeKeyring(null)).toMatch(/not configured/);
  });
});
