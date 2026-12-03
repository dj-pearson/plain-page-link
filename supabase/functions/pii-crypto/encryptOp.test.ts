/**
 * US-705: the browser's encrypt op seals each value for the row it is written to.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_ENCRYPT_VALUES, parseEncryptRequest, runEncrypt, type EncryptDeps } from './encryptOp';

const key = (seed: number) =>
  btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i * 31 + seed * 7 + 3) & 0xff)));
const LEAD = '6f1c2a54-9b0e-4c7f-8d2e-1a3b5c7d9e0f';
const OTHER = '0a9b8c7d-6e5f-4a3b-9c2d-1e0f2a3b4c5d';

const env: Record<string, string | undefined> = {};
let enc: typeof import('../_shared/encryption');
let deps: EncryptDeps;

beforeEach(async () => {
  for (const k of Object.keys(env)) delete env[k];
  env.PII_ENCRYPTION_KEY = 'legacy-test-secret-0123456789';
  env.PII_KEYRING = `ka:${key(1)}`;
  env.PII_ACTIVE_KID = 'ka';
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } });
  enc = await import('../_shared/encryption');
  enc.resetKeyringCacheForTests();
  deps = { encryptField: enc.encryptField, encryptSecret: enc.encryptSecret, isEncrypted: enc.isEncrypted };
});
afterEach(() => vi.unstubAllGlobals());

const parse = (body: { values?: unknown; targets?: unknown }) => {
  const r = parseEncryptRequest(body);
  if (!r.ok) throw new Error(r.message);
  return r.request;
};

describe('parseEncryptRequest', () => {
  it('accepts a request with one target per value and lowercases the row id', () => {
    const req = parse({ values: ['a', null], targets: [
      { field: 'leads.encrypted_email', rowId: LEAD.toUpperCase() },
      { field: 'leads.encrypted_phone', rowId: LEAD },
    ] });
    expect(req.targets).toEqual([
      { field: 'leads.encrypted_email', rowId: LEAD },
      { field: 'leads.encrypted_phone', rowId: LEAD },
    ]);
  });

  it('treats a values-only request as legacy', () => {
    expect(parse({ values: ['a'] }).targets).toBeNull();
  });

  it.each([
    ['a target per value', { values: ['a', 'b'], targets: [{ field: 'leads.encrypted_email', rowId: LEAD }] }],
    ['an allowed field (MFA secrets are server-only)', { values: ['a'], targets: [{ field: 'user_mfa_settings.totp_secret', rowId: LEAD }] }],
    ['a field the dashboard encrypts (profiles.phone is plaintext, US-706)', { values: ['a'], targets: [{ field: 'profiles.phone', rowId: LEAD }] }],
    ['a known field', { values: ['a'], targets: [{ field: 'leads.notes', rowId: LEAD }] }],
    ['a uuid row id', { values: ['a'], targets: [{ field: 'leads.encrypted_email', rowId: 'not-a-uuid' }] }],
    ['an array of targets', { values: ['a'], targets: 'leads.encrypted_email' }],
    ['strings or null as values', { values: [5] }],
    ['an array of values', { values: 'a' }],
    ['at most the cap', { values: Array(MAX_ENCRYPT_VALUES + 1).fill('a') }],
  ])('requires %s', (_why, body) => {
    expect(parseEncryptRequest(body as never).ok).toBe(false);
  });
});

describe('runEncrypt', () => {
  it('seals targeted values as enc:v2 bound to their row', async () => {
    const ctx = { field: 'leads.encrypted_email' as const, rowId: LEAD };
    const [v] = await runEncrypt(parse({ values: ['jane@example.com'], targets: [ctx] }), deps);
    expect(v).toMatch(/^enc:v2:ka:/);
    expect(await enc.decryptField(v, ctx)).toBe('jane@example.com');
    // Not on another row, nor in another column of the same row.
    await expect(enc.decryptField(v, { ...ctx, rowId: OTHER })).rejects.toThrow();
    await expect(enc.decryptField(v, { field: 'contacts.encrypted_email', rowId: LEAD })).rejects.toThrow();
  });

  it('binds to the row, not the caller: what a teammate writes for a lead opens for the lead', async () => {
    const ctx = { field: 'leads.encrypted_phone' as const, rowId: LEAD };
    const [v] = await runEncrypt(parse({ values: ['555-0100'], targets: [ctx] }), deps);
    // The owner's decrypt names only the lead and column, never who wrote it.
    expect(await enc.decryptField(v, { field: 'leads.encrypted_phone', rowId: LEAD })).toBe('555-0100');
  });

  it('keeps the legacy values-only request on enc:v1', async () => {
    const [v] = await runEncrypt(parse({ values: ['555'] }), deps);
    expect(v).toMatch(/^enc:v1:/);
    expect(await enc.decryptSecret(v)).toBe('555');
  });

  it('passes null and empty strings through, in position', async () => {
    const t = { field: 'contacts.encrypted_email', rowId: LEAD };
    const out = await runEncrypt(parse({ values: [null, '', 'x'], targets: [t, t, t] }), deps);
    expect(out[0]).toBeNull();
    expect(out[1]).toBe('');
    expect(out[2]).toMatch(/^enc:v2:/);
  });

  it('fails closed when a value comes back unencrypted', async () => {
    const leaky: EncryptDeps = { ...deps, encryptField: async (v) => v };
    await expect(
      runEncrypt(parse({ values: ['plain'], targets: [{ field: 'contacts.encrypted_phone', rowId: LEAD }] }), leaky)
    ).rejects.toThrow('did not come back encrypted');
  });

  it('writes enc:v1 through encryptField until the keyring is set', async () => {
    delete env.PII_KEYRING;
    delete env.PII_ACTIVE_KID;
    enc.resetKeyringCacheForTests();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const [v] = await runEncrypt(parse({ values: ['x'], targets: [{ field: 'contacts.encrypted_phone', rowId: LEAD }] }), deps);
    expect(v).toMatch(/^enc:v1:/);
  });
});
