/**
 * US-717: re-derive email opt-outs from the capture tables and collapse each
 * address to one h2 row under the active kid. The store fake mirrors
 * collapse_email_suppressions (20261203000717).
 */
import { describe, expect, it } from 'vitest';
import { parseKeyring } from './keyring';
import { lookupHashCandidates, writeLookupHash } from './lookup-hash';
import {
  rehashEmailSuppressions,
  summarizeSuppressionRehashReport,
  type CaptureRow,
  type CaptureTable,
  type SuppressionRehashStore,
} from './suppression-rehash';

const key = (seed: number) =>
  btoa(String.fromCharCode(...Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + seed * 11 + 3) & 0xff)));
const SECRET = 'test-legacy-secret-value';
const K1 = parseKeyring(`k1:${key(1)}`, 'k1');
const K1K2 = parseKeyring(`k1:${key(1)},k2:${key(2)}`, 'k2');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const v1 = (email: string) => writeLookupHash({ keyring: null, legacySecret: SECRET }, 'email', email);
const h2 = (ring: typeof K1, email: string) => writeLookupHash({ keyring: ring, legacySecret: null }, 'email', email);

interface Row {
  source: string;
  method: string;
  created_at: string;
}

function fakeStore(captures: Record<CaptureTable, CaptureRow[]>, suppressions: Map<string, Row>) {
  const collapses: { target: string; old: string[] }[] = [];
  const reads = { captures: 0 };
  let memo: string | null = null;
  const store: SuppressionRehashStore = {
    // Mirrors suppression_rehash_state(): changes with any row added, removed or edited.
    async state() {
      return JSON.stringify([
        [...suppressions.keys()].sort(),
        ...(['listing_email_captures', 'instagram_bio_email_captures'] as const).map((t) =>
          [...captures[t]].sort((a, b) => a.id.localeCompare(b.id)).map((c) => `${c.id}:${c.email.length}:${c.email}`)
        ),
      ]);
    },
    async getMemo() {
      return memo;
    },
    async setMemo(value) {
      memo = value;
    },
    async countNotUnder(prefix) {
      return [...suppressions.keys()].filter((h) => !h.startsWith(prefix)).length;
    },
    async listCaptures(table, after, limit) {
      reads.captures += 1;
      return captures[table]
        .filter((r) => after === null || r.id > after)
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, limit);
    },
    async findSuppressions(hashes) {
      return hashes.filter((h) => suppressions.has(h));
    },
    async collapse(target, old) {
      collapses.push({ target, old });
      const present = old.filter((h) => h !== target && suppressions.has(h));
      if (present.length === 0) return false;
      const earliest = present.map((h) => suppressions.get(h)!).sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
      const existing = suppressions.get(target);
      suppressions.set(
        target,
        existing && existing.created_at <= earliest.created_at ? existing : { ...(existing ?? earliest), created_at: earliest.created_at }
      );
      for (const h of present) suppressions.delete(h);
      return true;
    },
  };
  return { store, collapses, reads };
}

const row = (created_at: string, method = 'link', source = 'listing'): Row => ({ source, method, created_at });

describe('rehashEmailSuppressions (US-717)', () => {
  it('moves a v1 opt-out found in a capture to h2 under the active kid; a second run does nothing', async () => {
    const suppressions = new Map([[(await v1('dana@example.com'))!, row('2025-01-01')]]);
    const { store, collapses } = fakeStore(
      {
        listing_email_captures: [{ id: id(1), email: 'Dana@Example.com ' }],
        instagram_bio_email_captures: [],
      },
      suppressions
    );
    const first = await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    expect(first).toMatchObject({ before: 1, after: 0, collapsed: 1 });
    expect([...suppressions.keys()]).toEqual([await h2(K1, 'dana@example.com')]);
    expect(suppressions.get((await h2(K1, 'dana@example.com'))!)).toEqual(row('2025-01-01'));

    const n = collapses.length;
    const second = await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    expect(collapses.length).toBe(n);
    expect(second).toMatchObject({ before: 0, scanned: 0 });
    expect(summarizeSuppressionRehashReport(second)).toMatch(/already h2/);
  });

  it('collapses v1, an old kid and the active kid for one address into one row, keeping the earliest', async () => {
    const email = 'sam@example.com';
    const suppressions = new Map([
      [(await v1(email))!, row('2025-03-01', 'bounce', 'resend')],
      [(await h2(K1, email))!, row('2025-01-01', 'link', 'bio')],
      [(await h2(K1K2, email))!, row('2025-06-01', 'one_click', 'listing')],
    ]);
    const { store } = fakeStore(
      { listing_email_captures: [], instagram_bio_email_captures: [{ id: id(5), email }] },
      suppressions
    );
    const report = await rehashEmailSuppressions(store, K1K2, SECRET, { startAfter: id(0) });
    expect(report).toMatchObject({ collapsed: 1, after: 0 });
    expect([...suppressions.entries()]).toEqual([[(await h2(K1K2, email))!, row('2025-01-01', 'one_click', 'listing')]]);
    // Still honoured with the keyring alone.
    const probe = await lookupHashCandidates({ keyring: K1K2, legacySecret: null }, 'email', email);
    expect(probe.some((h) => suppressions.has(h))).toBe(true);
  });

  it('leaves an opt-out whose address is in no capture, and reports it', async () => {
    const orphan = (await v1('bounced@example.com'))!;
    const suppressions = new Map([[orphan, row('2025-01-01', 'bounce', 'resend')]]);
    const { store, collapses } = fakeStore(
      { listing_email_captures: [{ id: id(1), email: 'other@example.com' }], instagram_bio_email_captures: [] },
      suppressions
    );
    const report = await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    expect(report).toMatchObject({ before: 1, after: 1, collapsed: 0 });
    expect(collapses).toEqual([]);
    expect(suppressions.has(orphan)).toBe(true);
    expect(summarizeSuppressionRehashReport(report)).toContain('1 opt-out(s) left');
  });

  it('without the legacy key, still collapses old kids and never touches v1', async () => {
    const email = 'kim@example.com';
    const oldV1 = (await v1(email))!;
    const suppressions = new Map([
      [oldV1, row('2025-01-01')],
      [(await h2(K1, email))!, row('2025-02-01')],
    ]);
    const { store } = fakeStore(
      { listing_email_captures: [{ id: id(1), email }], instagram_bio_email_captures: [] },
      suppressions
    );
    const report = await rehashEmailSuppressions(store, K1K2, null, { startAfter: id(0) });
    expect(report).toMatchObject({ collapsed: 1, after: 1 });
    expect(suppressions.has(oldV1)).toBe(true);
    expect(suppressions.has((await h2(K1K2, email))!)).toBe(true);
  });

  it('starts anywhere, wraps round, and stops at its budget', async () => {
    const emails = [1, 2, 3, 4, 5].map((n) => `p${n}@example.com`);
    const suppressions = new Map<string, Row>();
    for (const e of emails) suppressions.set((await v1(e))!, row('2025-01-01'));
    const { store } = fakeStore(
      {
        listing_email_captures: emails.map((email, i) => ({ id: id(i + 1), email })),
        instagram_bio_email_captures: [],
      },
      suppressions
    );
    const partial = await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(3), maxRows: 3, pageSize: 2 });
    expect(partial.truncated).toBe(true);
    // Rows 4 and 5, then round to row 1; the next run resumes at row 2.
    expect(partial.collapsed).toBe(3);
    const rest = await rehashEmailSuppressions(store, K1, SECRET, { maxRows: 3, pageSize: 2 });
    expect(rest).toMatchObject({ collapsed: 2, after: 0 });
  });

  it('with an opt-out no capture holds, later runs write nothing', async () => {
    const suppressions = new Map([
      [(await v1('bounced@example.com'))!, row('2025-01-01', 'bounce', 'resend')],
      [(await v1('dana@example.com'))!, row('2025-01-01')],
    ]);
    const { store, collapses } = fakeStore(
      { listing_email_captures: [{ id: id(1), email: 'dana@example.com' }], instagram_bio_email_captures: [] },
      suppressions
    );
    await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    expect(collapses.length).toBe(1);
    const second = await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    expect(collapses.length).toBe(1);
    expect(second).toMatchObject({ before: 1, after: 1, collapsed: 0 });
  });
});

describe('rehashEmailSuppressions skips when nothing can change (US-719)', () => {
  async function orphanSetup() {
    const suppressions = new Map([[(await v1('bounced@example.com'))!, row('2025-01-01', 'bounce', 'resend')]]);
    const captures: Record<CaptureTable, CaptureRow[]> = {
      listing_email_captures: [{ id: id(1), email: 'other@example.com' }],
      instagram_bio_email_captures: [{ id: id(2), email: 'third@example.com' }],
    };
    return { suppressions, captures, ...fakeStore(captures, suppressions) };
  }

  it('a run after a full zero-collapse wrap reads no captures when nothing has changed', async () => {
    const { store, reads } = await orphanSetup();
    const first = await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    expect(first).toMatchObject({ collapsed: 0, truncated: false, skipped: false });
    expect(reads.captures).toBeGreaterThan(0);

    const n = reads.captures;
    const second = await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    expect(reads.captures).toBe(n);
    expect(second).toMatchObject({ skipped: true, scanned: 0, before: 1, after: 1 });
    expect(summarizeSuppressionRehashReport(second)).toMatch(/nothing changed since the last full pass; 1 opt-out/);
  });

  it('a new capture makes the next run scan again, and collapse it', async () => {
    const { store, reads, captures, suppressions } = await orphanSetup();
    await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    captures.listing_email_captures.push({ id: id(3), email: 'bounced@example.com' });
    const n = reads.captures;
    const next = await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    expect(reads.captures).toBeGreaterThan(n);
    expect(next).toMatchObject({ skipped: false, collapsed: 1, after: 0 });
    expect([...suppressions.keys()]).toEqual([await h2(K1, 'bounced@example.com')]);
  });

  it('an edited capture address makes the next run scan again', async () => {
    const { store, reads, captures } = await orphanSetup();
    await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    captures.instagram_bio_email_captures[0] = { id: id(2), email: 'bounced@example.com' };
    const n = reads.captures;
    const next = await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    expect(reads.captures).toBeGreaterThan(n);
    expect(next.collapsed).toBe(1);
  });

  it('a new suppression makes the next run scan again', async () => {
    const { store, reads, suppressions } = await orphanSetup();
    await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    suppressions.set((await v1('other@example.com'))!, row('2025-02-01'));
    const n = reads.captures;
    const next = await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    expect(reads.captures).toBeGreaterThan(n);
    expect(next).toMatchObject({ skipped: false, collapsed: 1 });
  });

  it('a new active kid, a new kid in the ring, or the legacy key arriving makes the next run scan again', async () => {
    for (const [ring, secret] of [
      [K1K2, SECRET],
      [parseKeyring(`k1:${key(1)},k2:${key(2)}`, 'k1'), SECRET],
      [K1, null],
    ] as const) {
      const { store, reads } = await orphanSetup();
      await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
      const n = reads.captures;
      const next = await rehashEmailSuppressions(store, ring, secret, { startAfter: id(0) });
      expect(reads.captures).toBeGreaterThan(n);
      expect(next.skipped).toBe(false);
    }
  });

  it('over more captures than one run reads, completes the pass across runs and then skips', async () => {
    const suppressions = new Map([[(await v1('bounced@example.com'))!, row('2025-01-01', 'bounce', 'resend')]]);
    const captures: Record<CaptureTable, CaptureRow[]> = {
      listing_email_captures: [1, 2, 3, 4].map((n) => ({ id: id(n), email: `l${n}@example.com` })),
      instagram_bio_email_captures: [5, 6, 7].map((n) => ({ id: id(n), email: `i${n}@example.com` })),
    };
    const { store, reads } = fakeStore(captures, suppressions);
    const opts = { maxRows: 2, pageSize: 2 };
    let scanned = 0;
    let runs = 0;
    let last;
    do {
      last = await rehashEmailSuppressions(store, K1, SECRET, opts);
      scanned += last.scanned;
      runs += 1;
    } while (last.truncated && runs < 10);
    expect(last.truncated).toBe(false);
    expect(scanned).toBe(7); // every capture once, none twice
    expect(runs).toBeLessThanOrEqual(5);

    const n = reads.captures;
    const next = await rehashEmailSuppressions(store, K1, SECRET, opts);
    expect(next.skipped).toBe(true);
    expect(reads.captures).toBe(n);
  });

  it('exactly as many captures as the budget: one pass, and the next run skips', async () => {
    const { store, reads } = await orphanSetup(); // 1 + 1 captures
    const first = await rehashEmailSuppressions(store, K1, SECRET, { maxRows: 2, pageSize: 1 });
    const n = reads.captures;
    const second = await rehashEmailSuppressions(store, K1, SECRET, { maxRows: 2, pageSize: 1 });
    // Either the first run saw the end, or the second finishes the pass with no capture read.
    expect(first.truncated ? second.scanned : 0).toBe(0);
    const third = await rehashEmailSuppressions(store, K1, SECRET, { maxRows: 2, pageSize: 1 });
    expect(third.skipped).toBe(true);
    expect(reads.captures).toBeLessThanOrEqual(n + 3);
  });

  it('a change part-way through a multi-run pass starts the pass again', async () => {
    const suppressions = new Map([[(await v1('bounced@example.com'))!, row('2025-01-01', 'bounce', 'resend')]]);
    const captures: Record<CaptureTable, CaptureRow[]> = {
      listing_email_captures: [1, 2, 3, 4].map((n) => ({ id: id(n), email: `l${n}@example.com` })),
      instagram_bio_email_captures: [],
    };
    const { store } = fakeStore(captures, suppressions);
    const opts = { maxRows: 2, pageSize: 2 };
    await rehashEmailSuppressions(store, K1, SECRET, opts); // rows 1, 2
    // An address arrives behind the scan: only a fresh pass would reach it.
    captures.listing_email_captures.push({ id: id(0), email: 'bounced@example.com' });
    let collapsed = 0;
    for (let i = 0; i < 6; i++) collapsed += (await rehashEmailSuppressions(store, K1, SECRET, opts)).collapsed;
    expect(collapsed).toBe(1);
    expect(suppressions.size).toBe(1);
    expect([...suppressions.keys()][0]).toBe(await h2(K1, 'bounced@example.com'));
  });

  it('a key replaced under the same kid, or a corrected legacy key, makes the next run scan again', async () => {
    const sameNameNewKey = parseKeyring(`k1:${key(9)}`, 'k1');
    for (const [ring, secret] of [
      [sameNameNewKey, SECRET],
      [K1, 'corrected-legacy-secret-value'],
    ] as const) {
      const { store, reads } = await orphanSetup();
      await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
      const n = reads.captures;
      const next = await rehashEmailSuppressions(store, ring, secret, { startAfter: id(0) });
      expect(next.skipped).toBe(false);
      expect(reads.captures).toBeGreaterThan(n);
    }
  });

  it('a garbled memo is ignored, not trusted', async () => {
    const { store, reads } = await orphanSetup();
    await store.setMemo('{not json');
    const run = await rehashEmailSuppressions(store, K1, SECRET, { startAfter: id(0) });
    expect(run.skipped).toBe(false);
    expect(reads.captures).toBeGreaterThan(0);
  });
});
