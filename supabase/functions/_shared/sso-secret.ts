/**
 * US-714: the enterprise SSO OIDC client secret, sealed at rest.
 *
 * The admin dashboard can set or replace the secret (sso-config-secret) but
 * never read it back; sso-callback opens it for the token exchange. Pure, so
 * vitest holds it (sso-secret.test.ts).
 */
import type { FieldContext } from './envelope.ts';

export const SSO_SECRET_FIELD = 'enterprise_sso_config.oidc_client_secret' as const;
/** Client secrets are tens of characters; anything this long is a mistake. */
export const MAX_SSO_SECRET_LENGTH = 4096;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SetSecretRequest = { ok: true; configId: string; secret: string | null } | { ok: false; message: string };

/** `{ configId, secret }`; an empty or null secret clears it. */
export function parseSetSecretBody(body: unknown): SetSecretRequest {
  if (!body || typeof body !== 'object') return { ok: false, message: 'Expected a JSON object' };
  const { configId, secret } = body as Record<string, unknown>;
  if (typeof configId !== 'string' || !UUID_RE.test(configId)) {
    return { ok: false, message: 'configId must be a uuid' };
  }
  if (secret === null || secret === undefined || secret === '') return { ok: true, configId, secret: null };
  if (typeof secret !== 'string') return { ok: false, message: 'secret must be a string' };
  const trimmed = secret.trim();
  if (trimmed === '') return { ok: true, configId, secret: null };
  if (trimmed.length > MAX_SSO_SECRET_LENGTH) return { ok: false, message: 'secret is too long' };
  if (/^enc:/i.test(trimmed)) return { ok: false, message: 'Enter the client secret itself' };
  return { ok: true, configId, secret: trimmed };
}

/** What an admin sees when the secret cannot be used; never the value. */
export const SSO_SECRET_MISSING = 'This SSO connection has no client secret. An administrator must enter it in SSO settings.';
export const SSO_SECRET_UNREADABLE =
  'This SSO connection\'s client secret could not be decrypted. An administrator must re-enter it in SSO settings.';

export type OpenedSecret = { ok: true; secret: string } | { ok: false; message: string };

/**
 * The stored secret, opened. A legacy plaintext value (sealed by the US-713
 * job on its next run) opens as itself, as decryptField returns it.
 */
export async function openSsoClientSecret(
  stored: string | null | undefined,
  configId: string,
  decrypt: (value: string, ctx: FieldContext) => Promise<string | null | undefined>
): Promise<OpenedSecret> {
  if (!stored) return { ok: false, message: SSO_SECRET_MISSING };
  try {
    const plain = await decrypt(stored, { field: SSO_SECRET_FIELD, rowId: configId });
    if (!plain || /^enc:/i.test(plain)) return { ok: false, message: SSO_SECRET_UNREADABLE };
    return { ok: true, secret: plain };
  } catch {
    return { ok: false, message: SSO_SECRET_UNREADABLE };
  }
}
