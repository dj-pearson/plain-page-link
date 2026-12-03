/**
 * US-706: move profiles.phone back to plaintext.
 *
 * profiles.phone is the agent's public business number: the profile page,
 * listing pages, the page's structured data and lead auto-replies all show
 * it, and anon already holds SELECT on the column. Encrypting it (US-015)
 * protected nothing the agent was not already publishing, and broke every
 * reader that could not decrypt: visitors were shown, and emailed,
 * `enc:v1:...`. The decision is recorded in docs/security/CRYPTOGRAPHY.md.
 *
 * Per run, a bounded number of rows still holding enc:v1/enc:v2:
 *   1. hold back any value that occurs in more than one encrypted cell. An
 *      enc:v1 value is not bound to its row, so a copy of another agent's
 *      ciphertext would otherwise be opened and published on this profile;
 *   2. open it for its own row (enc:v2 opens nowhere else);
 *   3. write the plaintext only where the column still holds the ciphertext
 *      that was read (an edit made meanwhile wins).
 *
 * No Deno globals, so vitest covers it (profile-phone-unseal.test.ts).
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import type { FieldContext } from './envelope.ts';

const SEALED = /^enc:v\d+:/;

export interface SealedPhone {
  id: string;
  phone: string;
}

export interface UnsealStore {
  /** Up to `limit` profiles whose phone is ciphertext, id ascending, afterId < id <= upToId (either bound may be null). */
  listSealed(afterId: string | null, upToId: string | null, limit: number): Promise<SealedPhone[]>;
  /** Which of these values occur in more than one encrypted cell. Must throw on error. */
  duplicated(values: string[]): Promise<Set<string>>;
  /** Writes `plain` where phone still equals `old`; true when a row changed. */
  unseal(id: string, old: string, plain: string): Promise<boolean>;
}

export type DecryptPhone = (value: string, ctx: FieldContext) => Promise<string | null | undefined>;

export interface UnsealReport {
  scanned: number;
  unsealed: number;
  /** Changed by the agent between read and write. */
  changed: number;
  /** Copies of another cell's ciphertext, left encrypted (pages show no number). */
  held: number;
  /** Did not open. Left as they were; pages show no number. */
  failed: number;
  /** More rows remain for the next run. */
  truncated: boolean;
}

export async function unsealProfilePhones(
  store: UnsealStore,
  decrypt: DecryptPhone,
  options: { maxRows?: number; maxScan?: number; batchSize?: number; startAfter?: string } = {}
): Promise<UnsealReport> {
  // maxRows bounds the values decrypted per run; maxScan bounds rows read
  // (held copies included). Each run starts at a random id and wraps round,
  // so rows that never open (they are left as they were and re-read) cannot
  // hold every run up at the same place.
  let budget = Math.max(0, options.maxRows ?? 500);
  let scanBudget = Math.max(0, options.maxScan ?? budget * 5);
  const batchSize = Math.max(1, Math.min(options.batchSize ?? 100, 500));
  const startAfter = options.startAfter ?? crypto.randomUUID();
  const report: UnsealReport = { scanned: 0, unsealed: 0, changed: 0, held: 0, failed: 0, truncated: false };

  for (const [from, upTo] of [
    [startAfter, null],
    [null, startAfter],
  ] as const) {
    let after: string | null = from;
    while (true) {
      if (budget <= 0 || scanBudget <= 0) {
        report.truncated = true;
        return report;
      }
      const limit = Math.min(batchSize, budget, scanBudget);
      const page = await store.listSealed(after, upTo, limit);
      if (page.length === 0) break;
      report.scanned += page.length;
      scanBudget -= page.length;
      after = page[page.length - 1].id;

      const held = await store.duplicated([...new Set(page.map((r) => r.phone))]);
      for (const row of page) {
        if (!SEALED.test(row.phone)) continue;
        if (held.has(row.phone)) {
          report.held++;
          continue;
        }
        budget--;
        let plain: string | null | undefined;
        try {
          plain = await decrypt(row.phone, { field: 'profiles.phone', rowId: row.id });
        } catch {
          plain = null;
        }
        const value = typeof plain === 'string' ? plain.trim() : '';
        if (!value || SEALED.test(value)) {
          report.failed++;
          continue;
        }
        if (await store.unseal(row.id, row.phone, value)) report.unsealed++;
        else report.changed++;
      }
      if (page.length < limit) break;
    }
  }
  return report;
}

export function summarizeUnsealReport(r: UnsealReport): string {
  if (r.scanned === 0) return 'no encrypted profile phones left';
  const parts = [`${r.unsealed} unsealed`];
  if (r.changed) parts.push(`${r.changed} changed meanwhile`);
  if (r.held) parts.push(`${r.held} held (copies)`);
  if (r.failed) parts.push(`${r.failed} did not decrypt`);
  return parts.join(', ') + (r.truncated ? ' (more next run)' : '');
}

/** The store above, against profiles (service role). */
export function supabaseUnsealStore(db: SupabaseClient): UnsealStore {
  return {
    async listSealed(afterId, upToId, limit) {
      let query = db.from('profiles').select('id, phone').like('phone', 'enc:v%');
      if (afterId) query = query.gt('id', afterId);
      if (upToId) query = query.lte('id', upToId);
      const { data, error } = await query.order('id', { ascending: true }).limit(limit);
      if (error) throw new Error(`reading profiles.phone: ${error.message}`);
      return ((data ?? []) as { id: string; phone: string }[]).map((r) => ({ id: String(r.id), phone: String(r.phone) }));
    },
    async duplicated(values) {
      if (values.length === 0) return new Set();
      const { data, error } = await db.rpc('duplicated_pii_ciphertexts', { _values: values });
      if (error) throw new Error(`checking for copied ciphertext: ${error.message}`);
      return new Set(((data as string[] | null) ?? []).map(String));
    },
    async unseal(id, old, plain) {
      const { data, error } = await db.from('profiles').update({ phone: plain }).eq('id', id).eq('phone', old).select('id');
      if (error) throw new Error(`writing profiles.phone: ${error.message}`);
      return Array.isArray(data) && data.length > 0;
    },
  };
}
