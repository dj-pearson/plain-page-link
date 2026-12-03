/**
 * US-712: the scheduled re-hash of stored lookup fingerprints to h2 under the
 * active kid. The store fake mirrors lookup_rehash_candidates /
 * apply_lookup_rehash (20261203000712), including the compare-and-swap.
 */
import { describe, expect, it } from 'vitest';
import { parseKeyring } from './keyring';
import { lookupHashCandidates, writeLookupHash } from './lookup-hash';
import {
  activePrefix,
  rehashLookupHashes,
  summarizeRehashReport,
  type RehashRow,
  type RehashStore,
  type RehashTable,
  type RehashUpdate,
} from './lookup-rehash';

function testKey(seed: number): string {
  return btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + seed * 11 + 3) & 0xff)));
}
const SECRET = 'test-legacy-secret-value';
const K1 = parseKeyring(`k1:${testKey(1)}`, 'k1');
const K1K2 = parseKeyring(`k1:${testKey(1)},k2:${testKey(2)}`, 'k2');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Ciphertext in the fake is `enc:<plaintext>`; `enc:BROKEN` does not decrypt. */
const deps = {
  decrypt: async (value: string | null) => (value && value !== 'enc:BROKEN' ? value.replace(/^enc:/, '') : null),
};

function fakeStore(tables: Record<RehashTable, RehashRow[]>) {
  const applied: RehashUpdate[][] = [];
  let beforeApply: (() => void) | null = null;
  const store: RehashStore = {
    async candidates(table, prefix, after, limit) {
      return tables[table]
        .filter((r) => after === null || r.id > after)
        .filter(
          (r) =>
            (r.email_hash !== null && !r.email_hash.startsWith(prefix)) ||
            (r.phone_hash !== null && !r.phone_hash.startsWith(prefix))
        )
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, limit)
        .map((r) => ({ ...r }));
    },
    async apply(table, rows) {
      beforeApply?.();
      applied.push(rows);
      const done: string[] = [];
      for (const u of rows) {
        const r = tables[table].find((x) => x.id === u.row_id);
        if (
          r &&
          r.encrypted_email === u.encrypted_email &&
          r.encrypted_phone === u.encrypted_phone &&
          r.email_hash === u.old_email_hash &&
          r.phone_hash === u.old_phone_hash
        ) {
          r.email_hash = u.new_email_hash;
          r.phone_hash = u.new_phone_hash;
          done.push(r.id);
        }
      }
      return done;
    },
  };
  return { store, applied, onApply: (fn: () => void) => (beforeApply = fn) };
}

async function v1Row(n: number, email: string | null, phone: string | null): Promise<RehashRow> {
  const legacy = { keyring: null, legacySecret: SECRET };
  return {
    id: id(n),
    encrypted_email: email ? `enc:${email}` : null,
    encrypted_phone: phone ? `enc:${phone}` : null,
    email_hash: await writeLookupHash(legacy, 'email', email),
    phone_hash: await writeLookupHash(legacy, 'phone', phone),
  };
}

describe('rehashLookupHashes (US-712)', () => {
  it('moves v1 fingerprints to h2 under the active kid, and a second run does nothing', async () => {
    const leads = [await v1Row(1, 'dana@example.com', '512 555 0142'), await v1Row(2, null, '(512) 555-0199')];
    const contacts = [await v1Row(3, 'sam@example.com', null)];
    const { store, applied } = fakeStore({ leads, contacts });

    const first = await rehashLookupHashes(store, deps, K1, { startAfter: id(0) });
    expect(first.tables.leads).toMatchObject({ scanned: 2, rehashed: 2, changed: 0, undecryptable: 0 });
    expect(first.tables.contacts).toMatchObject({ rehashed: 1 });
    expect(leads[0].email_hash).toBe(await writeLookupHash({ keyring: K1, legacySecret: null }, 'email', 'dana@example.com'));
    expect(leads[0].phone_hash).toMatch(/^h2:k1:[0-9a-f]{96}$/);
    expect(leads[1].email_hash).toBeNull();
    expect(contacts[0].phone_hash).toBeNull();

    const callsBefore = applied.length;
    const second = await rehashLookupHashes(store, deps, K1, { startAfter: id(0) });
    expect(applied.length).toBe(callsBefore);
    expect(second.tables.leads).toMatchObject({ scanned: 0, rehashed: 0 });
    expect(summarizeRehashReport(second)).toBe('leads: 0 re-hashed; contacts: 0 re-hashed');
  });

  it('still matches after the re-hash, without the legacy secret', async () => {
    const leads = [await v1Row(1, 'dana@example.com', null)];
    const { store } = fakeStore({ leads, contacts: [] });
    await rehashLookupHashes(store, deps, K1, { startAfter: id(0) });
    const probe = await lookupHashCandidates({ keyring: K1, legacySecret: null }, 'email', 'Dana@Example.com');
    expect(probe).toContain(leads[0].email_hash);
  });

  it('moves rows under a retired kid to the new active kid', async () => {
    const underK1 = await writeLookupHash({ keyring: K1, legacySecret: null }, 'email', 'dana@example.com');
    const leads: RehashRow[] = [
      { id: id(1), encrypted_email: 'enc:dana@example.com', encrypted_phone: null, email_hash: underK1, phone_hash: null },
    ];
    const { store } = fakeStore({ leads, contacts: [] });
    await rehashLookupHashes(store, deps, K1K2, { startAfter: id(0) });
    expect(leads[0].email_hash).toMatch(new RegExp(`^${activePrefix(K1K2)}`));
  });

  it('leaves a fingerprint whose value does not decrypt, and moves the other column', async () => {
    const row = await v1Row(1, 'dana@example.com', '512 555 0142');
    row.encrypted_email = 'enc:BROKEN';
    const oldEmail = row.email_hash;
    const { store } = fakeStore({ leads: [row], contacts: [] });
    const report = await rehashLookupHashes(store, deps, K1, { startAfter: id(0) });
    expect(report.tables.leads).toMatchObject({ rehashed: 1, undecryptable: 1 });
    expect(row.email_hash).toBe(oldEmail);
    expect(row.phone_hash).toMatch(/^h2:k1:/);
    expect(summarizeRehashReport(report)).toContain('1 left (did not decrypt)');
  });

  it('does not clobber a row edited between the read and the write', async () => {
    const row = await v1Row(1, 'dana@example.com', null);
    const { store, onApply } = fakeStore({ leads: [row], contacts: [] });
    onApply(() => {
      row.encrypted_email = 'enc:new@example.com';
    });
    const report = await rehashLookupHashes(store, deps, K1, { startAfter: id(0) });
    expect(report.tables.leads).toMatchObject({ rehashed: 0, changed: 1 });
    expect(row.email_hash).not.toMatch(/^h2:/);
  });

  it('starts anywhere, wraps round, and stops at its budget', async () => {
    const leads = await Promise.all([1, 2, 3, 4, 5].map((n) => v1Row(n, `p${n}@example.com`, null)));
    const { store } = fakeStore({ leads, contacts: [] });
    const partial = await rehashLookupHashes(store, deps, K1, { startAfter: id(3), maxRows: 3, pageSize: 2 });
    expect(partial.truncated).toBe(true);
    // Leads' share of 3 is 2: rows after the start first (4, 5); 1..3 next run.
    expect(leads.map((r) => r.email_hash!.startsWith('h2:'))).toEqual([false, false, false, true, true]);
    const rest = await rehashLookupHashes(store, deps, K1, { startAfter: id(3), pageSize: 2 });
    expect(rest.truncated).toBe(false);
    expect(leads.every((r) => r.email_hash!.startsWith('h2:k1:'))).toBe(true);
  });

  it('rows in leads that never decrypt do not starve contacts', async () => {
    const leads = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => v1Row(n, `p${n}@example.com`, null)));
    for (const row of leads) row.encrypted_email = 'enc:BROKEN';
    const contacts = [await v1Row(20, 'sam@example.com', null)];
    const { store } = fakeStore({ leads, contacts });
    const report = await rehashLookupHashes(store, deps, K1, { startAfter: id(0), maxRows: 4, pageSize: 2 });
    expect(report.truncated).toBe(true);
    expect(report.tables.leads).toMatchObject({ rehashed: 0, undecryptable: 2 });
    expect(report.tables.contacts).toMatchObject({ rehashed: 1 });
    expect(contacts[0].email_hash).toMatch(/^h2:k1:/);
  });

  it('a table with little to do passes its share to the next', async () => {
    const leads = [await v1Row(1, 'dana@example.com', null)];
    const contacts = await Promise.all([20, 21, 22, 23].map((n) => v1Row(n, `c${n}@example.com`, null)));
    const { store } = fakeStore({ leads, contacts });
    const report = await rehashLookupHashes(store, deps, K1, { startAfter: id(0), maxRows: 6, pageSize: 2 });
    expect(report.tables.contacts).toMatchObject({ rehashed: 4 });
    expect(report.truncated).toBe(false);
  });
});
