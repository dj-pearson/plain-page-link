/**
 * US-693: the PII keyring parses fail-closed and derives independent subkeys.
 */
import { describe, expect, it } from 'vitest';
import {
  aeadKey,
  deriveSubkeyBytes,
  describeKeyring,
  hmacKey,
  keyringFromEnv,
  KeyringError,
  parseKeyring,
  PURPOSES,
} from './keyring';

/** Deterministic test keys (never real ones): 32 bytes filled with `fill`. */
function testKey(fill: number, urlSafe = false): string {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(32).fill(fill)));
  return urlSafe ? b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : b64;
}
const A = testKey(1);
const B = testKey(2);
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('parseKeyring', () => {
  it('parses one or more kid:key entries and the active kid', () => {
    const kr = parseKeyring(`k1:${A}, k2:${B}`, 'k2');
    expect(kr.activeKid).toBe('k2');
    expect(kr.kids).toEqual(['k1', 'k2']);
    expect(kr.keys.get('k1')).toHaveLength(32);
  });

  it('accepts URL-safe unpadded base64', () => {
    expect(parseKeyring(`k1:${testKey(0xfb, true)}`, 'k1').keys.get('k1')?.[0]).toBe(0xfb);
  });

  it.each([
    ['empty', '  , ', 'k1', /no keys/],
    ['no separator', A, 'k1', /kid:base64key/],
    ['bad kid', `bad kid:${A}`, 'bad kid', /kid .* is invalid/],
    ['kid with colon-like chars', `k.1:${A}`, 'k.1', /is invalid/],
    ['duplicate kid', `k1:${A},k1:${B}`, 'k1', /twice/],
    ['not base64', `k1:not*base64!`, 'k1', /not base64/],
    ['short key (16 bytes)', `k1:${btoa('x'.repeat(16))}`, 'k1', /16 bytes; it must be exactly 32/],
    ['long key (48 bytes)', `k1:${btoa('x'.repeat(48))}`, 'k1', /48 bytes/],
    ['password-style secret', 'k1:correct-horse-battery-staple', 'k1', /bytes|base64/],
    ['all-zero key', `k1:${testKey(0)}`, 'k1', /all zeros/],
    ['same key under two kids', `k1:${A},k2:${A}`, 'k1', /repeats/],
    ['missing active kid', `k1:${A}`, undefined, /PII_ACTIVE_KID is not set/],
    ['active kid not in ring', `k1:${A}`, 'k9', /not in PII_KEYRING/],
    ['too many keys', Array.from({ length: 9 }, (_, i) => `k${i}:${testKey(i + 1)}`).join(','), 'k0', /at most 8/],
  ])('refuses %s', (_name, raw, active, message) => {
    expect(() => parseKeyring(raw, active)).toThrow(KeyringError);
    expect(() => parseKeyring(raw, active)).toThrow(message);
  });

  it('never puts key material in an error message', () => {
    const secretLooking = btoa('s'.repeat(31));
    try {
      parseKeyring(`k1:${secretLooking}`, 'k1');
      expect.unreachable();
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(secretLooking);
    }
  });
});

describe('keyringFromEnv', () => {
  const env = (vars: Record<string, string>) => (k: string) => vars[k];

  it('is null when PII_KEYRING is unset, so the legacy key still applies', () => {
    expect(keyringFromEnv(env({ PII_ENCRYPTION_KEY: 'legacy-secret-xyz' }))).toBeNull();
    expect(keyringFromEnv(env({ PII_KEYRING: '   ' }))).toBeNull();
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
    expect(hex(a)).not.toBe(hex(kr.keys.get('k1')!));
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
    const prk = await hmac(enc.encode('agentbio-keyring-v2'), kr.keys.get('k1')!);
    const info = enc.encode('agentbio/unsubscribe/v2');
    const t1 = await hmac(prk, new Uint8Array([...info, 1]));
    expect(hex(await deriveSubkeyBytes(kr, 'unsubscribe'))).toBe(hex(t1.slice(0, 32)));
  });

  it('refuse an unknown kid or purpose', async () => {
    await expect(deriveSubkeyBytes(kr, 'pii-aead', 'gone')).rejects.toThrow(/No key "gone"/);
    await expect(deriveSubkeyBytes(kr, 'nope' as never)).rejects.toThrow(/Unknown keyring purpose/);
  });

  it('produce working, non-extractable AES-256-GCM and HMAC-SHA-384 keys', async () => {
    const key = await aeadKey(kr);
    expect(key.extractable).toBe(false);
    expect((key.algorithm as AesKeyAlgorithm).length).toBe(256);
    const iv = new Uint8Array(12);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode('hi'));
    expect(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct))).toBe('hi');

    const mac = await hmacKey(kr, 'lookup');
    expect((mac.algorithm as HmacKeyAlgorithm).hash.name).toBe('SHA-384');
    expect(new Uint8Array(await crypto.subtle.sign('HMAC', mac, new Uint8Array([1])))).toHaveLength(48);
  });
});

describe('describeKeyring', () => {
  it('names kids but never key material', () => {
    const s = describeKeyring(parseKeyring(`k1:${A},k2:${B}`, 'k2'));
    expect(s).toBe('PII keyring: 2 key(s) [k1, k2], active k2');
    expect(s).not.toContain(A);
    expect(describeKeyring(null)).toMatch(/not configured/);
  });
});
