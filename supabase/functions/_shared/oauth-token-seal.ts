/**
 * US-713 (PQC 12b): seal the OAuth tokens stored before US-703.
 *
 * US-703 encrypts gsc_/ga4_/bing_webmaster_/yandex_webmaster_oauth_credentials
 * .access_token and .refresh_token on every write, and opens them on every
 * read (a plaintext value opens as itself). Rows connected before it still
 * hold the tokens in plaintext: a database dump or a leaked backup hands over
 * long-lived keys to the owner's Google, Bing and Yandex accounts.
 *
 * Per token column, a bounded number per run, in id order from a random
 * place (wrapping round):
 *   1. read rows whose column is plaintext (not enc:);
 *   2. encrypt it for its row (enc:v2 with PII_KEYRING, else enc:v1, which
 *      the US-695 re-wrap later moves to v2) and open the result again to
 *      check it round-trips;
 *   3. hand {row, old, new} to apply_oauth_token_seal, which writes only
 *      while the column still holds that plaintext. A token refreshed
 *      meanwhile was written sealed by US-703 and is left alone.
 *
 * A second run finds nothing. The plaintext never leaves this process except
 * as the compare value in the service-role RPC.
 *
 * No Deno globals, so vitest covers it (oauth-token-seal.test.ts).
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import type { EncryptedField, FieldContext } from './envelope.ts';
import { OAUTH_CREDENTIAL_TABLES, OAUTH_TOKEN_COLUMNS } from './oauth-credentials.ts';

export const OAUTH_TOKEN_FIELDS: readonly EncryptedField[] = [
  ...OAUTH_CREDENTIAL_TABLES.flatMap((table) =>
    OAUTH_TOKEN_COLUMNS.map((column) => `${table}.${column}` as EncryptedField)
  ),
  // US-714: the enterprise SSO client secret, written in plaintext before it.
  'enterprise_sso_config.oidc_client_secret',
];

export interface PlainRow {
  rowId: string;
  value: string;
}

export interface SealStore {
  /** Up to `limit` rows of `field` holding plaintext, rowId ascending, rowId > after. */
  listPlain(field: EncryptedField, after: string | null, limit: number): Promise<PlainRow[]>;
  /** Compare-and-swap; returns the row ids actually updated. */
  apply(field: EncryptedField, rows: { row_id: string; old: string; new: string }[]): Promise<string[]>;
}

export interface SealDeps {
  encrypt(plaintext: string, ctx: FieldContext): Promise<string | null | undefined>;
  decrypt(value: string, ctx: FieldContext): Promise<string | null | undefined>;
}

export interface SealFieldReport {
  scanned: number;
  sealed: number;
  /** Refreshed (and so already sealed) between the read and the write. */
  changed: number;
  failed: number;
}

export interface SealReport {
  fields: Partial<Record<EncryptedField, SealFieldReport>>;
  truncated: boolean;
  /** `<field> <rowId>: <fixed reason>`; never a token or an exception text. */
  errors: string[];
}

export interface SealOptions {
  /** Rows read this run, shared between the fields (unused share passes on). Default 800. */
  maxRows?: number;
  pageSize?: number;
  startAfter?: string;
}

export async function sealOAuthTokenBacklog(
  store: SealStore,
  deps: SealDeps,
  options: SealOptions = {}
): Promise<SealReport> {
  const maxRows = options.maxRows ?? 800;
  const pageSize = Math.min(options.pageSize ?? 100, 500);
  const start = options.startAfter ?? crypto.randomUUID();
  const report: SealReport = { fields: {}, truncated: false, errors: [] };
  // Each field gets its own share (unused share passes on), so rows that keep
  // failing in one field cannot use up every run.
  const n = OAUTH_TOKEN_FIELDS.length;
  let carry = 0;

  for (const [index, field] of OAUTH_TOKEN_FIELDS.entries()) {
    const fr: SealFieldReport = { scanned: 0, sealed: 0, changed: 0, failed: 0 };
    report.fields[field] = fr;
    let budget = Math.floor(maxRows / n) + (index === 0 ? maxRows % n : 0) + carry;
    carry = 0;
    let exhausted = false;
    for (const pass of [0, 1] as const) {
      let after: string | null = pass === 0 ? start : null;
      for (;;) {
        if (budget <= 0) {
          // Only "more next run" when there is more.
          const more = await store.listPlain(field, after, 1);
          if (more.length > 0 && (pass === 0 || more[0].rowId <= start)) report.truncated = true;
          exhausted = true;
          break;
        }
        let page = await store.listPlain(field, after, Math.min(pageSize, budget));
        if (pass === 1) page = page.filter((r) => r.rowId <= start);
        if (page.length === 0) break;
        after = page[page.length - 1].rowId;
        budget -= page.length;
        fr.scanned += page.length;

        const rows: { row_id: string; old: string; new: string }[] = [];
        for (const row of page) {
          const ctx: FieldContext = { field, rowId: row.rowId };
          try {
            const sealed = await deps.encrypt(row.value, ctx);
            if (typeof sealed !== 'string' || !/^enc:v[12]:/.test(sealed)) throw new Error('not sealed');
            if ((await deps.decrypt(sealed, ctx)) !== row.value) throw new Error('round trip');
            rows.push({ row_id: row.rowId, old: row.value, new: sealed });
          } catch {
            fr.failed += 1;
            report.errors.push(`${field} ${row.rowId}: could not seal`);
          }
        }
        if (rows.length > 0) {
          const written = await store.apply(field, rows);
          fr.sealed += written.length;
          fr.changed += rows.length - written.length;
        }
        if (pass === 1 && after >= start) break;
      }
      if (exhausted) break;
    }
    carry = Math.max(budget, 0);
  }
  return report;
}

export function summarizeSealReport(report: SealReport): string {
  let sealed = 0;
  let changed = 0;
  let failed = 0;
  for (const r of Object.values(report.fields)) {
    sealed += r!.sealed;
    changed += r!.changed;
    failed += r!.failed;
  }
  return (
    `${sealed} OAuth token(s) / SSO secret(s) sealed` +
    (changed ? `, ${changed} refreshed meanwhile` : '') +
    (failed ? `, ${failed} could not be sealed` : '') +
    (report.truncated ? ' (more next run)' : '')
  );
}

/** The store above, against the real tables (service role). */
export function supabaseSealStore(db: SupabaseClient): SealStore {
  return {
    async listPlain(field, after, limit) {
      const [table, column] = field.split('.');
      let query = db.from(table).select(`id, ${column}`).not(column, 'is', null).not(column, 'like', 'enc:%').neq(column, '');
      if (after) query = query.gt('id', after);
      const { data, error } = await query.order('id', { ascending: true }).limit(limit);
      if (error) throw new Error(`reading ${field}: ${error.message}`);
      return ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
        rowId: String(r.id),
        value: String(r[column]),
      }));
    },
    async apply(field, rows) {
      const { data, error } = await db.rpc('apply_oauth_token_seal', { _field: field, _rows: rows });
      if (error) throw new Error(`writing ${field}: ${error.message}`);
      return ((data as string[] | null) ?? []).map(String);
    },
  };
}
