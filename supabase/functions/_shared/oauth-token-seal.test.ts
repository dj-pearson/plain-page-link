/**
 * US-713: sealing the OAuth tokens stored in plaintext before US-703. The
 * store fake mirrors apply_oauth_token_seal (20261203000713): it writes only
 * while the column still holds the plaintext that was read.
 */
import { describe, expect, it } from 'vitest';
import type { EncryptedField, FieldContext } from './envelope';
import {
  OAUTH_TOKEN_FIELDS,
  sealOAuthTokenBacklog,
  summarizeSealReport,
  type SealDeps,
  type SealStore,
} from './oauth-token-seal';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FIRST = id(0);

/** Fake envelope bound to field and row, like enc:v2. */
const deps: SealDeps = {
  encrypt: async (plain, ctx) => `enc:v2:${ctx.field}:${ctx.rowId}:${btoa(plain)}`,
  decrypt: async (value: string, ctx: FieldContext) => {
    const prefix = `enc:v2:${ctx.field}:${ctx.rowId}:`;
    if (!value.startsWith(prefix)) throw new Error('wrong row');
    return atob(value.slice(prefix.length));
  },
};

function memory(initial: Partial<Record<EncryptedField, Record<string, string | null>>>) {
  const db = new Map<EncryptedField, Map<string, string | null>>();
  for (const f of OAUTH_TOKEN_FIELDS) db.set(f, new Map(Object.entries(initial[f] ?? {})));
  let beforeApply: (() => void) | null = null;
  const store: SealStore = {
    async listPlain(field, after, limit) {
      return [...db.get(field)!.entries()]
        .filter(([rowId, v]) => v !== null && v !== '' && !v.startsWith('enc:') && (after === null || rowId > after))
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, limit)
        .map(([rowId, value]) => ({ rowId, value: value! }));
    },
    async apply(field, rows) {
      beforeApply?.();
      const col = db.get(field)!;
      const done: string[] = [];
      for (const r of rows) {
        if (col.get(r.row_id) === r.old) {
          col.set(r.row_id, r.new);
          done.push(r.row_id);
        }
      }
      return done;
    },
  };
  return { db, store, onApply: (fn: () => void) => (beforeApply = fn) };
}

describe('sealOAuthTokenBacklog (US-713)', () => {
  it('covers the 8 token columns and the SSO client secret', () => {
    expect(OAUTH_TOKEN_FIELDS).toHaveLength(9);
    expect(OAUTH_TOKEN_FIELDS).toContain('enterprise_sso_config.oidc_client_secret');
    expect(OAUTH_TOKEN_FIELDS).toContain('yandex_webmaster_oauth_credentials.refresh_token');
  });

  it('seals plaintext tokens for their own row, and a second run does nothing', async () => {
    const { db, store } = memory({
      'gsc_oauth_credentials.access_token': { [id(1)]: 'ya29.plain', [id(2)]: 'enc:v2:already' },
      'gsc_oauth_credentials.refresh_token': { [id(1)]: '1//refresh' },
      'yandex_webmaster_oauth_credentials.refresh_token': { [id(3)]: null },
    });
    const first = await sealOAuthTokenBacklog(store, deps, { startAfter: FIRST });
    expect(summarizeSealReport(first)).toBe('2 OAuth token(s) / SSO secret(s) sealed');
    const sealed = db.get('gsc_oauth_credentials.access_token')!.get(id(1))!;
    expect(sealed).toMatch(/^enc:v2:gsc_oauth_credentials\.access_token:/);
    expect(sealed).not.toContain('ya29.plain');
    expect(await deps.decrypt(sealed, { field: 'gsc_oauth_credentials.access_token', rowId: id(1) })).toBe('ya29.plain');
    expect(db.get('gsc_oauth_credentials.access_token')!.get(id(2))).toBe('enc:v2:already');
    expect(db.get('yandex_webmaster_oauth_credentials.refresh_token')!.get(id(3))).toBeNull();

    const second = await sealOAuthTokenBacklog(store, deps, { startAfter: FIRST });
    expect(summarizeSealReport(second)).toBe('0 OAuth token(s) / SSO secret(s) sealed');
  });

  it('leaves a token refreshed between the read and the write', async () => {
    const { db, store, onApply } = memory({ 'ga4_oauth_credentials.access_token': { [id(1)]: 'old-token' } });
    onApply(() => db.get('ga4_oauth_credentials.access_token')!.set(id(1), 'enc:v2:refreshed'));
    const report = await sealOAuthTokenBacklog(store, deps, { startAfter: FIRST });
    expect(report.fields['ga4_oauth_credentials.access_token']).toMatchObject({ sealed: 0, changed: 1 });
    expect(db.get('ga4_oauth_credentials.access_token')!.get(id(1))).toBe('enc:v2:refreshed');
  });

  it('does not write a value that fails the round trip, and reports no token text', async () => {
    const { db, store } = memory({ 'bing_webmaster_oauth_credentials.access_token': { [id(1)]: 'secret-token' } });
    const broken: SealDeps = { ...deps, decrypt: async () => 'something else' };
    const report = await sealOAuthTokenBacklog(store, broken, { startAfter: FIRST });
    expect(db.get('bing_webmaster_oauth_credentials.access_token')!.get(id(1))).toBe('secret-token');
    expect(report.errors).toEqual([`bing_webmaster_oauth_credentials.access_token ${id(1)}: could not seal`]);
    expect(JSON.stringify(report)).not.toContain('secret-token');
  });

  it('a field whose rows keep failing does not starve the others', async () => {
    const many = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => [id(n), `t${n}`]));
    const { db, store } = memory({
      'gsc_oauth_credentials.access_token': many,
      'yandex_webmaster_oauth_credentials.access_token': { [id(50)]: 'last' },
    });
    const failGsc: SealDeps = {
      ...deps,
      encrypt: async (plain, ctx) => (ctx.field.startsWith('gsc_') ? 'plain' : deps.encrypt(plain, ctx)),
    };
    const report = await sealOAuthTokenBacklog(store, failGsc, { startAfter: FIRST, maxRows: 9, pageSize: 2 });
    expect(report.truncated).toBe(true);
    expect(db.get('yandex_webmaster_oauth_credentials.access_token')!.get(id(50))).toMatch(/^enc:v2:/);
  });

  it('says "more next run" only when there is more', async () => {
    const { store } = memory({ 'gsc_oauth_credentials.access_token': { [id(1)]: 'a', [id(2)]: 'b' } });
    const exact = await sealOAuthTokenBacklog(store, deps, { startAfter: FIRST, maxRows: 2 * 9 });
    expect(exact.truncated).toBe(false);
    const { store: s2 } = memory({ 'gsc_oauth_credentials.access_token': { [id(1)]: 'a', [id(2)]: 'b', [id(3)]: 'c' } });
    expect((await sealOAuthTokenBacklog(s2, deps, { startAfter: FIRST, maxRows: 2 })).truncated).toBe(true);
  });

  it('wraps round from a random start', async () => {
    const { db, store } = memory({
      'gsc_oauth_credentials.refresh_token': { [id(1)]: 'a', [id(5)]: 'b', [id(9)]: 'c' },
    });
    await sealOAuthTokenBacklog(store, deps, { startAfter: id(5) });
    expect([...db.get('gsc_oauth_credentials.refresh_token')!.values()].every((v) => v!.startsWith('enc:v2:'))).toBe(true);
  });
});
