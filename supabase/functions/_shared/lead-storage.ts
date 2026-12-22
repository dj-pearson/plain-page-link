/**
 * Storing an enquiry when the database is behind the code (US-694).
 *
 * submit-lead is deployed separately from the migrations, so it can meet a
 * database that lacks a column or function it names. PostgREST refuses the
 * whole statement over one unknown column, so a lookup hash nobody would miss
 * cost the visitor's entire enquiry: they saw a 500 and the agent never heard
 * of them.
 *
 * The rules here:
 *  - A column is given up only when the database itself names it as missing,
 *    on the table being used, AND it is on that caller's list of columns the
 *    enquiry can do without. Everything else is a real failure and is thrown
 *    or returned as one.
 *  - Whether a lead is locked (past the plan's monthly allowance) has three
 *    answers, not two. "Could not tell" must never hand contact details on.
 *
 * No Deno globals, so vitest can run it.
 */
import { checkRateLimitDb, type RateLimitConfig, type RateLimitResult } from './rate-limiter.ts';

/** The parts of a PostgREST error this reads. */
export interface DbError {
  message: string;
  code?: string | null;
}

/**
 * The leads columns an enquiry can be stored without: lookup keys, attribution
 * and links. Not on the list, so still a failure: who the lead belongs to, how
 * to reach the visitor, and anything the visitor said.
 */
export const OPTIONAL_LEAD_COLUMNS = [
  'email_hash',
  'phone_hash',
  'visitor_id',
  'open_house_id',
  'referrer_url',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'device',
] as const;

/** PGRST204: a written column PostgREST does not know. */
const SCHEMA_CACHE_COLUMN = /^Could not find the '([^']+)' column of '([^']+)' in the schema cache$/;
/** 42703 on a read or filter: `column leads.email_hash does not exist`. */
const QUALIFIED_COLUMN = /^column "?([^".\s]+)"?\."?([^".\s]+)"? does not exist$/;
/** 42703 on a write: `column "email_hash" of relation "leads" does not exist`. */
const RELATION_COLUMN = /^column "([^"]+)" of relation "([^"]+)" does not exist$/;

/**
 * The column of `table` this error says does not exist, or null when the error
 * is about anything else. An undefined column on another table (raised inside
 * a trigger, say) is not ours to work round, so it gives null too.
 */
export function missingColumn(error: DbError | null | undefined, table: string): string | null {
  if (!error || typeof error.message !== 'string') return null;
  let column: string | undefined;
  let relation: string | undefined;
  if (error.code === 'PGRST204') {
    [, column, relation] = SCHEMA_CACHE_COLUMN.exec(error.message) ?? [];
  } else if (error.code === '42703') {
    [, column, relation] = RELATION_COLUMN.exec(error.message) ?? [];
    if (!column) [, relation, column] = QUALIFIED_COLUMN.exec(error.message) ?? [];
  }
  return column && relation === table ? column : null;
}

/** An Error carrying the code, because a bare PostgREST object reaches Sentry as "Unknown error". */
export function databaseError(step: string, error: DbError): Error {
  return new Error(`${step}: ${error.message}${error.code ? ` (${error.code})` : ''}`);
}

/**
 * Run a statement naming `columns`; each time the database says one of the
 * `optional` ones does not exist, run it again without that column.
 *
 * Every retry removes one column from a finite list, so there are at most
 * `optional.length` of them. The last result is returned as it is, error
 * included: the caller decides what a real failure means.
 */
export async function withoutMissingColumns<R extends { error: DbError | null }>(options: {
  table: string;
  columns: readonly string[];
  optional: readonly string[];
  run: (columns: string[]) => PromiseLike<R>;
}): Promise<{ result: R; dropped: string[] }> {
  let columns = [...options.columns];
  const dropped: string[] = [];
  for (;;) {
    const result = await options.run(columns);
    const missing = missingColumn(result.error, options.table);
    if (!missing || !options.optional.includes(missing) || !columns.includes(missing)) {
      return { result, dropped };
    }
    columns = columns.filter((column) => column !== missing);
    dropped.push(missing);
  }
}

/**
 * Insert a lead, giving up only the {@link OPTIONAL_LEAD_COLUMNS} this
 * database does not have. Throws on any other error. `dropped` is for the
 * caller to report.
 */
export async function insertLead<T>(
  row: Record<string, unknown>,
  insert: (row: Record<string, unknown>) => PromiseLike<{ data: T | null; error: DbError | null }>
): Promise<{ lead: T; dropped: string[] }> {
  const { result, dropped } = await withoutMissingColumns({
    table: 'leads',
    // An undefined value is not sent, so it cannot be what is missing.
    columns: Object.keys(row).filter((column) => row[column] !== undefined),
    optional: OPTIONAL_LEAD_COLUMNS,
    run: (columns) => insert(Object.fromEntries(columns.map((column) => [column, row[column]]))),
  });
  if (result.error) throw databaseError('storing the lead', result.error);
  if (!result.data) throw new Error('storing the lead: no row returned');
  return { lead: result.data, dropped };
}

/**
 * The visitor's earlier lead, matched on `column`. A database without that
 * column has no earlier enquiry to find; any other error is thrown.
 */
export async function findEarlierLead<T>(
  column: string,
  lookup: () => PromiseLike<{ data: T | null; error: DbError | null }>
): Promise<{ earlier: T | null; missing: string | null }> {
  const { data, error } = await lookup();
  if (!error) return { earlier: data, missing: null };
  if (missingColumn(error, 'leads') === column) return { earlier: null, missing: column };
  throw databaseError('looking for an earlier enquiry', error);
}

export interface LockCheckClient {
  rpc(
    fn: 'locked_lead_ids',
    args: { _user_id: string; _lead_ids: string[] }
  ): PromiseLike<{ data: unknown; error: DbError | null }>;
}

/**
 * Whether a lead's contact details may leave the database.
 *  - `unlocked`: yes.
 *  - `locked`: no, the lead is past the plan's monthly allowance.
 *  - `unknown`: no, the check itself failed. Callers used to read an error
 *    here as "not locked" and passed everything on.
 */
export type LeadLock =
  | { state: 'unlocked' | 'locked' }
  | { state: 'unknown'; error: Error };

export async function checkLeadLock(client: LockCheckClient, userId: string, leadId: string): Promise<LeadLock> {
  try {
    const { data, error } = await client.rpc('locked_lead_ids', { _user_id: userId, _lead_ids: [leadId] });
    if (error) return { state: 'unknown', error: databaseError('checking whether a lead is locked', error) };
    if (!Array.isArray(data)) {
      return { state: 'unknown', error: new Error('checking whether a lead is locked: unexpected answer') };
    }
    return { state: data.includes(leadId) ? 'locked' : 'unlocked' };
  } catch (e) {
    return { state: 'unknown', error: e instanceof Error ? e : new Error(String(e)) };
  }
}

/** Keys the in-process limiter remembers before it forgets the oldest. */
const LOCAL_LIMIT_KEYS = 5000;

/**
 * A fixed-window limiter held in this process, used only where the database
 * has no check_rate_limit function at all.
 */
export function createLocalLimiter(now: () => number = Date.now) {
  const windows = new Map<string, { count: number; resetAt: number }>();
  return (key: string, config: RateLimitConfig): RateLimitResult => {
    const at = now();
    let entry = windows.get(key);
    if (!entry || entry.resetAt <= at) {
      windows.delete(key);
      if (windows.size >= LOCAL_LIMIT_KEYS) windows.delete(windows.keys().next().value as string);
      entry = { count: 0, resetAt: at + config.windowSeconds * 1000 };
      windows.set(key, entry);
    }
    entry.count += 1;
    return {
      allowed: entry.count <= config.maxRequests,
      remaining: Math.max(0, config.maxRequests - entry.count),
      resetAt: new Date(entry.resetAt).toISOString(),
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - at) / 1000)),
    };
  };
}

const localLimit = createLocalLimiter();

/**
 * checkRateLimitDb for the lead form. The submission preset refuses when the
 * check fails, which is right for an outage but would turn away every enquiry
 * for good on a database without the function. There the same limits are kept
 * in this process instead, so there is still a control on abuse.
 */
export async function checkLeadRateLimit(
  supabase: Parameters<typeof checkRateLimitDb>[0],
  identifier: string,
  endpoint: string,
  config: RateLimitConfig,
  limit = localLimit
): Promise<RateLimitResult> {
  const result = await checkRateLimitDb(supabase, identifier, endpoint, config);
  // The flag is kept so the caller can report it.
  return result.functionMissing
    ? { ...limit(`${endpoint}:${identifier}`, config), functionMissing: true }
    : result;
}
