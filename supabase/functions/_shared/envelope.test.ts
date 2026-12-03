/**
 * US-694: enc:v2 — AES-256-GCM under a keyring subkey, with the kid in the
 * header and the field + row bound as associated data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { associatedData, decryptV2, encryptV2, EnvelopeError, isV2, v2Kid, type FieldContext } from './envelope';
import { parseKeyring } from './keyring';

const key = (seed: number) =>
  btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + seed * 13 + 5) & 0xff)));
const RING_A = parseKeyring(`ka:${key(1)}`, 'ka');
const RING_AB = parseKeyring(`ka:${key(1)},kb:${key(2)}`, 'kb');
const LEAD = '6f1c2a54-9b0e-4c7f-8d2e-1a3b5c7d9e0f';
const OTHER = '0a9b8c7d-6e5f-4a3b-9c2d-1e0f2a3b4c5d';
const at = (field: FieldContext['field'], rowId = LEAD): FieldContext => ({ field, rowId });

describe('enc:v2 envelope', () => {
  it('round-trips, and the format is enc:v2:<kid>:<base64url>', async () => {
    const v = await encryptV2('jane@example.com', at('leads.encrypted_email'), RING_A);
    expect(v).toMatch(/^enc:v2:ka:[A-Za-z0-9_-]+$/);
    expect(isV2(v)).toBe(true);
    expect(v2Kid(v)).toBe('ka');
    expect(v).not.toContain('jane');
    expect(await decryptV2(v, at('leads.encrypted_email'), RING_A)).toBe('jane@example.com');
  });

  it('uses a fresh IV for every value', async () => {
    const ctx = at('leads.encrypted_phone');
    const [a, b] = await Promise.all([encryptV2('555', ctx, RING_A), encryptV2('555', ctx, RING_A)]);
    expect(a).not.toBe(b);
  });

  it('handles unicode and long values', async () => {
    const s = 'Zoë 🏡 '.repeat(500);
    expect(await decryptV2(await encryptV2(s, at('contacts.encrypted_email'), RING_A), at('contacts.encrypted_email'), RING_A)).toBe(s);
  });

  it('writes under the active kid and still reads older kids', async () => {
    const old = await encryptV2('x', at('profiles.phone'), RING_A); // ka active
    const fresh = await encryptV2('y', at('profiles.phone'), RING_AB); // kb active
    expect(v2Kid(fresh)).toBe('kb');
    expect(await decryptV2(old, at('profiles.phone'), RING_AB)).toBe('x');
  });

  describe('a value only opens where it was written (AAD)', () => {
    let value: string;
    beforeEach(async () => {
      value = await encryptV2('secret', at('leads.encrypted_email'), RING_A);
    });

    it.each([
      ['another row', at('leads.encrypted_email', OTHER)],
      ['another column', at('leads.encrypted_phone')],
      ['another table (lead ciphertext pasted into a contact, US-254)', at('contacts.encrypted_email')],
    ])('refuses %s', async (_n, ctx) => {
      await expect(decryptV2(value, ctx, RING_A)).rejects.toThrow(EnvelopeError);
    });

    it('accepts an upper-case row id for the same row', async () => {
      expect(await decryptV2(value, at('leads.encrypted_email', LEAD.toUpperCase()), RING_A)).toBe('secret');
    });

    it('refuses an edited kid header, even when that kid exists', async () => {
      const ring = parseKeyring(`ka:${key(1)},kb:${key(1).replace(/^./, (c) => (c === 'A' ? 'B' : 'A'))}`, 'ka');
      const v = await encryptV2('secret', at('leads.encrypted_email'), ring);
      await expect(decryptV2(v.replace('enc:v2:ka:', 'enc:v2:kb:'), at('leads.encrypted_email'), ring)).rejects.toThrow(
        EnvelopeError
      );
    });

    it('refuses any flipped bit', async () => {
      const body = value.slice('enc:v2:ka:'.length);
      const flipped = body.slice(0, 20) + (body[20] === 'A' ? 'B' : 'A') + body.slice(21);
      await expect(decryptV2(`enc:v2:ka:${flipped}`, at('leads.encrypted_email'), RING_A)).rejects.toThrow(
        EnvelopeError
      );
    });
  });

  it.each([
    ['a kid the keyring no longer holds', 'enc:v2:gone:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', /not in PII_KEYRING/],
    ['a truncated payload', 'enc:v2:ka:AAAA', /too short/],
    ['a non-base64url payload', 'enc:v2:ka:@@@@', /not base64url/],
    ['no kid', 'enc:v2:', /Not an enc:v2 value/],
    ['a v1 value', 'enc:v1:eyJ9', /Not an enc:v2 value/],
  ])('fails closed on %s', async (_n, v, msg) => {
    await expect(decryptV2(v, at('leads.encrypted_email'), RING_A)).rejects.toThrow(msg);
  });

  it('does not echo a malformed kid from a stored value', async () => {
    const err = (await decryptV2('enc:v2:<script>xx:AAAA', at('leads.encrypted_email'), RING_A).catch((e) => e)) as Error;
    expect(err.message).toContain('(an invalid kid)');
    expect(err.message).not.toContain('<script>');
  });

  it('rejects a payload with a colon after the kid', async () => {
    await expect(decryptV2('enc:v2:ka:AAAA:BBBB', at('leads.encrypted_email'), RING_A)).rejects.toThrow(/base64url/);
  });

  it.each([
    ['an unknown field', { field: 'leads.notes', rowId: LEAD }],
    ['a non-uuid row id', { field: 'leads.encrypted_email', rowId: '42' }],
    ['a missing row id', { field: 'leads.encrypted_email', rowId: '' }],
  ])('refuses %s', async (_n, ctx) => {
    await expect(encryptV2('x', ctx as FieldContext, RING_A)).rejects.toThrow(EnvelopeError);
  });

  it('error messages carry no plaintext or ciphertext', async () => {
    const v = await encryptV2('top-secret-value', at('leads.encrypted_email'), RING_A);
    const err = await decryptV2(v, at('leads.encrypted_email', OTHER), RING_A).catch((e: Error) => e);
    expect(String((err as Error).message)).not.toContain('top-secret');
    expect(String((err as Error).message)).not.toContain(v.slice(10, 30));
  });

  it('binds kid, field and row in the associated data', () => {
    expect(new TextDecoder().decode(associatedData('ka', at('contacts.encrypted_phone', LEAD.toUpperCase())))).toBe(
      `agentbio/enc/v2|ka|contacts.encrypted_phone|${LEAD}`
    );
  });
});

describe('encryption.ts field API (enc:v1 compatibility, v2 when the keyring is set)', () => {
  const env: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of Object.keys(env)) delete env[k];
    env.PII_ENCRYPTION_KEY = 'legacy-test-secret-0123456789';
    vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function load() {
    const mod = await import('./encryption');
    mod.resetKeyringCacheForTests();
    return mod;
  }

  it('without PII_KEYRING, writes enc:v1 (warning once) and reads it back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { encryptField, decryptField } = await load();
    const v = await encryptField('a@b.co', at('leads.encrypted_email'));
    await encryptField('c@d.co', at('leads.encrypted_email'));
    expect(v).toMatch(/^enc:v1:/);
    expect(await decryptField(v, at('leads.encrypted_email'))).toBe('a@b.co');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('with PII_KEYRING, writes enc:v2 and still reads enc:v1 written before', async () => {
    const { encryptField, decryptField, encryptSecret, resetKeyringCacheForTests } = await load();
    const legacy = await encryptSecret('old@b.co');
    env.PII_KEYRING = `ka:${key(1)}`;
    env.PII_ACTIVE_KID = 'ka';
    resetKeyringCacheForTests();
    const v = await encryptField('new@b.co', at('contacts.encrypted_email'));
    expect(v).toMatch(/^enc:v2:ka:/);
    expect(await decryptField(v, at('contacts.encrypted_email'))).toBe('new@b.co');
    expect(await decryptField(legacy, at('contacts.encrypted_email'))).toBe('old@b.co');
    await expect(decryptField(v, at('contacts.encrypted_email', OTHER))).rejects.toThrow();
  });

  it('a keyring that is set but invalid throws instead of falling back to v1', async () => {
    env.PII_KEYRING = 'ka:short';
    env.PII_ACTIVE_KID = 'ka';
    const { encryptField } = await load();
    await expect(encryptField('a@b.co', at('leads.encrypted_email'))).rejects.toThrow(/PII_KEYRING/);
  });

  it('after an invalid-keyring throw, the next call throws again (no stale fallback)', async () => {
    env.PII_KEYRING = 'ka:short';
    env.PII_ACTIVE_KID = 'ka';
    const { encryptField } = await load();
    await expect(encryptField('a', at('leads.encrypted_email'))).rejects.toThrow(/PII_KEYRING/);
    await expect(encryptField('b', at('leads.encrypted_email'))).rejects.toThrow(/PII_KEYRING/);
  });

  it('reading enc:v2 without the keyring fails closed', async () => {
    env.PII_KEYRING = `ka:${key(1)}`;
    env.PII_ACTIVE_KID = 'ka';
    const { encryptField, decryptField, resetKeyringCacheForTests } = await load();
    const v = await encryptField('a@b.co', at('leads.encrypted_email'));
    delete env.PII_KEYRING;
    delete env.PII_ACTIVE_KID;
    resetKeyringCacheForTests();
    await expect(decryptField(v, at('leads.encrypted_email'))).rejects.toThrow(/needs PII_KEYRING/);
  });

  it('the legacy decryptSecret refuses enc:v2 rather than mis-handling it', async () => {
    env.PII_KEYRING = `ka:${key(1)}`;
    env.PII_ACTIVE_KID = 'ka';
    const { encryptField, decryptSecret } = await load();
    const v = await encryptField('a@b.co', at('leads.encrypted_email'));
    await expect(decryptSecret(v)).rejects.toThrow(/decryptField/);
  });

  it('passes empty values and legacy plaintext through, and isEncrypted knows both envelopes', async () => {
    env.PII_KEYRING = `ka:${key(1)}`;
    env.PII_ACTIVE_KID = 'ka';
    const { encryptField, decryptField, isEncrypted } = await load();
    expect(await encryptField('', at('leads.encrypted_email'))).toBe('');
    expect(await encryptField(null, at('leads.encrypted_email'))).toBeNull();
    expect(await decryptField('plain@old.row', at('leads.encrypted_email'))).toBe('plain@old.row');
    expect(isEncrypted(await encryptField('x', at('leads.encrypted_email')))).toBe(true);
    expect(isEncrypted('enc:v1:abc')).toBe(true);
    expect(isEncrypted('plain')).toBe(false);
  });
});
