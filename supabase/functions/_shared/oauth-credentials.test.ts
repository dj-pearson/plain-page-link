import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OAUTH_CREDENTIAL_TABLES,
  OAUTH_TOKEN_COLUMNS,
  openOAuthTokens,
  sealOAuthTokens,
} from './oauth-credentials';
import { ENCRYPTED_FIELDS, decryptV2, encryptV2 } from './envelope';
import { parseKeyring } from './keyring';

const ROW = '7d0f2a3e-58c1-4b6e-9a51-2f9b7d3c1e40';
const OTHER_ROW = '0b6c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3';

// A test keyring built in memory; no environment is read.
const ring = parseKeyring(`t1:${Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256)).toString('base64')}`, 't1');
const enc = vi.fn((v: string | null | undefined, ctx: { field: never; rowId: string }) =>
  v === null || v === undefined || v === '' ? Promise.resolve(v) : encryptV2(v, ctx, ring)
);
const dec = vi.fn((v: string | null | undefined, ctx: { field: never; rowId: string }) =>
  typeof v === 'string' && v.startsWith('enc:v2:') ? decryptV2(v, ctx, ring) : Promise.resolve(v)
);

describe('OAuth credential tokens (US-703)', () => {
  beforeEach(() => {
    enc.mockClear();
    dec.mockClear();
  });

  it('every table and token column is a registered enc:v2 field keyed by the row id', () => {
    for (const table of OAUTH_CREDENTIAL_TABLES) {
      for (const column of OAUTH_TOKEN_COLUMNS) {
        expect(ENCRYPTED_FIELDS).toHaveProperty(`${table}.${column}`, `${table}.id`);
      }
    }
  });

  it('seals both tokens bound to the row, and opens them only for that row', async () => {
    const sealed = await sealOAuthTokens(
      'gsc_oauth_credentials',
      ROW,
      { access_token: 'ya29.access', refresh_token: '1//refresh' },
      enc
    );
    expect(sealed.access_token).toMatch(/^enc:v2:t1:/);
    expect(sealed.refresh_token).toMatch(/^enc:v2:t1:/);
    expect(JSON.stringify(sealed)).not.toContain('ya29.access');

    const opened = await openOAuthTokens('gsc_oauth_credentials', { id: ROW, ...sealed, expires_at: 'x' }, dec);
    expect(opened).toEqual({ id: ROW, access_token: 'ya29.access', refresh_token: '1//refresh', expires_at: 'x' });

    await expect(openOAuthTokens('gsc_oauth_credentials', { id: OTHER_ROW, ...sealed }, dec)).rejects.toThrow();
    // Same row, another provider's column: also refused.
    await expect(openOAuthTokens('ga4_oauth_credentials', { id: ROW, ...sealed }, dec)).rejects.toThrow();
  });

  it('leaves an absent refresh token absent, so an update does not clear it', async () => {
    const sealed = await sealOAuthTokens('gsc_oauth_credentials', ROW, { access_token: 'a', refresh_token: undefined }, enc);
    expect(Object.keys(sealed)).toEqual(['access_token']);
    const accessOnly = await sealOAuthTokens('ga4_oauth_credentials', ROW, { access_token: 'a' }, enc);
    expect('refresh_token' in accessOnly).toBe(false);
  });

  it('keeps a null refresh token null (Yandex may not issue one)', async () => {
    const sealed = await sealOAuthTokens('yandex_webmaster_oauth_credentials', ROW, { access_token: 'a', refresh_token: null }, enc);
    expect(sealed.refresh_token).toBeNull();
  });

  it('reads a row written before US-703 (plaintext) unchanged until the backfill', async () => {
    const opened = await openOAuthTokens('bing_webmaster_oauth_credentials', { id: ROW, access_token: 'plain', refresh_token: 'plain-r' }, dec);
    expect(opened.access_token).toBe('plain');
    expect(opened.refresh_token).toBe('plain-r');
  });

  it('opens only the token columns the query selected', async () => {
    const opened = await openOAuthTokens('gsc_oauth_credentials', { id: ROW, access_token: 'p', expires_at: 'e' }, dec);
    expect('refresh_token' in opened).toBe(false);
    expect(dec).toHaveBeenCalledTimes(1);
  });
});

describe('every function that touches the token columns seals and opens them (US-703)', () => {
  const FUNCTIONS = [
    'gsc-oauth',
    'gsc-fetch-properties',
    'gsc-fetch-core-web-vitals',
    'gsc-sync-data',
    'google-analytics-oauth-callback',
    'google-analytics-sync',
    'bing-webmaster-oauth-callback',
    'bing-webmaster-sync',
    'yandex-webmaster-oauth-callback',
    'yandex-webmaster-sync',
  ];

  // Each `.from('<x>_oauth_credentials')` statement, up to its terminating `;`.
  const statements = (src: string) =>
    [...src.matchAll(/\.from\('(\w+_oauth_credentials)'\)[\s\S]*?;/g)].map((m) => m[0]);

  it.each(FUNCTIONS)('%s', async (name) => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(`supabase/functions/${name}/index.ts`, 'utf-8');
    const stmts = statements(src);
    expect(stmts.length).toBeGreaterThan(0);
    for (const s of stmts) {
      if (/\.(insert|update|upsert)\(/.test(s) && /access_token|refresh_token/.test(s)) {
        expect(s, 'a token write must go through sealOAuthTokens').toContain('sealOAuthTokens(');
      }
      const selected = /\.select\('([^']*)'\)/.exec(s)?.[1];
      if (selected !== undefined && /\*|access_token|refresh_token/.test(selected) && !/\.(insert|update)\(/.test(s)) {
        expect(selected, 'a token read must select id, which binds the ciphertext').toMatch(/\*|\bid\b/);
        expect(src, 'a token read must be opened').toContain('openOAuthTokens(');
      }
    }
  });
});
