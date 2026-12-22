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
 *     hash (the same emailLookupHash as leads.email_hash), never in plaintext,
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
 *
 * US-703: the same links end every email sent to a client in an agent's name.
 * There the scope is 'client' and the id is the client_email_sends row, which
 * says which agent and which address, so the opt-out is from that agent only.
 */
import { emailLookupHash } from './spam-guard.ts';

/**
 * 'activation' is the setup emails to agents (US-702): its "capture" is the
 * agent's own account, so the id in the link is their user id.
 */
export const UNSUBSCRIBE_LISTS = ['listing', 'bio', 'activation'] as const;
export type UnsubscribeList = (typeof UNSUBSCRIBE_LISTS)[number];

/** What a link unsubscribes from: a free-tool list, or one agent ('client', US-703). */
export type UnsubscribeScope = UnsubscribeList | 'client';

/** The capture table each free tool's drip reads. */
export const CAPTURE_TABLE: Record<
  Exclude<UnsubscribeList, 'activation'>,
  'listing_email_captures' | 'instagram_bio_email_captures'
> = {
  listing: 'listing_email_captures',
  bio: 'instagram_bio_email_captures',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[0-9a-f]{64}$/;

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

function isUnsubscribeScope(value: unknown): value is UnsubscribeScope {
  return value === 'client' || isUnsubscribeList(value);
}

export async function signUnsubscribe(list: UnsubscribeScope, captureId: string, secret: string): Promise<string> {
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

/** Constant-time comparison of two equal-format hex strings. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyUnsubscribe(
  list: UnsubscribeScope,
  captureId: string,
  token: string,
  secret: string
): Promise<boolean> {
  if (!UUID_RE.test(captureId) || !TOKEN_RE.test(token)) return false;
  return safeEqual(await signUnsubscribe(list, captureId, secret), token);
}

export interface UnsubscribeRequest {
  list: UnsubscribeScope;
  /** The capture's id, or for 'client' the send's. */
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
  if (!isUnsubscribeScope(list)) return null;
  if (typeof captureId !== 'string' || !UUID_RE.test(captureId)) return null;
  if (typeof token !== 'string' || !TOKEN_RE.test(token.toLowerCase())) return null;
  return { list, captureId: captureId.toLowerCase(), token: token.toLowerCase() };
}

export interface UnsubscribeLinks {
  /** The /unsubscribe page, for the link in the email body. */
  pageUrl: string;
  /** The function a mail client POSTs to (RFC 8058). */
  oneClickUrl: string;
}

export async function unsubscribeLinks(
  list: UnsubscribeScope,
  captureId: string,
  secret: string,
  origins: { siteUrl: string; functionsUrl: string }
): Promise<UnsubscribeLinks> {
  const token = await signUnsubscribe(list, captureId, secret);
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
 * a constant from the caller, never visitor text, and so is `promise`, which
 * says what unsubscribing stops.
 */
export function unsubscribeFooterHtml(
  links: UnsubscribeLinks,
  reason: string,
  address: string | undefined = postalAddress(),
  promise = 'and we will not email you again.'
): string {
  const href = links.pageUrl.replace(/&/g, '&amp;');
  const addressLine = address ? `<br>AgentBio, ${escapeHtml(address)}` : '';
  return `<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #d3dcd7;color:#495850;font-size:12px;line-height:1.5;">${reason} <a href="${href}" style="color:#495850;">Unsubscribe</a> ${promise}${addressLine}</p>`;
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
export interface SuppressionClient {
  from(table: 'email_suppressions'): {
    select(columns: string): {
      eq(column: string, value: string): {
        maybeSingle(): PromiseLike<{ data: unknown; error: { message: string; code?: string | null } | null }>;
      };
    };
  };
}

/**
 * Whether this address has opted out. Throws on a database error: a caller
 * that cannot tell must not send.
 */
export async function isSuppressed(client: SuppressionClient, email: string, secret: string): Promise<boolean> {
  const hash = await emailLookupHash(email, secret);
  const { data, error } = await client.from('email_suppressions').select('email_hash').eq('email_hash', hash).maybeSingle();
  if (error) throw new Error(`email_suppressions lookup failed: ${error.message}`);
  return data !== null && data !== undefined;
}

/**
 * Whether an agent's own address bounced or reported our email as spam
 * (US-468). That stops their welcome email and the morning email, and nothing
 * else (owner decision, 2026-12):
 *
 *  - Lead alerts keep going to it: the new-lead email and its update
 *    (notify-lead) and the overdue chaser (scheduled-maintenance/overdue.ts)
 *    deliberately do not ask. An enquiry the agent never hears about costs more
 *    than one more refused email.
 *  - Unsubscribing does not count. It is recorded in the same table, but it is
 *    from tips or a free tool's emails, and the morning email has its own
 *    switch in Settings.
 *
 * False when it cannot apply here: no key to match on, or a database without
 * the table. Throws on any other error, so the caller does not guess.
 */
export async function hasBouncedOrComplained(
  client: SuppressionClient,
  email: string,
  secret: string | undefined
): Promise<boolean> {
  if (!secret) return false;
  const hash = await emailLookupHash(email, secret);
  const { data, error } = await client.from('email_suppressions').select('method').eq('email_hash', hash).maybeSingle();
  if (error?.code === '42P01' || error?.code === 'PGRST205') return false;
  if (error) throw new Error(`email_suppressions lookup failed: ${error.message}`);
  const method = (data as { method?: unknown } | null)?.method;
  return method === 'bounce' || method === 'complaint';
}

/** The slice of the service-role client unsubscribeAgent needs. */
export interface AgentUnsubscribeClient {
  auth: {
    admin: {
      getUserById(id: string): PromiseLike<{
        data: { user: { email?: string | null } | null } | null;
        error: { message: string; status?: number } | null;
      }>;
    };
  };
  from(table: 'email_suppressions'): {
    upsert(
      row: { email_hash: string; source: string; method: string },
      options: { onConflict: string; ignoreDuplicates: boolean }
    ): PromiseLike<{ error: { message: string } | null }>;
  };
  rpc(fn: 'turn_off_setup_tips', args: { p_user_id: string }): PromiseLike<{ error: { message: string } | null }>;
}

/**
 * Opts an agent out of setup emails (US-702): their address joins the same
 * suppression list as every other marketing email, and the switch in Settings
 * goes off so it shows what will happen. A deleted account has nothing left to
 * email, so it counts as done. Throws on any other failure.
 */
export async function unsubscribeAgent(
  client: AgentUnsubscribeClient,
  userId: string,
  secret: string,
  method: 'one_click' | 'link'
): Promise<void> {
  const { data, error } = await client.auth.admin.getUserById(userId);
  if (error && error.status !== 404) throw new Error(`reading the account: ${error.message}`);
  const email = data?.user?.email;
  if (!email) return;
  const { error: suppressError } = await client
    .from('email_suppressions')
    .upsert(
      { email_hash: await emailLookupHash(email, secret), source: 'activation', method },
      { onConflict: 'email_hash', ignoreDuplicates: true }
    );
  if (suppressError) throw new Error(`recording the opt-out: ${suppressError.message}`);
  const { error: settingError } = await client.rpc('turn_off_setup_tips', { p_user_id: userId });
  if (settingError) throw new Error(`turning setup tips off: ${settingError.message}`);
}
