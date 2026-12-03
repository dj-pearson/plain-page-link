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
 * removed or edited, or the keys change. The scan resumes where the last run
 * stopped, so a pass over more captures than one run reads completes over
 * several runs. On a busy free tool a new capture arrives between most runs,
 * so the skip rarely applies there; that costs no more than before.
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
  /** US-719: the memo this task last stored (JSON, see Memo), or null. */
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
  /** Capture rows read this run (the scan resumes there next run). Default 2000. */
  maxRows?: number;
  /** Captures per read (at most 200). Default 50. */
  pageSize?: number;
  /** Where a first scan starts in the first capture table (no memo yet). Default: its beginning. */
  startAfter?: string;
}

/** Hashes per `in` lookup, to keep the request URL short. */
const IN_CHUNK = 30;

/**
 * What a full pass depends on: the rows (a digest from the database) and the
 * keys. The keys go in as the lookup forms of a fixed probe address under
 * every kid and the legacy secret, so replacing a key's value under the same
 * name, or correcting PII_ENCRYPTION_KEY, also forces a new pass. Never a key.
 */
async function stateDigest(dbState: string, keys: LookupKeys): Promise<string> {
  const probe = await lookupHashCandidates(keys, 'email', 'memo-probe@agentbio.invalid');
  const text = JSON.stringify({ v: 2, db: dbState, active: keys.keyring?.activeKid ?? null, probe: [...probe].sort() });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Where the scan is: a capture table (index into CAPTURE_TABLES) and the last id read there (null: none yet). */
type Pos = [number, string | null];

/**
 * The memo kept in maintenance_memos. The scan resumes at `pos` each run, so
 * a pass over captures larger than one run's budget completes over several
 * runs. `wrap` is the state digest the current pass started on, at `start`;
 * a pass that gets back to `start` with the state unchanged and nothing
 * collapsed sets `clean`, and runs skip while the digest equals it.
 */
interface Memo {
  clean?: string;
  wrap?: string;
  start?: Pos;
  pos?: Pos;
  wrapped?: boolean;
}

function isPos(v: unknown): v is Pos {
  return (
    Array.isArray(v) &&
    v.length === 2 &&
    Number.isInteger(v[0]) &&
    v[0] >= 0 &&
    v[0] < CAPTURE_TABLES.length &&
    (v[1] === null || typeof v[1] === 'string')
  );
}

function parseMemo(raw: string | null): Memo {
  if (!raw) return {};
  try {
    const m = JSON.parse(raw) as Record<string, unknown>;
    return {
      clean: typeof m.clean === 'string' ? m.clean : undefined,
      wrap: typeof m.wrap === 'string' ? m.wrap : undefined,
      start: isPos(m.start) ? m.start : undefined,
      pos: isPos(m.pos) ? m.pos : undefined,
      wrapped: m.wrapped === true,
    };
  } catch {
    return {};
  }
}

function comparePos(a: Pos, b: Pos): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] === b[1]) return 0;
  if (a[1] === null) return -1;
  if (b[1] === null) return 1;
  return a[1] < b[1] ? -1 : 1;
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
  // the pass it belongs to cannot be counted clean.
  const digest = await stateDigest(await store.state(), keys);
  const memo = parseMemo(await store.getMemo());
  if (memo.clean === digest) {
    report.skipped = true;
    return report;
  }

  const maxRows = options.maxRows ?? 2000;
  const pageSize = Math.min(options.pageSize ?? 50, 200);
  let pos: Pos = memo.pos ?? [0, options.startAfter ?? null];
  // A new state starts a new pass from wherever the scan is.
  const sameWrap = memo.wrap === digest && memo.start !== undefined;
  const start: Pos = sameWrap ? memo.start! : pos;
  let wrapped = sameWrap ? memo.wrapped === true : false;
  let complete = false;
  let budget = maxRows;
  const seen = new Set<string>();

  while (budget > 0) {
    if (wrapped && comparePos(pos, start) >= 0) {
      complete = true;
      break;
    }
    const [t, after] = pos;
    let page = await store.listCaptures(CAPTURE_TABLES[t], after, Math.min(pageSize, budget));
    // Back in the table the pass started in: read only up to where it started.
    if (wrapped && t === start[0]) page = page.filter((r) => start[1] !== null && r.id <= start[1]);
    if (page.length === 0) {
      if (wrapped && t === start[0]) {
        complete = true;
        break;
      }
      if (t + 1 < CAPTURE_TABLES.length) {
        pos = [t + 1, null];
      } else {
        pos = [0, null];
        wrapped = true;
      }
      continue;
    }
    pos = [t, page[page.length - 1].id];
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
  }
  if (!complete && wrapped && comparePos(pos, start) >= 0) complete = true;
  report.truncated = !complete;
  report.after = await store.countNotUnder(prefix);
  // A collapse changes the state, so the next run starts a new pass anyway.
  // No lock: two overlapping runs can overwrite each other's memo. Each still
  // records a range it read in full from the shared start, so the worst case
  // is a lost `clean` and repeated work, never a skipped capture.
  const clean = complete && report.collapsed === 0;
  await store.setMemo(
    JSON.stringify(
      clean
        ? { clean: digest, pos }
        : complete
          ? { pos }
          : { wrap: digest, start, pos, wrapped }
    )
  );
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
