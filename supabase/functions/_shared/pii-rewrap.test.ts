/**
 * US-695: re-wrap enc:v1 -> enc:v2. The store is an in-memory model of
 * apply_pii_rewrap (compare-and-swap, v1 -> v2 only) and
 * duplicated_pii_ciphertexts; the crypto is real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptV2, encryptV2, type EncryptedField, type FieldContext } from './envelope';
import { parseKeyring } from './keyring';
import { REWRAP_FIELDS, rewrapPii, summarizeRewrapReport, type RewrapDeps, type RewrapStore } from './pii-rewrap';

const key = btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff)));
const RING = parseKeyring(`k1:${key}`, 'k1');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Table = Map<string, string | null>; // rowId -> value
let db: Map<EncryptedField, Table>;
let applyCalls: number;

function memoryStore(hooks: { beforeApply?: () => void; duplicatedFails?: boolean } = {}): RewrapStore {
  return {
    async listV1(field, after, upTo, limit) {
      return [...(db.get(field) ?? new Map()).entries()]
        .filter(
          ([rowId, v]) =>
            typeof v === 'string' && v.startsWith('enc:v1:') && (!after || rowId > after) && (!upTo || rowId <= upTo)
        )
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .slice(0, limit)
        .map(([rowId, value]) => ({ rowId, value: value as string }));
    },
    async duplicated(values) {
      if (hooks.duplicatedFails) throw new Error('rpc down');
      const counts = new Map<string, number>();
      for (const t of db.values()) for (const v of t.values()) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
      return new Set(values.filter((v) => (counts.get(v) ?? 0) > 1));
    },
    async apply(field, rows) {
      applyCalls++;
      hooks.beforeApply?.();
      for (const r of rows) {
        if (!r.old.startsWith('enc:v1:') || !r.new.startsWith('enc:v2:')) throw new Error('refused');
      }
      const t = db.get(field)!;
      const done: string[] = [];
      for (const r of rows) {
        if (t.get(r.row_id) === r.old) {
          t.set(r.row_id, r.new);
          done.push(r.row_id);
        }
      }
      return done;
    },
  };
}

const env: Record<string, string | undefined> = {};
let deps: RewrapDeps;
let v1: (plain: string) => Promise<string>;

beforeEach(async () => {
  for (const k of Object.keys(env)) delete env[k];
  env.PII_ENCRYPTION_KEY = 'legacy-test-secret-0123456789';
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } });
  const enc = await import('./encryption');
  enc.resetKeyringCacheForTests();
  v1 = async (p) => (await enc.encryptSecret(p)) as string;
  deps = {
    decrypt: (value, ctx) => enc.decryptField(value, ctx),
    encrypt: (plain, ctx) => encryptV2(plain, ctx, RING),
    decryptV2: (value, ctx) => decryptV2(value, ctx, RING),
  };
  db = new Map(REWRAP_FIELDS.map((f) => [f, new Map()]));
  applyCalls = 0;
});
afterEach(() => vi.unstubAllGlobals());

const at = (field: EncryptedField, rowId: string): FieldContext => ({ field, rowId });
const FROM_TOP = { fieldIndex: 0, rowId: id(0) };

describe('rewrapPii', () => {
  it('moves every enc:v1 value to enc:v2 bound to its row, and a second run is a no-op', async () => {
    db.get('leads.encrypted_email')!.set(id(1), await v1('a@x.co'));
    db.get('leads.encrypted_phone')!.set(id(1), await v1('555-0101'));
    db.get('contacts.encrypted_email')!.set(id(2), await v1('c@x.co'));
    db.set('profiles.phone', new Map([[id(3), await v1('555-0303')]]));
    db.get('user_mfa_settings.totp_secret')!.set(id(4), await v1('JBSWY3DPEHPK3PXP'));
    db.get('contacts.encrypted_phone')!.set(id(5), null);

    const first = await rewrapPii(memoryStore(), deps);
    expect(first.errors).toEqual([]);
    expect(first.truncated).toBe(false);
    expect(first.fields['leads.encrypted_email']).toMatchObject({ scanned: 1, rewrapped: 1 });

    const lead = db.get('leads.encrypted_email')!.get(id(1))!;
    expect(lead).toMatch(/^enc:v2:k1:/);
    expect(await decryptV2(lead, at('leads.encrypted_email', id(1)), RING)).toBe('a@x.co');
    // Bound to its row: it does not open anywhere else.
    await expect(decryptV2(lead, at('leads.encrypted_email', id(9)), RING)).rejects.toThrow();
    expect(await decryptV2(db.get('user_mfa_settings.totp_secret')!.get(id(4))!, at('user_mfa_settings.totp_secret', id(4)), RING)).toBe(
      'JBSWY3DPEHPK3PXP'
    );
    expect(db.get('contacts.encrypted_phone')!.get(id(5))).toBeNull();
    // US-706: profiles.phone is unsealed to plaintext, never re-wrapped.
    expect(REWRAP_FIELDS).not.toContain('profiles.phone');
    expect(db.get('profiles.phone')!.get(id(3))).toMatch(/^enc:v1:/);

    const before = JSON.stringify([...db.entries()].map(([f, t]) => [f, [...t.entries()]]));
    const calls = applyCalls;
    const second = await rewrapPii(memoryStore(), deps);
    expect(Object.values(second.fields).every((r) => r!.scanned === 0)).toBe(true);
    expect(applyCalls).toBe(calls);
    expect(JSON.stringify([...db.entries()].map(([f, t]) => [f, [...t.entries()]]))).toBe(before);
    expect(summarizeRewrapReport(second)).toBe('no enc:v1 values left');
  });

  it('skips a row edited between read and write instead of clobbering it', async () => {
    db.get('contacts.encrypted_email')!.set(id(1), await v1('old@x.co'));
    db.get('contacts.encrypted_email')!.set(id(2), await v1('keep@x.co'));
    const edited = await v1('new@x.co');
    const report = await rewrapPii(
      memoryStore({ beforeApply: () => db.get('contacts.encrypted_email')!.set(id(1), edited) }),
      deps
    );
    expect(report.fields['contacts.encrypted_email']).toMatchObject({ scanned: 2, rewrapped: 1, changed: 1 });
    expect(db.get('contacts.encrypted_email')!.get(id(1))).toBe(edited);
    expect(db.get('contacts.encrypted_email')!.get(id(2))).toMatch(/^enc:v2:/);
  });

  it('holds back both sides of a copied ciphertext (a locked lead pasted into a contact, US-254)', async () => {
    const copied = await v1('locked@x.co');
    db.get('leads.encrypted_email')!.set(id(1), copied);
    db.get('contacts.encrypted_email')!.set(id(2), copied);
    db.get('contacts.encrypted_email')!.set(id(3), await v1('own@x.co'));
    const report = await rewrapPii(memoryStore(), deps);
    expect(report.fields['leads.encrypted_email']).toMatchObject({ held: 1, rewrapped: 0 });
    expect(report.fields['contacts.encrypted_email']).toMatchObject({ held: 1, rewrapped: 1 });
    expect(db.get('leads.encrypted_email')!.get(id(1))).toBe(copied);
    expect(db.get('contacts.encrypted_email')!.get(id(2))).toBe(copied);
    expect(summarizeRewrapReport(report)).toContain('1 held (copies)');
  });

  it('fails closed when the copy check errors: nothing is written', async () => {
    const original = await v1('a@x.co');
    db.get('leads.encrypted_email')!.set(id(1), original);
    await expect(rewrapPii(memoryStore({ duplicatedFails: true }), deps)).rejects.toThrow(/rpc down/);
    expect(db.get('leads.encrypted_email')!.get(id(1))).toBe(original);
    expect(applyCalls).toBe(0);
  });

  it('leaves a value that does not decrypt as it was, and reports the row without the value', async () => {
    const good = await v1('a@x.co');
    const bad = good.slice(0, -6) + 'AAAAAA';
    db.get('leads.encrypted_email')!.set(id(1), bad);
    db.get('leads.encrypted_email')!.set(id(2), good);
    const report = await rewrapPii(memoryStore(), deps);
    expect(report.fields['leads.encrypted_email']).toMatchObject({ failed: 1, rewrapped: 1 });
    expect(db.get('leads.encrypted_email')!.get(id(1))).toBe(bad);
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]).toContain(id(1));
    expect(report.errors[0]).not.toContain(bad.slice(7, 30));
  });

  it('refuses a v1 value that decrypts to ciphertext (double encryption)', async () => {
    db.get('contacts.encrypted_phone')!.set(id(1), await v1(await v1('555')));
    const report = await rewrapPii(memoryStore(), deps);
    expect(report.fields['contacts.encrypted_phone']).toMatchObject({ failed: 1, rewrapped: 0 });
  });

  it('does not write a new value that fails to round-trip', async () => {
    db.get('leads.encrypted_phone')!.set(id(1), await v1('555'));
    const report = await rewrapPii(memoryStore(), {
      ...deps,
      encrypt: (plain) => encryptV2(plain, at('leads.encrypted_phone', id(2)), RING), // wrong row
    });
    expect(report.fields['leads.encrypted_phone']).toMatchObject({ failed: 1, rewrapped: 0 });
    expect(db.get('leads.encrypted_phone')!.get(id(1))).toMatch(/^enc:v1:/);
    expect(applyCalls).toBe(0);
  });

  it('leaves enc:v2 and legacy plaintext alone', async () => {
    const already = await encryptV2('x', at('contacts.encrypted_phone', id(1)), RING);
    db.get('contacts.encrypted_phone')!.set(id(1), already);
    db.get('contacts.encrypted_phone')!.set(id(2), '555-plain');
    const report = await rewrapPii(memoryStore(), deps);
    expect(report.fields['contacts.encrypted_phone']).toMatchObject({ scanned: 0 });
    expect(db.get('contacts.encrypted_phone')!.get(id(1))).toBe(already);
    expect(db.get('contacts.encrypted_phone')!.get(id(2))).toBe('555-plain');
  });

  it('stops at the per-run budget and picks up where it left off next run', async () => {
    for (let i = 1; i <= 5; i++) db.get('leads.encrypted_email')!.set(id(i), await v1(`l${i}@x.co`));
    db.get('contacts.encrypted_email')!.set(id(9), await v1('c@x.co'));

    const first = await rewrapPii(memoryStore(), deps, { batchSize: 2, maxRows: 3, start: FROM_TOP });
    expect(first.truncated).toBe(true);
    expect(first.fields['leads.encrypted_email']).toMatchObject({ scanned: 3, rewrapped: 3 });
    expect(summarizeRewrapReport(first)).toMatch(/more next run/);

    const second = await rewrapPii(memoryStore(), deps, { batchSize: 2, maxRows: 3, start: FROM_TOP });
    expect(second.fields['leads.encrypted_email']).toMatchObject({ scanned: 2, rewrapped: 2 });
    expect(second.fields['contacts.encrypted_email']).toMatchObject({ scanned: 1, rewrapped: 1 });
    expect([...db.get('leads.encrypted_email')!.values()].every((v) => v!.startsWith('enc:v2:'))).toBe(true);
  });

  it('starts mid-field and wraps round, so every row is reached', async () => {
    for (let i = 1; i <= 6; i++) db.get('contacts.encrypted_phone')!.set(id(i), await v1(`55${i}`));
    const report = await rewrapPii(memoryStore(), deps, { batchSize: 2, start: { fieldIndex: 3, rowId: id(4) } });
    expect(report.fields['contacts.encrypted_phone']).toMatchObject({ scanned: 6, rewrapped: 6 });
    expect(report.truncated).toBe(false);
  });

  it('a backlog of undecryptable rows cannot starve the other fields', async () => {
    const junk = (await v1('x')).slice(0, -6) + 'AAAAAA';
    for (let i = 1; i <= 5; i++) db.get('leads.encrypted_email')!.set(id(i), `${junk}${i}`);
    db.get('contacts.encrypted_phone')!.set(id(7), await v1('555'));
    // Same budget as the junk; runs start at different fields (random by default).
    const r1 = await rewrapPii(memoryStore(), deps, { maxRows: 5, start: FROM_TOP });
    expect(r1.fields['leads.encrypted_email']).toMatchObject({ failed: 5 });
    expect(db.get('contacts.encrypted_phone')!.get(id(7))).toMatch(/^enc:v1:/);
    await rewrapPii(memoryStore(), deps, { maxRows: 5, start: { fieldIndex: 1, rowId: id(0) } });
    expect(db.get('contacts.encrypted_phone')!.get(id(7))).toMatch(/^enc:v2:/);
  });

  it('held copies cost no re-wrap budget', async () => {
    const copied = await v1('copy@x.co');
    for (let i = 1; i <= 4; i++) db.get('contacts.encrypted_email')!.set(id(i), copied);
    db.get('contacts.encrypted_email')!.set(id(5), await v1('own@x.co'));
    const report = await rewrapPii(memoryStore(), deps, { maxRows: 1, start: FROM_TOP });
    expect(report.fields['contacts.encrypted_email']).toMatchObject({ held: 4, rewrapped: 1 });
  });

  it('reports a fixed reason, not the exception text, for a malformed envelope', async () => {
    db.get('leads.encrypted_phone')!.set(id(1), 'enc:v1:' + btoa('{"ciphertext":"SECRETBYTES",'));
    const report = await rewrapPii(memoryStore(), deps, { start: FROM_TOP });
    expect(report.errors).toEqual([`leads.encrypted_phone ${id(1)}: did not decrypt`]);
  });

  it('covers exactly the enc:v2 fields except profiles.phone, which is unsealed (US-706)', async () => {
    const { ENCRYPTED_FIELDS } = await import('./envelope');
    // US-703 slice 1 seals the OAuth token columns on write; US-713 adds them
    // to the re-wrap (and apply_pii_rewrap) with the plaintext backfill.
    const awaitingUs713 = (f: string) => /_oauth_credentials\.(access|refresh)_token$/.test(f);
    expect([...REWRAP_FIELDS].sort()).toEqual(
      Object.keys(ENCRYPTED_FIELDS)
        .filter((f) => f !== 'profiles.phone' && !awaitingUs713(f))
        .sort()
    );
  });
});
