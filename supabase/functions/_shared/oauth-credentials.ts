/**
 * US-703: the search-console and analytics OAuth tokens are long-lived keys
 * to the owner's Google, Bing and Yandex accounts. They were stored in
 * plaintext. Every write now seals access_token and refresh_token as enc:v2
 * (AES-256-GCM, bound to table, column and row id) and every read opens them.
 *
 * A row written before this still holds plaintext; decryptField returns that
 * unchanged, so connected accounts keep syncing until the backfill (US-713)
 * seals them. Encrypt and decrypt are injectable so vitest can hold the logic.
 */
import { decryptField, encryptField, type EncryptedField } from './encryption.ts';

export const OAUTH_CREDENTIAL_TABLES = [
  'gsc_oauth_credentials',
  'ga4_oauth_credentials',
  'bing_webmaster_oauth_credentials',
  'yandex_webmaster_oauth_credentials',
] as const;
export type OAuthCredentialTable = (typeof OAUTH_CREDENTIAL_TABLES)[number];

export const OAUTH_TOKEN_COLUMNS = ['access_token', 'refresh_token'] as const;
type TokenColumn = (typeof OAUTH_TOKEN_COLUMNS)[number];

type Encrypt = (value: string | null | undefined, ctx: { field: EncryptedField; rowId: string }) => Promise<string | null | undefined>;
type Decrypt = Encrypt;

export interface OAuthTokens {
  access_token?: string | null;
  refresh_token?: string | null;
}

function field(table: OAuthCredentialTable, column: TokenColumn): EncryptedField {
  return `${table}.${column}` as EncryptedField;
}

/**
 * The token columns of one row, sealed for writing. A column that is absent
 * (undefined) stays absent, so an update can leave refresh_token as it is.
 */
export async function sealOAuthTokens<T extends OAuthTokens>(
  table: OAuthCredentialTable,
  rowId: string,
  tokens: T,
  encrypt: Encrypt = encryptField
): Promise<T> {
  const out: T = { ...tokens };
  for (const column of OAUTH_TOKEN_COLUMNS) {
    if (!(column in tokens) || tokens[column] === undefined) {
      delete out[column];
      continue;
    }
    out[column] = (await encrypt(tokens[column], { field: field(table, column), rowId })) as T[typeof column];
  }
  return out;
}

/**
 * A row as read, with its token columns opened. Throws when a ciphertext will
 * not open (wrong row, wrong key): the caller answers "reconnect", never
 * sends ciphertext to a provider.
 */
export async function openOAuthTokens<T extends OAuthTokens & { id: string }>(
  table: OAuthCredentialTable,
  row: T,
  decrypt: Decrypt = decryptField
): Promise<T> {
  const out: T = { ...row };
  for (const column of OAUTH_TOKEN_COLUMNS) {
    if (!(column in row)) continue;
    out[column] = (await decrypt(row[column], { field: field(table, column), rowId: row.id })) as T[typeof column];
  }
  return out;
}
