/**
 * US-707: opening a row's email and phone without ever handing back
 * ciphertext.
 *
 * pii-crypto used to return the stored value when it would not decrypt (a
 * corrupt value, a retired kid, a keyring outage), which put leads'
 * encrypted_* on the wire to a browser that US-254 had made unable to read
 * it. The GDPR export failed the whole document instead. Both now get a null
 * for that field and its name in `undecryptable`, so the dashboard can say
 * "could not decrypt" and the export can say which values it could not open.
 *
 * Pure: the decrypt is injected, so this has no Deno globals.
 */
export type DetailField = 'email' | 'phone';

export type OpenValue = (value: string, field: DetailField) => Promise<string | null | undefined>;

/** True for anything in either envelope; such a value must never leave as "plaintext". */
export function looksEncrypted(value: unknown): boolean {
  return typeof value === 'string' && /^enc:v\d+:/.test(value);
}

/**
 * A failure of the setup rather than of one value: no keyring, an invalid
 * keyring, or no legacy key. Every value would fail the same way, so a caller
 * that must not report "done" with nothing in it (the GDPR export) rethrows
 * these and retries, instead of exporting nulls. Matched by name and message
 * so this module needs no import from the Deno-side keyring.
 */
export function isConfigurationError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'KeyringError') return true;
  return /needs PII_KEYRING|PII_ENCRYPTION_KEY is missing/.test(err.message);
}

export interface OpenDetailsOptions {
  /** Errors to let through instead of flagging the field. */
  rethrow?: (err: unknown) => boolean;
}

export interface OpenedDetails {
  email: string | null;
  phone: string | null;
  /** Present only when a field held a value that would not open. */
  undecryptable?: DetailField[];
}

export async function openDetails(
  stored: { email: string | null | undefined; phone: string | null | undefined },
  open: OpenValue,
  opts: OpenDetailsOptions = {}
): Promise<OpenedDetails> {
  const out: OpenedDetails = { email: null, phone: null };
  const failed: DetailField[] = [];
  for (const field of ['email', 'phone'] as const) {
    const value = stored[field];
    if (value === null || value === undefined || value === '') continue;
    try {
      const plain = await open(value, field);
      if (typeof plain === 'string' && plain !== '' && !looksEncrypted(plain)) {
        out[field] = plain;
      } else if (plain === null || plain === undefined || plain === '') {
        out[field] = null;
      } else {
        failed.push(field); // still ciphertext (e.g. encrypted twice)
      }
    } catch (err) {
      if (opts.rethrow?.(err)) throw err;
      failed.push(field);
    }
  }
  if (failed.length) out.undecryptable = failed;
  return out;
}
