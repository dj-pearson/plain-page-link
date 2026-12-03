/**
 * US-705: pii-crypto's `encrypt` op, without Deno globals (encryptOp.test.ts).
 *
 * Request: { op: 'encrypt', values: (string|null)[], targets?: Target[] }.
 *
 * - With `targets` (one per value, same positions), each value is sealed for
 *   its own row: `{ field, rowId }` names the column and the row it will be
 *   written to, and the server encrypts with encryptField, so the result is
 *   enc:v2 bound to that row once PII_KEYRING is set (US-694). On an insert
 *   the browser chooses the row id (crypto.randomUUID()) and inserts with it.
 * - Without `targets` (a bundle cached from before US-705), values are sealed
 *   as enc:v1, as before. Remove this path with US-697.
 *
 * Binding is to the row, not to the caller: an assigned teammate saving a
 * lead writes a value the owner opens, because both open it for that lead.
 *
 * Fails closed: any value that does not come back as ciphertext fails the
 * whole call, so the browser never stores plaintext in an encrypted_* column.
 */
import type { EncryptedField, FieldContext } from '../_shared/envelope.ts';

/**
 * The columns the dashboard writes. MFA secrets are server-only, and
 * profiles.phone is the agent's public number, stored as plaintext (US-706).
 */
export const BROWSER_ENCRYPT_FIELDS: readonly EncryptedField[] = [
  'leads.encrypted_email',
  'leads.encrypted_phone',
  'contacts.encrypted_email',
  'contacts.encrypted_phone',
];

// One page of leads is 2 fields x 50 rows; 200 leaves headroom. An enc:v1 value
// (legacy requests) costs a 100k-iteration PBKDF2, so this also bounds how
// long one request can hold a worker.
export const MAX_ENCRYPT_VALUES = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface EncryptRequest {
  values: (string | null)[];
  /** Null for a legacy values-only request. */
  targets: FieldContext[] | null;
}

export type Parsed = { ok: true; request: EncryptRequest } | { ok: false; message: string };

export function parseEncryptRequest(body: { values?: unknown; targets?: unknown }): Parsed {
  const { values, targets } = body;
  if (!Array.isArray(values)) return { ok: false, message: 'values must be an array' };
  if (values.length > MAX_ENCRYPT_VALUES) {
    return { ok: false, message: `values may contain at most ${MAX_ENCRYPT_VALUES} entries` };
  }
  if (values.some((v) => v !== null && v !== undefined && typeof v !== 'string')) {
    return { ok: false, message: 'values must contain only strings or null' };
  }
  const vals = values.map((v) => (v === undefined ? null : v)) as (string | null)[];
  if (targets === undefined || targets === null) return { ok: true, request: { values: vals, targets: null } };

  if (!Array.isArray(targets) || targets.length !== vals.length) {
    return { ok: false, message: 'targets must be an array with one entry per value' };
  }
  const out: FieldContext[] = [];
  for (const t of targets) {
    const field = (t as { field?: unknown })?.field;
    const rowId = (t as { rowId?: unknown })?.rowId;
    if (typeof field !== 'string' || !BROWSER_ENCRYPT_FIELDS.includes(field as EncryptedField)) {
      return { ok: false, message: `targets[].field must be one of ${BROWSER_ENCRYPT_FIELDS.join(', ')}` };
    }
    if (typeof rowId !== 'string' || !UUID_RE.test(rowId)) {
      return { ok: false, message: 'targets[].rowId must be a uuid' };
    }
    out.push({ field: field as EncryptedField, rowId: rowId.toLowerCase() });
  }
  return { ok: true, request: { values: vals, targets: out } };
}

export interface EncryptDeps {
  encryptField(value: string, ctx: FieldContext): Promise<string | null | undefined>;
  /** Legacy enc:v1, for values-only requests. */
  encryptSecret(value: string): Promise<string | null | undefined>;
  isEncrypted(value: string | null | undefined): boolean;
}

/** The sealed values, in the request's positions; throws if any is not ciphertext. */
export async function runEncrypt(request: EncryptRequest, deps: EncryptDeps): Promise<(string | null)[]> {
  const out = await Promise.all(
    request.values.map(async (v, i) => {
      if (v === null || v === '') return v;
      const sealed = request.targets ? await deps.encryptField(v, request.targets[i]) : await deps.encryptSecret(v);
      return sealed ?? null;
    })
  );
  out.forEach((v, i) => {
    const input = request.values[i];
    if (typeof input === 'string' && input !== '' && !deps.isEncrypted(v)) {
      throw new Error('a value did not come back encrypted');
    }
  });
  return out;
}
