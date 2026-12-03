/**
 * US-712 (PQC 5c), slice 1: move the lookup fingerprints already stored on
 * leads and contacts to h2 under the active kid.
 *
 * US-711 writes new fingerprints as h2 and matches every form, so nothing is
 * missed meanwhile. This turns the old ones over, so that once
 * get_lookup_hash_status() shows no v1 left on leads and contacts, matching no
 * longer needs PII_ENCRYPTION_KEY for them, and a retired kid can leave the
 * ring.
 *
 * Per table, a bounded number of rows per run, from a random place so rows
 * that never decrypt cannot starve the rest:
 *   1. read rows with a fingerprint not under h2:<activeKid>:
 *      (lookup_rehash_candidates);
 *   2. decrypt the email/phone that fingerprint stands for and compute h2;
 *   3. hand {row, ciphertext, old hashes, new hashes} to apply_lookup_rehash,
 *      which writes only while the row still holds what was read.
 *
 * A fingerprint whose value does not decrypt (or no longer normalises) is
 * left as it was and counted. A second run over the same data does nothing.
 *
 * No Deno globals, so vitest covers it (lookup-rehash.test.ts).
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import type { EncryptedField, FieldContext } from './envelope.ts';
import { writeLookupHash, type LookupField, type LookupKeys } from './lookup-hash.ts';
import type { Keyring } from './keyring.ts';

export type RehashTable = 'leads' | 'contacts';
export const REHASH_TABLES: readonly RehashTable[] = ['leads', 'contacts'];

export interface RehashRow {
  id: string;
  encrypted_email: string | null;
  encrypted_phone: string | null;
  email_hash: string | null;
  phone_hash: string | null;
}

export interface RehashUpdate {
  row_id: string;
  encrypted_email: string | null;
  encrypted_phone: string | null;
  old_email_hash: string | null;
  new_email_hash: string | null;
  old_phone_hash: string | null;
  new_phone_hash: string | null;
}

export interface RehashStore {
  /** Up to `limit` rows with a fingerprint not starting with `prefix`, id ascending, id > after. */
  candidates(table: RehashTable, prefix: string, after: string | null, limit: number): Promise<RehashRow[]>;
  /** Compare-and-swap; returns the row ids actually updated. */
  apply(table: RehashTable, rows: RehashUpdate[]): Promise<string[]>;
}

export interface RehashDeps {
  /** Plaintext, or null when empty or it does not decrypt. Must not throw. */
  decrypt(value: string | null, ctx: FieldContext): Promise<string | null>;
}

export interface TableReport {
  /** Rows read that had a fingerprint to move. */
  scanned: number;
  /** Rows written. */
  rehashed: number;
  /** Rows changed between the read and the write (left for the next run). */
  changed: number;
  /** Fingerprints left as they were: the value did not decrypt or normalise. */
  undecryptable: number;
}

export interface RehashReport {
  tables: Partial<Record<RehashTable, TableReport>>;
  /** True when the per-run budget ran out before every table was scanned. */
  truncated: boolean;
}

export interface RehashOptions {
  /** Rows processed this run, split between the tables (unused share carries over). Default 1000. */
  maxRows?: number;
  /** Rows per read and per apply call (at most 500). Default 200. */
  pageSize?: number;
  /** Where each table's scan starts; wraps round. Random by default. */
  startAfter?: string;
}

/** The h2 prefix every fingerprint should carry. */
export function activePrefix(keyring: Keyring): string {
  return `h2:${keyring.activeKid}:`;
}

const FIELD_OF: Record<RehashTable, Record<LookupField, EncryptedField>> = {
  leads: { email: 'leads.encrypted_email', phone: 'leads.encrypted_phone' },
  contacts: { email: 'contacts.encrypted_email', phone: 'contacts.encrypted_phone' },
};

function emptyReport(): TableReport {
  return { scanned: 0, rehashed: 0, changed: 0, undecryptable: 0 };
}

/**
 * The new fingerprint for one column: unchanged when it is already under the
 * active kid (or empty), h2 when the value decrypts, else null (left alone).
 */
async function newHash(
  deps: RehashDeps,
  keys: LookupKeys,
  prefix: string,
  table: RehashTable,
  field: LookupField,
  row: RehashRow
): Promise<{ hash: string | null; failed: boolean }> {
  const old = field === 'email' ? row.email_hash : row.phone_hash;
  if (old === null || old.startsWith(prefix)) return { hash: old, failed: false };
  const cipher = field === 'email' ? row.encrypted_email : row.encrypted_phone;
  const plain = cipher ? await deps.decrypt(cipher, { field: FIELD_OF[table][field], rowId: row.id }) : null;
  const hash = plain ? await writeLookupHash(keys, field, plain) : null;
  if (!hash || !hash.startsWith(prefix)) return { hash: old, failed: true };
  return { hash, failed: false };
}

export async function rehashLookupHashes(
  store: RehashStore,
  deps: RehashDeps,
  keyring: Keyring,
  options: RehashOptions = {}
): Promise<RehashReport> {
  const maxRows = options.maxRows ?? 1000;
  const pageSize = Math.min(options.pageSize ?? 200, 500);
  const start = options.startAfter ?? crypto.randomUUID();
  const prefix = activePrefix(keyring);
  // h2 only: the legacy secret plays no part in what is written here.
  const keys: LookupKeys = { keyring, legacySecret: null };
  const report: RehashReport = { tables: {}, truncated: false };
  // Each table gets its own share, so rows in one table that never decrypt
  // (and so stay candidates) cannot use up every run and starve the other.
  // What a table leaves unused passes to the next.
  let carry = 0;

  for (const [index, table] of REHASH_TABLES.entries()) {
    const tr = emptyReport();
    report.tables[table] = tr;
    let budget = Math.floor(maxRows / REHASH_TABLES.length) + (index === 0 ? maxRows % REHASH_TABLES.length : 0) + carry;
    carry = 0;
    let exhausted = false;
    // Two passes: (start, end], then [beginning, start].
    for (const pass of [0, 1] as const) {
      let after: string | null = pass === 0 ? start : null;
      for (;;) {
        if (budget <= 0) {
          report.truncated = true;
          exhausted = true;
          break;
        }
        let page = await store.candidates(table, prefix, after, Math.min(pageSize, budget));
        if (pass === 1) page = page.filter((r) => r.id <= start);
        if (page.length === 0) break;
        after = page[page.length - 1].id;
        budget -= page.length;
        tr.scanned += page.length;

        const updates: RehashUpdate[] = [];
        for (const row of page) {
          const email = await newHash(deps, keys, prefix, table, 'email', row);
          const phone = await newHash(deps, keys, prefix, table, 'phone', row);
          tr.undecryptable += Number(email.failed) + Number(phone.failed);
          if (email.hash === row.email_hash && phone.hash === row.phone_hash) continue;
          updates.push({
            row_id: row.id,
            encrypted_email: row.encrypted_email,
            encrypted_phone: row.encrypted_phone,
            old_email_hash: row.email_hash,
            new_email_hash: email.hash,
            old_phone_hash: row.phone_hash,
            new_phone_hash: phone.hash,
          });
        }
        if (updates.length > 0) {
          const written = await store.apply(table, updates);
          tr.rehashed += written.length;
          tr.changed += updates.length - written.length;
        }
        if (pass === 1 && after >= start) break;
      }
      if (exhausted) break;
    }
    carry = Math.max(budget, 0);
  }
  return report;
}

export function summarizeRehashReport(report: RehashReport): string {
  const parts = REHASH_TABLES.filter((t) => report.tables[t]).map((t) => {
    const r = report.tables[t]!;
    return (
      `${t}: ${r.rehashed} re-hashed` +
      (r.changed ? `, ${r.changed} changed meanwhile` : '') +
      (r.undecryptable ? `, ${r.undecryptable} left (did not decrypt)` : '')
    );
  });
  return (parts.join('; ') || 'nothing to do') + (report.truncated ? ' (more next run)' : '');
}

export function supabaseRehashStore(db: SupabaseClient): RehashStore {
  return {
    async candidates(table, prefix, after, limit) {
      const { data, error } = await db.rpc('lookup_rehash_candidates', {
        _table: table,
        _prefix: prefix,
        _after: after,
        _limit: limit,
      });
      if (error) throw new Error(`lookup_rehash_candidates(${table}) failed: ${error.message}`);
      return (data ?? []) as RehashRow[];
    },
    async apply(table, rows) {
      const { data, error } = await db.rpc('apply_lookup_rehash', { _table: table, _rows: rows });
      if (error) throw new Error(`apply_lookup_rehash(${table}) failed: ${error.message}`);
      return ((data ?? []) as Array<string | { apply_lookup_rehash: string }>).map((v) =>
        typeof v === 'string' ? v : v.apply_lookup_rehash
      );
    },
  };
}
