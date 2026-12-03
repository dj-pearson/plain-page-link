/**
 * US-714: the SSO client secret is set write-only and opened for the token
 * exchange; a value that will not open fails with an admin-facing message.
 */
import { describe, expect, it } from 'vitest';
import { parseKeyring } from './keyring';
import { decryptV2, encryptV2 } from './envelope';
import {
  MAX_SSO_SECRET_LENGTH,
  SSO_SECRET_FIELD,
  SSO_SECRET_MISSING,
  SSO_SECRET_UNREADABLE,
  openSsoClientSecret,
  parseSetSecretBody,
} from './sso-secret';

const ID = '11111111-2222-4333-8444-555555555555';
const OTHER = '11111111-2222-4333-8444-666666666666';
const key = btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 7) & 0xff)));
const RING = parseKeyring(`k1:${key}`, 'k1');
const decrypt = (v: string, ctx: { field: typeof SSO_SECRET_FIELD; rowId: string }) =>
  v.startsWith('enc:v2:') ? decryptV2(v, ctx, RING) : Promise.resolve(v);

describe('parseSetSecretBody (US-714)', () => {
  it('accepts a secret, trimmed, and treats empty or null as clear', () => {
    expect(parseSetSecretBody({ configId: ID, secret: '  s3cret ' })).toEqual({ ok: true, configId: ID, secret: 's3cret' });
    expect(parseSetSecretBody({ configId: ID, secret: '' })).toEqual({ ok: true, configId: ID, secret: null });
    expect(parseSetSecretBody({ configId: ID, secret: null })).toEqual({ ok: true, configId: ID, secret: null });
    expect(parseSetSecretBody({ configId: ID, secret: '   ' })).toEqual({ ok: true, configId: ID, secret: null });
  });

  it('refuses a bad id, a non-string, an over-long value, and ciphertext', () => {
    expect(parseSetSecretBody(null).ok).toBe(false);
    expect(parseSetSecretBody({ configId: 'nope', secret: 'x' }).ok).toBe(false);
    expect(parseSetSecretBody({ configId: ID, secret: 42 }).ok).toBe(false);
    expect(parseSetSecretBody({ configId: ID, secret: 'x'.repeat(MAX_SSO_SECRET_LENGTH + 1) }).ok).toBe(false);
    expect(parseSetSecretBody({ configId: ID, secret: 'enc:v2:k1:abc' }).ok).toBe(false);
  });
});

describe('openSsoClientSecret (US-714)', () => {
  it('opens a value sealed for its row', async () => {
    const sealed = await encryptV2('s3cret', { field: SSO_SECRET_FIELD, rowId: ID }, RING);
    expect(await openSsoClientSecret(sealed, ID, decrypt)).toEqual({ ok: true, secret: 's3cret' });
  });

  it('fails clearly, without the value, when it was sealed for another row', async () => {
    const sealed = await encryptV2('s3cret', { field: SSO_SECRET_FIELD, rowId: OTHER }, RING);
    const opened = await openSsoClientSecret(sealed, ID, decrypt);
    expect(opened).toEqual({ ok: false, message: SSO_SECRET_UNREADABLE });
    expect(JSON.stringify(opened)).not.toContain('s3cret');
  });

  it('fails when nothing is saved, or the decrypt hands back ciphertext', async () => {
    expect(await openSsoClientSecret(null, ID, decrypt)).toEqual({ ok: false, message: SSO_SECRET_MISSING });
    expect(await openSsoClientSecret('', ID, decrypt)).toEqual({ ok: false, message: SSO_SECRET_MISSING });
    expect(await openSsoClientSecret('enc:v1:zz', ID, async (v) => v)).toEqual({ ok: false, message: SSO_SECRET_UNREADABLE });
  });

  it('opens legacy plaintext as itself until the seal job reaches it', async () => {
    expect(await openSsoClientSecret('legacy', ID, decrypt)).toEqual({ ok: true, secret: 'legacy' });
  });
});
