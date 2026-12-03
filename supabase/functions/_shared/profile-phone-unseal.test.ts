/**
 * US-706: profiles.phone is moved back to plaintext, row by row, and only
 * where it still holds the ciphertext that was read.
 */
import { describe, it, expect } from 'vitest';
import { summarizeUnsealReport, unsealProfilePhones, type DecryptPhone, type UnsealStore } from './profile-phone-unseal';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function memory(rows: Record<string, string | null>, opts: { duplicated?: string[]; beforeWrite?: () => void } = {}) {
  const db = new Map(Object.entries(rows));
  const writes: string[] = [];
  const store: UnsealStore = {
    async listSealed(after, upTo, limit) {
      return [...db.entries()]
        .filter(([k, v]) => typeof v === 'string' && /^enc:v/.test(v) && (!after || k > after) && (!upTo || k <= upTo))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .slice(0, limit)
        .map(([k, v]) => ({ id: k, phone: v as string }));
    },
    async duplicated(values) {
      return new Set(values.filter((v) => opts.duplicated?.includes(v)));
    },
    async unseal(rowId, old, plain) {
      opts.beforeWrite?.();
      writes.push(rowId);
      if (db.get(rowId) !== old) return false;
      db.set(rowId, plain);
      return true;
    },
  };
  return { db, store, writes };
}

// "Ciphertext" here is enc:v1:<plain> or enc:v2:<rowId>:<plain>; v2 opens only on its row.
const decrypt: DecryptPhone = async (value, ctx) => {
  if (ctx.field !== 'profiles.phone') throw new Error('wrong field');
  const v2 = /^enc:v2:([^:]+):(.*)$/.exec(value);
  if (v2) {
    if (v2[1] !== ctx.rowId) throw new Error('does not open on this row');
    return v2[2];
  }
  if (value.startsWith('enc:v1:')) return value.slice(7);
  throw new Error('not ciphertext');
};

describe('unsealProfilePhones', () => {
  it('writes each phone back as plaintext, and a second run finds nothing', async () => {
    const { db, store } = memory({
      [id(1)]: 'enc:v1:801-555-0101',
      [id(2)]: `enc:v2:${id(2)}:801-555-0102`,
      [id(3)]: '801-555-0103',
      [id(4)]: null,
    });
    const first = await unsealProfilePhones(store, decrypt);
    expect(first).toMatchObject({ scanned: 2, unsealed: 2, failed: 0, truncated: false });
    expect(db.get(id(1))).toBe('801-555-0101');
    expect(db.get(id(2))).toBe('801-555-0102');
    expect(db.get(id(3))).toBe('801-555-0103');
    expect(db.get(id(4))).toBeNull();
    const second = await unsealProfilePhones(store, decrypt);
    expect(second.scanned).toBe(0);
    expect(summarizeUnsealReport(second)).toBe('no encrypted profile phones left');
  });

  it('holds back a copy of another cell\'s ciphertext instead of publishing it here', async () => {
    const copied = 'enc:v1:someone-elses-number';
    const { db, store, writes } = memory({ [id(1)]: copied, [id(2)]: 'enc:v1:own' }, { duplicated: [copied] });
    const report = await unsealProfilePhones(store, decrypt);
    expect(report).toMatchObject({ held: 1, unsealed: 1 });
    expect(db.get(id(1))).toBe(copied);
    expect(writes).toEqual([id(2)]);
  });

  it('an edit made meanwhile wins', async () => {
    const holder: { db?: Map<string, string | null> } = {};
    const m = memory(
      { [id(1)]: 'enc:v1:old' },
      { beforeWrite: () => holder.db!.set(id(1), '801-typed-meanwhile') }
    );
    holder.db = m.db;
    const report = await unsealProfilePhones(m.store, decrypt);
    expect(report).toMatchObject({ unsealed: 0, changed: 1 });
    expect(m.db.get(id(1))).toBe('801-typed-meanwhile');
  });

  it('leaves a value that does not open, or opens to ciphertext, as it was', async () => {
    const { db, store, writes } = memory({
      [id(1)]: `enc:v2:${id(9)}:moved-here`, // bound to another row
      [id(2)]: 'enc:v1:enc:v1:double',
      [id(3)]: 'enc:v1:   ',
    });
    const report = await unsealProfilePhones(store, decrypt);
    expect(report).toMatchObject({ failed: 3, unsealed: 0 });
    expect(writes).toEqual([]);
    expect(db.get(id(1))).toBe(`enc:v2:${id(9)}:moved-here`);
    expect(summarizeUnsealReport(report)).toBe('0 unsealed, 3 did not decrypt');
  });

  it('stops at the per-run budget and carries on next run', async () => {
    const rows: Record<string, string> = {};
    for (let i = 1; i <= 7; i++) rows[id(i)] = `enc:v1:80${i}`;
    const { db, store } = memory(rows);
    const r1 = await unsealProfilePhones(store, decrypt, { maxRows: 5, batchSize: 2, startAfter: id(0) });
    expect(r1).toMatchObject({ scanned: 5, unsealed: 5, truncated: true });
    expect(summarizeUnsealReport(r1)).toBe('5 unsealed (more next run)');
    const r2 = await unsealProfilePhones(store, decrypt, { maxRows: 5, startAfter: id(0) });
    expect(r2).toMatchObject({ unsealed: 2, truncated: false });
    expect([...db.values()].every((v) => !String(v).startsWith('enc:'))).toBe(true);
  });

  it('held copies do not use up the budget the rows after them need', async () => {
    const copied = 'enc:v1:copy';
    const rows: Record<string, string> = {};
    for (let i = 1; i <= 4; i++) rows[id(i)] = copied;
    rows[id(5)] = 'enc:v1:own';
    const { db, store } = memory(rows, { duplicated: [copied] });
    const report = await unsealProfilePhones(store, decrypt, { maxRows: 1, startAfter: id(0) });
    expect(report).toMatchObject({ held: 4, unsealed: 1 });
    expect(db.get(id(5))).toBe('own');
  });

  it('a block of rows that never open cannot hold every run up: runs start at a random id and wrap round', async () => {
    const rows: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) rows[id(i)] = `enc:v2:${id(99)}:not-this-row`;
    rows[id(8)] = 'enc:v1:801-555-0108';
    const { db, store } = memory(rows);
    // From the top, the budget is spent on the junk.
    const r1 = await unsealProfilePhones(store, decrypt, { maxRows: 5, startAfter: id(0) });
    expect(r1).toMatchObject({ failed: 5, unsealed: 0, truncated: true });
    // A run that starts elsewhere reaches the good row, and wraps round to the start.
    const r2 = await unsealProfilePhones(store, decrypt, { maxRows: 5, startAfter: id(6) });
    expect(r2.unsealed).toBe(1);
    expect(db.get(id(8))).toBe('801-555-0108');
    const r3 = await unsealProfilePhones(store, decrypt, { maxRows: 50, startAfter: id(3) });
    expect(r3).toMatchObject({ failed: 5, truncated: false });
  });
});
