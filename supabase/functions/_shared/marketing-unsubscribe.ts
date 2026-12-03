/**
 * Unsubscribing from the free-tool drips (US-425).
 *
 * The listing-generator drip linked `${SITE_URL}/unsubscribe`, a route the app
 * never had: the link rendered the profile 404. The bio-analyzer drip had no
 * link at all, neither drip sent a List-Unsubscribe header, and nothing checked
 * for an opt-out before sending. For marketing email that is a CAN-SPAM and
 * GDPR gap, and the privacy policy promised otherwise.
 *
 * How it works now:
 *
 *   - Every drip email carries a link to /unsubscribe?l=<list>&c=<capture>&t=<token>
 *     and RFC 8058 List-Unsubscribe / List-Unsubscribe-Post headers pointing at
 *     the email-unsubscribe function with the same three parameters, so a mail
 *     client's own "Unsubscribe" button works with one click.
 *   - The token is an HMAC of the list and capture id, so a link cannot be
 *     forged for someone else's capture and carries no email address.
 *   - email-unsubscribe records the address in email_suppressions by its keyed
 *     hash (the same fingerprint as leads.email_hash, lookup-hash.ts), never in plaintext,
 *     and ends that capture's sequence.
 *   - Every drip send asks isSuppressed() first. The suppression is per
 *     address, so it also covers that person's later captures and the other
 *     tool's drip.
 *   - resend-webhook (US-448) adds hard bounces and spam complaints to the
 *     same table, so isSuppressed() stops those addresses too.
 *
 * The /unsubscribe page asks for a click before it posts: link scanners and
 * prefetchers follow GET links, and an opt-out they trigger is one the person
 * never made.
 */
import { lookupHashCandidates, type LookupKeys } from './lookup-hash.ts';
import { hmacKey, type Keyring } from './keyring.ts';

export const UNSUBSCRIBE_LISTS = ['listing', 'bio'] as const;
export type UnsubscribeList = (typeof UNSUBSCRIBE_LISTS)[number];

/** The capture table each list's drip reads. */
export const CAPTURE_TABLE: Record<UnsubscribeList, 'listing_email_captures' | 'instagram_bio_email_captures'> = {
  listing: 'listing_email_captures',
  bio: 'instagram_bio_email_captures',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** v1: hex HMAC-SHA256 under PII_ENCRYPTION_KEY (US-425). */
const TOKEN_RE = /^[0-9a-f]{64}$/;
/** v2: `u2.<kid>.<hex HMAC-SHA-384>` under the keyring's unsubscribe subkey (US-696). */
const TOKEN_V2_RE = /^u2\.([A-Za-z0-9][A-Za-z0-9_-]{0,15})\.([0-9a-f]{96})$/;

/**
 * v1 links already sitting in inboxes keep working until this date, 24 months
 * after v2 shipped (CAN-SPAM requires an opt-out to work for at least 30 days
 * after sending; a drip email can be read long after that). Remove v1 after it.
 */
export const V1_TOKENS_ACCEPTED_UNTIL = new Date('2028-12-03T00:00:00Z');

/** Whether a (parsed) token is v2, i.e. needs the keyring to verify. */
export function isV2UnsubscribeToken(token: string): boolean {
  return TOKEN_V2_RE.test(token);
}

export function isUnsubscribeList(value: unknown): value is UnsubscribeList {
  return typeof value === 'string' && (UNSUBSCRIBE_LISTS as readonly string[]).includes(value);
}

/**
 * The key the tokens and the suppression hashes are made with: the PII key
 * submit-lead already uses for leads.email_hash. Undefined when unset — the
 * drips then cannot offer a working opt-out and must not send (see callers).
 */
export function unsubscribeSecret(): string | undefined {
  const value = Deno.env.get('PII_ENCRYPTION_KEY') ?? Deno.env.get('ENCRYPTION_KEY');
  return value && value.trim() ? value : undefined;
}

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A v1 token. Only for keyrings not yet configured, and to verify links already sent. */
export async function signUnsubscribe(list: UnsubscribeList, captureId: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    // Domain-separated from every other use of the same key.
    enc.encode(`marketing-unsubscribe:v1:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${list}:${captureId.toLowerCase()}`));
  return hex(sig);
}

function v2Message(list: UnsubscribeList, captureId: string): Uint8Array {
  return new TextEncoder().encode(`agentbio/unsubscribe/v2|${list}|${captureId.toLowerCase()}`);
}

/**
 * A v2 token (US-696): HMAC-SHA-384 (CNSA 2.0) under the keyring's
 * `unsubscribe` subkey for `kid`, so it no longer depends on
 * PII_ENCRYPTION_KEY and survives a change of active kid.
 */
export async function signUnsubscribeV2(
  list: UnsubscribeList,
  captureId: string,
  keyring: Keyring,
  kid = keyring.activeKid
): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(keyring, 'unsubscribe', kid), v2Message(list, captureId) as BufferSource);
  return `u2.${kid}.${hex(sig)}`;
}

function hexToBytes(value: string): Uint8Array {
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Constant-time comparison of two equal-format hex strings. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface UnsubscribeKeys {
  /** PII_ENCRYPTION_KEY: verifies v1 tokens until V1_TOKENS_ACCEPTED_UNTIL. */
  secret?: string;
  /** The keyring (US-693): signs and verifies v2 tokens. */
  keyring?: Keyring | null;
}

/**
 * Whether `token` is a real link for this list and capture. A v2 token is
 * checked under the kid it names, which must still be in the keyring, so a
 * change of PII_ACTIVE_KID breaks no link already sent. A v1 token is checked
 * against PII_ENCRYPTION_KEY until V1_TOKENS_ACCEPTED_UNTIL.
 */
export async function verifyUnsubscribe(
  list: UnsubscribeList,
  captureId: string,
  token: string,
  keys: UnsubscribeKeys,
  now: Date = new Date()
): Promise<boolean> {
  if (!UUID_RE.test(captureId)) return false;
  const v2 = TOKEN_V2_RE.exec(token);
  if (v2) {
    if (!keys.keyring) return false;
    // Only the kid the token names is derived; it must still be in the ring.
    if (!keys.keyring.kids.includes(v2[1])) return false;
    const key = await hmacKey(keys.keyring, 'unsubscribe', v2[1]);
    // crypto.subtle.verify compares in constant time.
    return crypto.subtle.verify('HMAC', key, hexToBytes(v2[2]) as BufferSource, v2Message(list, captureId) as BufferSource);
  }
  if (!TOKEN_RE.test(token) || !keys.secret) return false;
  if (now.getTime() >= V1_TOKENS_ACCEPTED_UNTIL.getTime()) return false;
  return safeEqual(await signUnsubscribe(list, captureId, keys.secret), token);
}

export interface UnsubscribeRequest {
  list: UnsubscribeList;
  captureId: string;
  token: string;
}

/**
 * Reads the three parameters from the query string (a mail client's one-click
 * POST, which sends only `List-Unsubscribe=One-Click` as its body) or from a
 * JSON body (the /unsubscribe page). Null when anything is missing or malformed.
 */
export function parseUnsubscribeRequest(url: URL, body: unknown): UnsubscribeRequest | null {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const list = url.searchParams.get('l') ?? b.list;
  const captureId = url.searchParams.get('c') ?? b.captureId;
  const token = url.searchParams.get('t') ?? b.token;
  if (!isUnsubscribeList(list)) return null;
  if (typeof captureId !== 'string' || !UUID_RE.test(captureId)) return null;
  if (typeof token !== 'string') return null;
  // A v2 token keeps its kid's case; a v1 token is hex in either case.
  if (TOKEN_V2_RE.test(token)) return { list, captureId: captureId.toLowerCase(), token };
  if (!TOKEN_RE.test(token.toLowerCase())) return null;
  return { list, captureId: captureId.toLowerCase(), token: token.toLowerCase() };
}

export interface UnsubscribeLinks {
  /** The /unsubscribe page, for the link in the email body. */
  pageUrl: string;
  /** The function a mail client POSTs to (RFC 8058). */
  oneClickUrl: string;
}

/**
 * The links for one email. With a keyring they carry a v2 token; without one
 * (before PII_KEYRING is set) a v1 token under `keys.secret`.
 */
export async function unsubscribeLinks(
  list: UnsubscribeList,
  captureId: string,
  keys: UnsubscribeKeys,
  origins: { siteUrl: string; functionsUrl: string }
): Promise<UnsubscribeLinks> {
  let token: string;
  if (keys.keyring) token = await signUnsubscribeV2(list, captureId, keys.keyring);
  else if (keys.secret) token = await signUnsubscribe(list, captureId, keys.secret);
  else throw new Error('No key to sign an unsubscribe link with');
  const query = new URLSearchParams({ l: list, c: captureId.toLowerCase(), t: token }).toString();
  return {
    pageUrl: `${origins.siteUrl}/unsubscribe?${query}`,
    oneClickUrl: `${origins.functionsUrl}/email-unsubscribe?${query}`,
  };
}

/** RFC 2369 / RFC 8058 headers: the mail client's own Unsubscribe button. */
export function unsubscribeHeaders(links: UnsubscribeLinks): Record<string, string> {
  return {
    'List-Unsubscribe': `<${links.oneClickUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

/**
 * CAN-SPAM (15 U.S.C. 7704(a)(5)) requires a commercial email to carry the
 * sender's valid physical postal address (US-447). None of the drips did. The
 * address is one config value, COMPANY_POSTAL_ADDRESS on the edge-functions
 * deployment (a street address, or a registered PO box / private mailbox), so
 * every drip footer prints the same thing and changing it is one setting.
 * Lines may be separated by newlines; they are joined with commas.
 *
 * Undefined while the owner has not set it: the footer then omits the line
 * rather than printing a placeholder that would look like an address.
 */
export function postalAddress(): string | undefined {
  // typeof guard: the footer builders are also exercised outside Deno (vitest).
  const value = typeof Deno === 'undefined' ? undefined : Deno.env.get('COMPANY_POSTAL_ADDRESS');
  if (!value) return undefined;
  const lines = value
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/,$/, ''))
    .filter(Boolean);
  return lines.length ? lines.join(', ') : undefined;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The footer for the HTML body: why they got it, the unsubscribe link and the
 * postal address. Every free-tool drip email ends with this, so the CAN-SPAM
 * parts are written once. The URL is ours (hex, uuid, fixed list); `reason` is
 * a constant from the caller, never visitor text.
 */
export function unsubscribeFooterHtml(
  links: UnsubscribeLinks,
  reason: string,
  address: string | undefined = postalAddress()
): string {
  const href = links.pageUrl.replace(/&/g, '&amp;');
  const addressLine = address ? `<br>AgentBio, ${escapeHtml(address)}` : '';
  return `<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e5e7eb;color:#52606d;font-size:12px;line-height:1.5;">${reason} <a href="${href}" style="color:#52606d;">Unsubscribe</a> and we will not email you again.${addressLine}</p>`;
}

export function unsubscribeFooterText(
  links: UnsubscribeLinks,
  reason: string,
  address: string | undefined = postalAddress()
): string {
  const line = `${reason} Unsubscribe: ${links.pageUrl}`;
  return address ? `${line}\nAgentBio, ${address}` : line;
}

/** The slice of the Supabase client isSuppressed needs, so tests can fake it. */
type SuppressionResult = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;

/** The filters isSuppressed chains on a select. */
export interface SuppressionQuery {
  in(column: string, values: string[]): SuppressionQuery;
  like(column: string, pattern: string): SuppressionQuery;
  not(column: string, operator: 'like', pattern: string): SuppressionQuery;
  limit(n: number): SuppressionResult;
}

export interface SuppressionClient {
  from(table: 'email_suppressions'): {
    select(columns: string): SuppressionQuery;
  };
}

/** A LIKE pattern that matches `prefix` literally (kids may contain `_`). */
export function likePrefix(prefix: string): string {
  return `${prefix.replace(/[\\_%]/g, '\\$&')}%`;
}

/** Thrown when an opt-out may exist that this process cannot recognise. */
export class SuppressionCheckUnavailable extends Error {}

/**
 * Whether this address has opted out. Throws on a database error: a caller
 * that cannot tell must not send.
 */
export async function isSuppressed(client: SuppressionClient, email: string, keys: LookupKeys): Promise<boolean> {
  // US-717: an opt-out stored in a form this process cannot compute (v1
  // without PII_ENCRYPTION_KEY, h2 under a kid no longer in the ring, or
  // anything at all with no key) would silently read as "not opted out". If
  // any such row exists, this process cannot tell, so it must not send.
  let unmatched = client.from('email_suppressions').select('email_hash');
  for (const kid of keys.keyring?.kids ?? []) unmatched = unmatched.not('email_hash', 'like', likePrefix(`h2:${kid}:`));
  if (keys.legacySecret) unmatched = unmatched.like('email_hash', 'h2:%');
  {
    const { data, error } = await unmatched.limit(1);
    if (error) throw new Error(`email_suppressions lookup failed: ${error.message}`);
    if (Array.isArray(data) && data.length > 0) {
      throw new SuppressionCheckUnavailable(
        'an email opt-out is stored in a form this deployment cannot match (v1 without PII_ENCRYPTION_KEY, or a kid ' +
          'no longer in PII_KEYRING); refusing to send (US-717)'
      );
    }
  }
  // Every form the opt-out may be stored in (US-711): h2 under any kid, or v1.
  const hashes = await lookupHashCandidates(keys, 'email', email);
  if (hashes.length === 0) return false;
  const { data, error } = await client
    .from('email_suppressions')
    .select('email_hash')
    .in('email_hash', hashes)
    .limit(1);
  if (error) throw new Error(`email_suppressions lookup failed: ${error.message}`);
  return Array.isArray(data) && data.length > 0;
}
