/**
 * US-700. The SQL half (duplicates, plan limit, repeats) is checked against a
 * real Postgres by verify:schema; this covers what reaches it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CannotCheckExistingError,
  importBatch,
  importedContactId,
  parseImportRequest,
  type ImportDeps,
  type ImportRequest,
  type StoredImportRow,
} from './importContacts';
import { lookupHashes } from '../_shared/contact-lookup-hashes';
import { decryptSecret, encryptSecretBatch } from '../_shared/encryption';

const IMPORT_ID = '3f0c8a4e-1111-4222-8333-444455556666';
const USER = '00000000-0000-4000-8000-000000000001';

const request = (rows: ImportRequest['rows']): ImportRequest => ({
  importId: IMPORT_ID,
  relationship: 'past_client',
  dateOrder: 'mdy',
  rows,
});

function deps(overrides: Partial<ImportDeps> = {}) {
  const written: StoredImportRow[][] = [];
  const d: ImportDeps = {
    hashSecret: 'test-secret-test-secret',
    today: new Date('2026-12-21T12:00:00Z'),
    hashExisting: async () => ({ hashed: 0, failed: 0, complete: true, errors: [] }),
    encrypt: async (values) => values.map((v) => (v ? `enc:v1:${btoa(v)}` : null)),
    write: async (rows) => {
      written.push(rows);
      return { ready: true, results: rows.map((r) => ({ row: r.row, status: 'added' as const })) };
    },
    ...overrides,
  };
  return { d, written };
}

describe('importBatch', () => {
  it('stores ciphertext and fingerprints, never the email or phone itself', async () => {
    const { d, written } = deps();
    const answer = await importBatch(
      d,
      USER,
      request([{ row: 2, name: 'Dana Lee', email: 'dana@example.com', phone: '512-555-0142' }])
    );
    expect(answer).toEqual({ status: 'done', results: [{ row: 2, status: 'added' }] });
    const [stored] = written[0];
    expect(JSON.stringify(stored)).not.toMatch(/dana@example|555-0142/);
    expect(stored.encrypted_email).toMatch(/^enc:v1:/);
    expect(stored).toMatchObject(
      await lookupHashes('dana@example.com', '(512) 555 0142', d.hashSecret)
    );
  });

  it('reports a bad row with its reason and still sends the rest', async () => {
    const { d, written } = deps();
    const answer = await importBatch(
      d,
      USER,
      request([
        { row: 2, name: 'A', birthday: '2/30/1980' },
        { row: 3, name: 'B' },
      ])
    );
    expect(answer).toEqual({
      status: 'done',
      results: [
        { row: 2, status: 'invalid', reason: 'Birthday "2/30/1980" is not a real date' },
        { row: 3, status: 'added' },
      ],
    });
    expect(written[0].map((r) => r.row)).toEqual([3]);
  });

  it('writes nothing while existing clients have no fingerprint', async () => {
    const { d, written } = deps({
      hashExisting: async () => ({ hashed: 80, failed: 0, complete: false, errors: [] }),
    });
    expect(await importBatch(d, USER, request([{ row: 2, name: 'A' }]))).toEqual({
      status: 'preparing',
    });
    expect(written).toEqual([]);
  });

  it('asks again when a client appeared between the check and the write', async () => {
    const { d } = deps({ write: async () => ({ ready: false }) });
    expect(await importBatch(d, USER, request([{ row: 2, name: 'A' }]))).toEqual({
      status: 'preparing',
    });
  });

  it('refuses rather than risk duplicates when fingerprints cannot be saved', async () => {
    const { d, written } = deps({
      hashExisting: async () => ({ hashed: 0, failed: 2, complete: true, errors: ['x', 'y'] }),
    });
    await expect(importBatch(d, USER, request([{ row: 2, name: 'A' }]))).rejects.toBeInstanceOf(
      CannotCheckExistingError
    );
    expect(written).toEqual([]);
  });

  it('writes nothing when encryption fails', async () => {
    const { d, written } = deps({
      encrypt: async () => {
        throw new Error('no key');
      },
    });
    await expect(
      importBatch(d, USER, request([{ row: 2, name: 'A', email: 'a@b.co' }]))
    ).rejects.toThrow();
    expect(written).toEqual([]);
  });

  it('gives a repeated row the same id, and any other row a different one', async () => {
    const id = (user: string, imp: string, row: number) =>
      importedContactId('secret', user, imp, row);
    const base = await id(USER, IMPORT_ID, 2);
    expect(base).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await id(USER, IMPORT_ID.toUpperCase(), 2)).toBe(base);
    expect(await id(USER, IMPORT_ID, 3)).not.toBe(base);
    expect(await id(USER.replace(/1$/, '2'), IMPORT_ID, 2)).not.toBe(base);
  });
});

describe('parseImportRequest', () => {
  const valid = {
    importId: IMPORT_ID,
    relationship: 'past_client',
    dateOrder: 'mdy',
    rows: [{ row: 2, name: 'A' }],
  };

  it('keeps only known fields, so an id or user_id in a row goes nowhere', () => {
    const parsed = parseImportRequest({
      ...valid,
      user_id: 'someone-else',
      rows: [{ row: 2, name: 'A', user_id: 'someone-else', id: 'x', encrypted_email: 'enc:v1:x' }],
    });
    expect(parsed).toEqual({ ok: true, request: { ...valid, rows: [{ row: 2, name: 'A' }] } });
  });

  it.each([
    ['not an object', []],
    ['a bad import id', { ...valid, importId: 'x' }],
    ['an unknown relationship', { ...valid, relationship: 'enemy' }],
    ['an unknown date order', { ...valid, dateOrder: 'ymd' }],
    ['no rows', { ...valid, rows: [] }],
    ['too many rows', { ...valid, rows: Array.from({ length: 101 }, (_, i) => ({ row: i + 2 })) }],
    ['a repeated row number', { ...valid, rows: [{ row: 2 }, { row: 2 }] }],
    ['a row that is not an object', { ...valid, rows: ['x'] }],
    ['a value that is not text', { ...valid, rows: [{ row: 2, name: { a: 1 } }] }],
  ])('refuses %s', (_label, body) => {
    expect(parseImportRequest(body).ok).toBe(false);
  });
});

describe('encryptSecretBatch', () => {
  beforeEach(() => {
    vi.stubGlobal('Deno', { env: { get: () => 'a-test-key-that-is-long-enough' } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('writes values decryptSecret opens, each with its own IV, nulls in place', async () => {
    const values = ['dana@example.com', null, 'dana@example.com', 'José 512'];
    const sealed = await encryptSecretBatch(values);
    expect(sealed[1]).toBeNull();
    expect(sealed[0]).not.toBe(sealed[2]);
    expect(await Promise.all(sealed.map(decryptSecret))).toEqual(values);
    const ivs = [sealed[0], sealed[2], sealed[3]].map(
      (s) => JSON.parse(atob((s as string).slice('enc:v1:'.length))).iv
    );
    expect(new Set(ivs).size).toBe(3);
  });

  it('throws without a key instead of returning plaintext', async () => {
    vi.stubGlobal('Deno', { env: { get: () => undefined } });
    await expect(encryptSecretBatch(['a'])).rejects.toThrow(/PII_ENCRYPTION_KEY/);
  });
});

describe('the function itself', () => {
  const source = readFileSync(join(__dirname, 'index.ts'), 'utf8');

  it('takes the agent from the token, and logs no row, body or database message', () => {
    expect(source).toContain('requireAuth(req, supabase)');
    expect(source).toContain('_user_id: user.id');
    expect(source).not.toMatch(/body\.user|error\.message|error\.details/);
    expect(source.match(/console\.\w+\([^)]*\)/g)).toEqual([
      "console.error('[import-contacts] existing contacts could not be fingerprinted')",
    ]);
  });
});
