/**
 * US-717 (PQC 5d): move email opt-outs to h2 under the active kid.
 *
 * email_suppressions stores only a fingerprint, so a v1 row cannot be
 * re-hashed from itself. The address is found again in the free-tool capture
 * tables (listing_email_captures, instagram_bio_email_captures): for each
 * address there, every form its opt-out may be stored in (h2 under each kid,
 * v1) is looked up, and if any is found that is not already the single h2 row
 * under the active kid, collapse_email_suppressions replaces them with that
 * one row in a single transaction. An opt-out is never dropped: the new row
 * is written before the old ones go, inside the same statement.
 *
 * Opt-outs whose address is in no capture (a Resend bounce or complaint for
 * someone who never used a tool) stay as they are. While any v1 row remains,
 * PII_ENCRYPTION_KEY is still needed, and isSuppressed refuses to answer
 * without it (marketing-unsubscribe.ts).
 *
 * Cheap when there is nothing to do: one count, then return. And when every
 * remaining row is one no capture can move (US-719): after a full pass with
 * no collapse, the state it ran on is remembered (maintenance_memos), and
 * later runs skip the capture tables until an opt-out or capture is added,
 * removed or edited, or the keys change.
 *
 * No Deno globals, so vitest covers it (suppression-rehash.test.ts).
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { lookupHashCandidates, normaliseForLookup, writeLookupHash, type LookupKeys } from './lookup-hash.ts';
import type { Keyring } from './keyring.ts';
import { likePrefix } from './like-pattern.ts';

export type CaptureTable = 'listing_email_captures' | 'instagram_bio_email_captures';
export const CAPTURE_TABLES: readonly CaptureTable[] = ['listing_email_captures', 'instagram_bio_email_captures'];

export interface CaptureRow {
  id: string;
  email: string;
}

export interface SuppressionRehashStore {
  /** email_suppressions rows whose hash does not start with `prefix`. */
  countNotUnder(prefix: string): Promise<number>;
  /** Up to `limit` captures, id ascending, id > after. */
  listCaptures(table: CaptureTable, after: string | null, limit: number): Promise<CaptureRow[]>;
  /** Which of these hashes are stored. */
  findSuppressions(hashes: string[]): Promise<string[]>;
  /** Replace `old` with one row `target` (keeping the earliest opt-out); false when none of `old` was left. */
  collapse(target: string, old: string[]): Promise<boolean>;
  /** US-719: a digest of every opt-out and capture (suppression_rehash_state). */
  state(): Promise<string>;
  /** US-719: the memo this task last stored, or null. */
  getMemo(): Promise<string | null>;
  setMemo(value: string): Promise<void>;
}

export interface SuppressionRehashReport {
  /** email_suppressions rows not under the active kid, before the run. */
  before: number;
  /** ... and after it: what still needs PII_ENCRYPTION_KEY (v1) or an old kid. */
  after: number;
  scanned: number;
  /** Addresses whose opt-outs were collapsed to one h2 row. */
  collapsed: number;
  truncated: boolean;
  /** US-719: nothing changed since the last full pass with no collapse; captures not read. */
  skipped: boolean;
}

export interface SuppressionRehashOptions {
  /** Capture rows read this run, split between the tables. Default 2000. */
  maxRows?: number;
  /** Captures per read (at most 200). Default 50. */
  pageSize?: number;
  startAfter?: string;
}

/** Hashes per `in` lookup, to keep the request URL short. */
const IN_CHUNK = 30;

/**
 * What a full pass depends on: the rows (from the database) and the keys
 * (active kid, every kid, whether the legacy secret is set). Never a key.
 */
async function memoFor(dbState: string, keyring: Keyring, legacy: boolean): Promise<string> {
  const text = JSON.stringify({ v: 1, db: dbState, active: keyring.activeKid, kids: [...keyring.kids].sort(), legacy });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function rehashEmailSuppressions(
  store: SuppressionRehashStore,
  keyring: Keyring,
  legacySecret: string | null | undefined,
  options: SuppressionRehashOptions = {}
): Promise<SuppressionRehashReport> {
  const prefix = `h2:${keyring.activeKid}:`;
  const before = await store.countNotUnder(prefix);
  const report: SuppressionRehashReport = {
    before,
    after: before,
    scanned: 0,
    collapsed: 0,
    truncated: false,
    skipped: false,
  };
  if (before === 0) return report;

  const keys: LookupKeys = { keyring, legacySecret: legacySecret || null };
  // Taken before the scan: a row added while it runs changes the state, so
  // the next run scans again.
  const memo = await memoFor(await store.state(), keyring, keys.legacySecret !== null);
  if ((await store.getMemo()) === memo) {
    report.skipped = true;
    return report;
  }

  const maxRows = options.maxRows ?? 2000;
  const pageSize = Math.min(options.pageSize ?? 50, 200);
  const start = options.startAfter ?? crypto.randomUUID();
  const seen = new Set<string>();
  let carry = 0;

  for (const [index, table] of CAPTURE_TABLES.entries()) {
    let budget = Math.floor(maxRows / CAPTURE_TABLES.length) + (index === 0 ? maxRows % CAPTURE_TABLES.length : 0) + carry;
    carry = 0;
    let exhausted = false;
    for (const pass of [0, 1] as const) {
      let after: string | null = pass === 0 ? start : null;
      for (;;) {
        if (budget <= 0) {
          report.truncated = true;
          exhausted = true;
          break;
        }
        let page = await store.listCaptures(table, after, Math.min(pageSize, budget));
        if (pass === 1) page = page.filter((r) => r.id <= start);
        if (page.length === 0) break;
        after = page[page.length - 1].id;
        budget -= page.length;
        report.scanned += page.length;

        // Each address once per run, whichever table it is in.
        const byEmail = new Map<string, { target: string; candidates: string[] }>();
        for (const row of page) {
          const email = normaliseForLookup('email', row.email);
          if (!email || seen.has(email)) continue;
          seen.add(email);
          const target = await writeLookupHash(keys, 'email', email);
          if (!target) continue;
          byEmail.set(email, { target, candidates: await lookupHashCandidates(keys, 'email', email) });
        }
        const all = [...byEmail.values()].flatMap((e) => e.candidates);
        const found = new Set<string>();
        for (let i = 0; i < all.length; i += IN_CHUNK) {
          for (const h of await store.findSuppressions(all.slice(i, i + IN_CHUNK))) found.add(h);
        }
        for (const { target, candidates } of byEmail.values()) {
          const old = candidates.filter((h) => h !== target && found.has(h));
          if (old.length === 0) continue;
          if (await store.collapse(target, old)) report.collapsed += 1;
        }
        if (pass === 1 && after >= start) break;
      }
      if (exhausted) break;
    }
    carry = Math.max(budget, 0);
  }
  report.after = await store.countNotUnder(prefix);
  // A full wrap that changed nothing: the same state can never change anything.
  if (!report.truncated && report.collapsed === 0) await store.setMemo(memo);
  return report;
}

export function summarizeSuppressionRehashReport(report: SuppressionRehashReport): string {
  if (report.before === 0) return 'every email opt-out is already h2 under the active kid';
  if (report.skipped) {
    return (
      `nothing changed since the last full pass; ${report.after} opt-out(s) left that only ` +
      `PII_ENCRYPTION_KEY or a retired kid can match (no capture holds the address)`
    );
  }
  return (
    `${report.collapsed} address(es) moved to h2; ${report.after} opt-out(s) left that only ` +
    `PII_ENCRYPTION_KEY or a retired kid can match (no capture holds the address)` +
    (report.truncated ? ' (more next run)' : '')
  );
}

const MEMO_TASK = 'suppression_rehash';

export function supabaseSuppressionRehashStore(db: SupabaseClient): SuppressionRehashStore {
  return {
    async countNotUnder(prefix) {
      const { count, error } = await db
        .from('email_suppressions')
        .select('email_hash', { count: 'exact', head: true })
        .not('email_hash', 'like', likePrefix(prefix));
      if (error) throw new Error(`counting email_suppressions failed: ${error.message}`);
      return count ?? 0;
    },
    async listCaptures(table, after, limit) {
      let query = db.from(table).select('id, email');
      if (after) query = query.gt('id', after);
      const { data, error } = await query.order('id', { ascending: true }).limit(limit);
      if (error) throw new Error(`reading ${table} failed: ${error.message}`);
      return ((data ?? []) as { id: string; email: string | null }[]).map((r) => ({
        id: String(r.id),
        email: String(r.email ?? ''),
      }));
    },
    async findSuppressions(hashes) {
      if (hashes.length === 0) return [];
      const { data, error } = await db
        .from('email_suppressions')
        .select('email_hash')
        .in('email_hash', hashes);
      if (error) throw new Error(`email_suppressions lookup failed: ${error.message}`);
      return ((data ?? []) as { email_hash: string }[]).map((r) => r.email_hash);
    },
    async state() {
      const { data, error } = await db.rpc('suppression_rehash_state');
      if (error) throw new Error(`suppression_rehash_state failed: ${error.message}`);
      return String(data ?? '');
    },
    async getMemo() {
      const { data, error } = await db.from('maintenance_memos').select('value').eq('task', MEMO_TASK).maybeSingle();
      if (error) throw new Error(`reading maintenance_memos failed: ${error.message}`);
      return (data as { value: string } | null)?.value ?? null;
    },
    async setMemo(value) {
      const { error } = await db
        .from('maintenance_memos')
        .upsert({ task: MEMO_TASK, value, updated_at: new Date().toISOString() }, { onConflict: 'task' });
      if (error) throw new Error(`writing maintenance_memos failed: ${error.message}`);
    },
    async collapse(target, old) {
      const { data, error } = await db.rpc('collapse_email_suppressions', { _target: target, _old: old });
      if (error) throw new Error(`collapse_email_suppressions failed: ${error.message}`);
      return data === true;
    },
  };
}
