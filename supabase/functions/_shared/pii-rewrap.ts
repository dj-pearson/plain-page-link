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
 * US-697: given the active kid, the same job also moves enc:v2 values still
 * under another kid to the active one (same compare-and-swap), so rotating
 * the keyring is: add a kid, make it active, let this run, drop the old kid
 * (docs/security/KEY_ROTATION.md).
 *
 * No Deno globals, so vitest covers it (pii-rewrap.test.ts).
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import type { EncryptedField, FieldContext } from './envelope.ts';
import { likePrefix } from './marketing-unsubscribe.ts';

export const REWRAP_FIELDS: readonly EncryptedField[] = [
  'leads.encrypted_email',
  'leads.encrypted_phone',
  'contacts.encrypted_email',
  'contacts.encrypted_phone',
  // profiles.phone is not re-wrapped: it is unsealed to plaintext (US-706, profile-phone-unseal.ts).
  'user_mfa_settings.totp_secret',
  // US-713: the OAuth tokens (sealed on write since US-703; the plaintext
  // backlog by oauth-token-seal.ts).
  'gsc_oauth_credentials.access_token',
  'gsc_oauth_credentials.refresh_token',
  'ga4_oauth_credentials.access_token',
  'ga4_oauth_credentials.refresh_token',
  'bing_webmaster_oauth_credentials.access_token',
  'bing_webmaster_oauth_credentials.refresh_token',
  'yandex_webmaster_oauth_credentials.access_token',
  'yandex_webmaster_oauth_credentials.refresh_token',
  // US-714: the enterprise SSO client secret.
  'enterprise_sso_config.oidc_client_secret',
];

export interface V1Row {
  rowId: string;
  value: string;
}

export interface RewrapStore {
  /**
   * Up to `limit` rows of `field` holding an enc:v1 value, rowId ascending,
   * with afterRowId < rowId <= upToRowId (either bound may be null).
   */
  listV1(field: EncryptedField, afterRowId: string | null, upToRowId: string | null, limit: number): Promise<V1Row[]>;
  /**
   * US-697: up to `limit` rows of `field` holding an enc:v2 value under a kid
   * other than `activeKid`, with the same bounds. Optional for stores that
   * only ever see one kid.
   */
  listOffKid?(
    field: EncryptedField,
    activeKid: string,
    afterRowId: string | null,
    upToRowId: string | null,
    limit: number
  ): Promise<V1Row[]>;
  /** Which of these values occur in more than one encrypted cell. Must throw on error (fail closed). */
  duplicated(values: string[]): Promise<Set<string>>;
  /** Compare-and-swap; returns the row ids actually updated. */
  apply(field: EncryptedField, rows: { row_id: string; old: string; new: string }[]): Promise<string[]>;
}

export interface RewrapDeps {
  /** Opens an enc:v1 value (or an enc:v2 one under a retired kid). Throws if it does not decrypt. */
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
  /** Values decrypted (re-wrapped or failed) this run, across all fields. */
  maxRows?: number;
  /** Rows read this run, held copies included. Default 5 x maxRows. */
  maxScan?: number;
  /**
   * Where this run starts: the field to begin with and a row id to begin
   * after, wrapping round to the start of each field. Random by default, so
   * a run of held or undecryptable rows cannot hold every run up at the same
   * place (they are re-read each run, never re-wrapped).
   */
  start?: { fieldIndex: number; rowId: string };
  /**
   * US-697: the keyring's active kid. When set, enc:v2 values under any other
   * kid are re-wrapped under it too, so a rotation needs no other tool.
   */
  activeKid?: string;
}

const V1 = 'enc:v1:';
const V2 = 'enc:v2:';

function emptyField(): FieldReport {
  return { scanned: 0, rewrapped: 0, changed: 0, held: 0, failed: 0 };
}

export async function rewrapPii(
  store: RewrapStore,
  deps: RewrapDeps,
  options: RewrapOptions = {}
): Promise<RewrapReport> {
  const batchSize = Math.max(1, Math.min(options.batchSize ?? 100, 500));
  let budget = Math.max(0, options.maxRows ?? 1000);
  let scanBudget = Math.max(0, options.maxScan ?? budget * 5);
  const start = options.start ?? {
    fieldIndex: crypto.getRandomValues(new Uint32Array(1))[0] % REWRAP_FIELDS.length,
    rowId: crypto.randomUUID(),
  };
  const report: RewrapReport = { fields: {}, truncated: false, errors: [] };

  for (let f = 0; f < REWRAP_FIELDS.length; f++) {
    const field = REWRAP_FIELDS[(start.fieldIndex + f) % REWRAP_FIELDS.length];
    const fr = (report.fields[field] = emptyField());
    const kinds: ('v1' | 'offKid')[] = options.activeKid && store.listOffKid ? ['v1', 'offKid'] : ['v1'];

    for (const kind of kinds) {
      // Two passes: from the start row to the end, then from the beginning up to it.
      for (const [from, upTo] of [
        [start.rowId, null],
        [null, start.rowId],
      ] as const) {
        let after: string | null = from;
        while (true) {
          if (budget <= 0 || scanBudget <= 0) {
            report.truncated = true;
            return report;
          }
          const requested = Math.min(batchSize, budget, scanBudget);
          const page =
            kind === 'v1'
              ? await store.listV1(field, after, upTo, requested)
              : await store.listOffKid!(field, options.activeKid!, after, upTo, requested);
          if (page.length === 0) break;
          scanBudget -= page.length;
          fr.scanned += page.length;
          after = page[page.length - 1].rowId;

          // A failure here stops the run: without it a copy could be re-wrapped.
          // enc:v2 is bound to its row, so a copy of one opens nowhere else
          // and needs no hold.
          const held = kind === 'v1' ? await store.duplicated([...new Set(page.map((r) => r.value))]) : new Set<string>();

          const writes: { row_id: string; old: string; new: string }[] = [];
          for (const row of page) {
            // The store filters; never act on anything else.
            if (kind === 'v1' ? !row.value.startsWith(V1) : !isOffKid(row.value, options.activeKid!)) continue;
            if (held.has(row.value)) {
              fr.held++;
              continue;
            }
            budget--;
            const ctx: FieldContext = { field, rowId: row.rowId };
            // Fixed reasons only: an exception from a malformed envelope can
            // quote parts of it, and this report ends up in logs.
            const reason = await rewrapOne(deps, row.value, ctx, options.activeKid);
            if (typeof reason === 'string') {
              fr.failed++;
              report.errors.push(`${field} ${row.rowId}: ${reason}`);
            } else {
              writes.push({ row_id: row.rowId, old: row.value, new: reason.sealed });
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
    }
  }
  return report;
}

/** An enc:v2 value under a kid other than the active one. */
function isOffKid(value: string, activeKid: string): boolean {
  return value.startsWith(V2) && !value.startsWith(`${V2}${activeKid}:`);
}

/** The enc:v2 value for one enc:v1 value, or why there is none. */
async function rewrapOne(
  deps: RewrapDeps,
  value: string,
  ctx: FieldContext,
  activeKid?: string
): Promise<{ sealed: string } | string> {
  let plain: string | null | undefined;
  try {
    plain = await deps.decrypt(value, ctx);
  } catch {
    return 'did not decrypt';
  }
  if (typeof plain !== 'string' || plain.startsWith(V1) || plain.startsWith(V2)) {
    return 'did not decrypt to plaintext';
  }
  let sealed: string;
  try {
    sealed = await deps.encrypt(plain, ctx);
  } catch {
    return 'could not encrypt as enc:v2';
  }
  try {
    const underActive = !activeKid || sealed.startsWith(`${V2}${activeKid}:`);
    if (underActive && sealed !== value && (await deps.decryptV2(sealed, ctx)) === plain) return { sealed };
  } catch {
    /* fall through */
  }
  return 'the enc:v2 value did not round-trip';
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
  const head = parts.length ? parts.join('; ') : 'no enc:v1 values (or enc:v2 under a retired kid) left';
  return report.truncated ? `${head} (more next run)` : head;
}

/** The store above, against the real tables (service role). */
export function supabaseRewrapStore(db: SupabaseClient): RewrapStore {
  return {
    async listV1(field, afterRowId, upToRowId, limit) {
      const [table, column] = field.split('.');
      const key = field === 'user_mfa_settings.totp_secret' ? 'user_id' : 'id';
      let query = db.from(table).select(`${key}, ${column}`).like(column, `${V1}%`);
      if (afterRowId) query = query.gt(key, afterRowId);
      if (upToRowId) query = query.lte(key, upToRowId);
      const { data, error } = await query.order(key, { ascending: true }).limit(limit);
      if (error) throw new Error(`reading ${field}: ${error.message}`);
      return ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
        rowId: String(r[key]),
        value: String(r[column]),
      }));
    },
    async listOffKid(field, activeKid, afterRowId, upToRowId, limit) {
      const [table, column] = field.split('.');
      const key = field === 'user_mfa_settings.totp_secret' ? 'user_id' : 'id';
      let query = db
        .from(table)
        .select(`${key}, ${column}`)
        .like(column, `${V2}%`)
        .not(column, 'like', likePrefix(`${V2}${activeKid}:`));
      if (afterRowId) query = query.gt(key, afterRowId);
      if (upToRowId) query = query.lte(key, upToRowId);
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
