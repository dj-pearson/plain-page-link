/**
 * US-695 (PQC 4): re-wrap every enc:v1 value as enc:v2.
 *
 * enc:v1 is AES-256-GCM under a PBKDF2 stretch of PII_ENCRYPTION_KEY: one
 * key for everything, no kid, not bound to its row. enc:v2 (US-694) is under
 * a rotatable keyring subkey and only opens on the row it was written for.
 * Until every v1 value has moved, PII_ENCRYPTION_KEY cannot be retired
 * (US-697) and a rotation of the keyring does not reach that data.
 *
 * Per field, in key order and a bounded number per run:
 *   1. read rows whose column still starts with enc:v1:
 *   2. hold back any value that occurs in more than one cell (a copy; see
 *      the migration 20261203000695 for why);
 *   3. decrypt it, encrypt the plaintext as enc:v2 for that row, and open
 *      the new value again to check it round-trips;
 *   4. hand {row, old, new} to apply_pii_rewrap, which writes it only where
 *      the column still holds `old`.
 *
 * So a second run finds nothing to do, an edit made meanwhile wins (the row
 * is not clobbered, and is re-read next run), and a value that does not
 * decrypt is left exactly as it was and reported.
 *
 * No Deno globals, so vitest covers it (pii-rewrap.test.ts).
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import type { EncryptedField, FieldContext } from './envelope.ts';

export const REWRAP_FIELDS: readonly EncryptedField[] = [
  'leads.encrypted_email',
  'leads.encrypted_phone',
  'contacts.encrypted_email',
  'contacts.encrypted_phone',
  'profiles.phone',
  'user_mfa_settings.totp_secret',
];

export interface V1Row {
  rowId: string;
  value: string;
}

export interface RewrapStore {
  /** Up to `limit` rows of `field` holding an enc:v1 value, rowId ascending, after `afterRowId`. */
  listV1(field: EncryptedField, afterRowId: string | null, limit: number): Promise<V1Row[]>;
  /** Which of these values occur in more than one encrypted cell. Must throw on error (fail closed). */
  duplicated(values: string[]): Promise<Set<string>>;
  /** Compare-and-swap; returns the row ids actually updated. */
  apply(field: EncryptedField, rows: { row_id: string; old: string; new: string }[]): Promise<string[]>;
}

export interface RewrapDeps {
  /** Opens an enc:v1 value. Throws if it does not decrypt. */
  decrypt(value: string, ctx: FieldContext): Promise<string | null | undefined>;
  /** Seals as enc:v2 for ctx (always v2: the keyring is required). */
  encrypt(plaintext: string, ctx: FieldContext): Promise<string>;
  /** Opens an enc:v2 value, to check the new value before writing it. */
  decryptV2(value: string, ctx: FieldContext): Promise<string>;
}

export interface FieldReport {
  scanned: number;
  rewrapped: number;
  /** Changed by someone else between read and write; picked up next run. */
  changed: number;
  /** Copies of another cell's ciphertext, deliberately left as enc:v1. */
  held: number;
  /** Did not decrypt, or did not round-trip. Left as they were. */
  failed: number;
}

export interface RewrapReport {
  fields: Partial<Record<EncryptedField, FieldReport>>;
  /** True when the per-run budget ran out before every field was read to the end. */
  truncated: boolean;
  errors: string[];
}

export interface RewrapOptions {
  /** Rows read per page (and written per apply call). */
  batchSize?: number;
  /** Rows read in total this run, across all fields. */
  maxRows?: number;
}

const V1 = 'enc:v1:';
const V2 = 'enc:v2:';

function emptyField(): FieldReport {
  return { scanned: 0, rewrapped: 0, changed: 0, held: 0, failed: 0 };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function rewrapPii(
  store: RewrapStore,
  deps: RewrapDeps,
  options: RewrapOptions = {}
): Promise<RewrapReport> {
  const batchSize = Math.max(1, Math.min(options.batchSize ?? 100, 500));
  let budget = Math.max(0, options.maxRows ?? 1000);
  const report: RewrapReport = { fields: {}, truncated: false, errors: [] };

  for (const field of REWRAP_FIELDS) {
    const fr = (report.fields[field] = emptyField());
    let after: string | null = null;

    while (true) {
      if (budget <= 0) {
        report.truncated = true;
        return report;
      }
      const requested = Math.min(batchSize, budget);
      const page = await store.listV1(field, after, requested);
      if (page.length === 0) break;
      budget -= page.length;
      fr.scanned += page.length;
      after = page[page.length - 1].rowId;

      // A failure here stops the run: without it a copy could be re-wrapped.
      const held = await store.duplicated([...new Set(page.map((r) => r.value))]);

      const writes: { row_id: string; old: string; new: string }[] = [];
      for (const row of page) {
        if (!row.value.startsWith(V1)) continue; // the store filters; never act on anything else
        if (held.has(row.value)) {
          fr.held++;
          continue;
        }
        const ctx: FieldContext = { field, rowId: row.rowId };
        try {
          const plain = await deps.decrypt(row.value, ctx);
          if (typeof plain !== 'string' || plain.startsWith(V1) || plain.startsWith(V2)) {
            throw new Error('did not decrypt to plaintext');
          }
          const sealed = await deps.encrypt(plain, ctx);
          if (!sealed.startsWith(V2) || (await deps.decryptV2(sealed, ctx)) !== plain) {
            throw new Error('the enc:v2 value did not round-trip');
          }
          writes.push({ row_id: row.rowId, old: row.value, new: sealed });
        } catch (error) {
          fr.failed++;
          // Row id and reason only: never the value.
          report.errors.push(`${field} ${row.rowId}: ${errorText(error)}`);
        }
      }

      if (writes.length > 0) {
        const updated = await store.apply(field, writes);
        fr.rewrapped += updated.length;
        fr.changed += writes.length - updated.length;
      }
      if (page.length < requested) break;
    }
  }
  return report;
}

export function summarizeRewrapReport(report: RewrapReport): string {
  const parts = Object.entries(report.fields)
    .filter(([, r]) => r && r.scanned > 0)
    .map(
      ([field, r]) =>
        `${field}: ${r!.rewrapped} re-wrapped` +
        (r!.changed ? `, ${r!.changed} changed meanwhile` : '') +
        (r!.held ? `, ${r!.held} held (copies)` : '') +
        (r!.failed ? `, ${r!.failed} failed` : '')
    );
  const head = parts.length ? parts.join('; ') : 'no enc:v1 values left';
  return report.truncated ? `${head} (more next run)` : head;
}

/** The store above, against the real tables (service role). */
export function supabaseRewrapStore(db: SupabaseClient): RewrapStore {
  return {
    async listV1(field, afterRowId, limit) {
      const [table, column] = field.split('.');
      const key = field === 'user_mfa_settings.totp_secret' ? 'user_id' : 'id';
      let query = db.from(table).select(`${key}, ${column}`).like(column, `${V1}%`);
      if (afterRowId) query = query.gt(key, afterRowId);
      const { data, error } = await query.order(key, { ascending: true }).limit(limit);
      if (error) throw new Error(`reading ${field}: ${error.message}`);
      return ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
        rowId: String(r[key]),
        value: String(r[column]),
      }));
    },
    async duplicated(values) {
      if (values.length === 0) return new Set();
      const { data, error } = await db.rpc('duplicated_pii_ciphertexts', { _values: values });
      if (error) throw new Error(`checking for copied ciphertext: ${error.message}`);
      return new Set(((data as string[] | null) ?? []).map(String));
    },
    async apply(field, rows) {
      const { data, error } = await db.rpc('apply_pii_rewrap', { _field: field, _rows: rows });
      if (error) throw new Error(`writing ${field}: ${error.message}`);
      return ((data as string[] | null) ?? []).map(String);
    },
  };
}
