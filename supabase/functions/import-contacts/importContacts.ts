/**
 * One batch of a client import (US-700). No Deno globals, so vitest covers it.
 *
 * The work, in order: every one of the agent's existing clients must carry a
 * lookup fingerprint before anything is compared (a client added a minute ago,
 * or never hashed, would otherwise be imported a second time), then the rows
 * are checked, encrypted, and handed to import_contacts(), which does the
 * duplicate check, the plan limit and the insert in one transaction under a
 * per-agent lock.
 *
 * Repeating a batch is safe. Each row's contact id is derived from the agent,
 * the import and the row, so a request whose answer was lost and is sent again
 * finds its own rows and reports them as added, not as duplicates.
 *
 * Nothing here logs or throws a value from a row.
 */
import {
  checkImportRow,
  IMPORT_BATCH_ROWS,
  IMPORT_FIELDS,
  IMPORT_RELATIONSHIPS,
  type DateOrder,
  type ImportContact,
  type ImportField,
} from '../_shared/contact-import.ts';
import { lookupHashes, type HashBatchResult } from '../_shared/contact-lookup-hashes.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ImportRequest {
  importId: string;
  relationship: string;
  dateOrder: DateOrder;
  rows: ({ row: number } & Partial<Record<ImportField, unknown>>)[];
}

export type ImportRowStatus = 'added' | 'duplicate' | 'over_limit' | 'invalid' | 'failed';

export interface ImportRowResult {
  row: number;
  status: ImportRowStatus;
  /** For 'invalid' only: what is wrong with the row, for the agent. */
  reason?: string;
}

export type ImportResponse =
  /** Existing clients are still being fingerprinted: send the same batch again. */
  { status: 'preparing' } | { status: 'done'; results: ImportRowResult[] };

/** What import_contacts() is given for one person. */
export interface StoredImportRow {
  row: number;
  id: string;
  first_name: string;
  last_name: string | null;
  encrypted_email: string | null;
  encrypted_phone: string | null;
  email_hash: string | null;
  phone_hash: string | null;
  relationship: string;
  tags: string[];
  address: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
  notes: string | null;
  key_dates: ImportContact['key_dates'];
}

export type WriteResult =
  | { ready: false }
  | { ready: true; results: { row: number; status: ImportRowStatus }[] };

export interface ImportDeps {
  hashSecret: string;
  today: Date;
  /** Fingerprints a batch of the caller's clients that have none. */
  hashExisting(): Promise<HashBatchResult>;
  /** Ciphertext for each value, nulls kept in place. Throws rather than return plaintext. */
  encrypt(values: (string | null)[]): Promise<(string | null)[]>;
  /** import_contacts(). `ready: false` when a client without a fingerprint appeared meanwhile. */
  write(rows: StoredImportRow[]): Promise<WriteResult>;
}

/** The agent's existing clients cannot be checked, so nothing may be added. */
export class CannotCheckExistingError extends Error {
  constructor() {
    super('Existing clients could not be checked for duplicates');
  }
}

export type ParsedImportRequest =
  | { ok: true; request: ImportRequest }
  | { ok: false; message: string };

/** Checks the envelope. The rows' own values are checked one by one later. */
export function parseImportRequest(body: unknown): ParsedImportRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'The request must be a JSON object' };
  }
  const { importId, relationship, dateOrder, rows } = body as Record<string, unknown>;
  if (typeof importId !== 'string' || !UUID_RE.test(importId)) {
    return { ok: false, message: 'importId must be a uuid' };
  }
  if (!(IMPORT_RELATIONSHIPS as readonly unknown[]).includes(relationship)) {
    return { ok: false, message: 'relationship is not one of the allowed values' };
  }
  if (dateOrder !== 'mdy' && dateOrder !== 'dmy') {
    return { ok: false, message: "dateOrder must be 'mdy' or 'dmy'" };
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: false, message: 'rows must be a list with at least one row' };
  }
  if (rows.length > IMPORT_BATCH_ROWS) {
    return { ok: false, message: `rows may contain at most ${IMPORT_BATCH_ROWS} rows` };
  }

  const seen = new Set<number>();
  const clean: ImportRequest['rows'] = [];
  for (const entry of rows as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, message: 'Every row must be an object' };
    }
    const source = entry as Record<string, unknown>;
    const row = source.row;
    if (typeof row !== 'number' || !Number.isInteger(row) || row < 1 || row > 1_000_000) {
      return { ok: false, message: 'Every row needs a whole number in row' };
    }
    if (seen.has(row)) return { ok: false, message: 'Two rows have the same number' };
    seen.add(row);
    // Only the fields we know. A user_id or an id sent here goes nowhere.
    const picked: ImportRequest['rows'][number] = { row };
    for (const field of IMPORT_FIELDS) {
      const value = source[field];
      if (value === undefined || value === null) continue;
      if (typeof value !== 'string') {
        return { ok: false, message: 'Row values must be text' };
      }
      picked[field] = value;
    }
    clean.push(picked);
  }
  return {
    ok: true,
    request: { importId, relationship: relationship as string, dateOrder, rows: clean },
  };
}

/** The same person in the same import always gets the same id. */
export async function importedContactId(
  secret: string,
  userId: string,
  importId: string,
  row: number
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(`contact-import-id:v1:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, enc.encode(`${userId}:${importId.toLowerCase()}:${row}`))
  ).slice(0, 16);
  // Version 8 (application-defined), RFC 9562 variant.
  sig[6] = (sig[6] & 0x0f) | 0x80;
  sig[8] = (sig[8] & 0x3f) | 0x80;
  const hex = Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

export async function importBatch(
  deps: ImportDeps,
  userId: string,
  request: ImportRequest
): Promise<ImportResponse> {
  const hashing = await deps.hashExisting();
  if (hashing.failed > 0 && hashing.hashed === 0) throw new CannotCheckExistingError();
  if (!hashing.complete || hashing.failed > 0) return { status: 'preparing' };

  const results: ImportRowResult[] = [];
  const valid: { row: number; contact: ImportContact }[] = [];
  for (const row of request.rows) {
    const checked = checkImportRow(row, { dateOrder: request.dateOrder, today: deps.today });
    if (checked.ok === false) {
      results.push({ row: row.row, status: 'invalid', reason: checked.errors.join('; ') });
    } else {
      valid.push({ row: row.row, contact: checked.contact });
    }
  }
  if (valid.length === 0) return { status: 'done', results };

  const encrypted = await deps.encrypt(valid.flatMap((v) => [v.contact.email, v.contact.phone]));
  const stored = await Promise.all(
    valid.map(async ({ row, contact }, i): Promise<StoredImportRow> => {
      const { email, phone, ...rest } = contact;
      const [id, hashes] = await Promise.all([
        importedContactId(deps.hashSecret, userId, request.importId, row),
        lookupHashes(email, phone, deps.hashSecret),
      ]);
      return {
        ...rest,
        ...hashes,
        row,
        id,
        relationship: request.relationship,
        encrypted_email: encrypted[2 * i],
        encrypted_phone: encrypted[2 * i + 1],
      };
    })
  );

  const written = await deps.write(stored);
  if (!written.ready) return { status: 'preparing' };
  results.push(...written.results.map(({ row, status }) => ({ row, status })));
  return { status: 'done', results: results.sort((a, b) => a.row - b.row) };
}
