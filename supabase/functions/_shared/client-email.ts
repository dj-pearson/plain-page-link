/**
 * Email a client in the agent's name (US-703). The only way to do it:
 * follow-up sequences, listing sends and anything later call
 * sendClientEmail(), or checkClientEmail() to ask first.
 *
 * What it guarantees:
 *
 *  - Marketing goes only to a person with recorded consent, from an agent with
 *    a postal address, to an address that has not opted out, bounced or
 *    complained. Every refusal has a typed reason and is not charged.
 *  - Anything that cannot be read is a refusal ('not_available'), including a
 *    database without migration 20261222000703. The rules are one database
 *    call, begin_client_email_send(), which also charges the plan and records
 *    the send, so there is no gap between checking and sending.
 *  - 'transactional' skips consent for two purposes only. Answering an enquiry
 *    needs the id of that enquiry, which the database checks is this agent's,
 *    from this same address, in the last 30 days. The details of an
 *    appointment (US-727) need a key naming one, which the database checks is
 *    this agent's, with this person, still to come and at that version. A
 *    caller cannot turn a newsletter into either by changing a word.
 *  - One idempotency key sends at most one email, however often it is retried.
 *
 * When the provider does not answer (a timeout, a dropped connection, a 5xx)
 * the email may or may not have gone. The result is 'unknown', the send stays
 * charged, and the client's timeline says delivery is not confirmed. Calling
 * again with the same key within 23 hours repeats the request with the same
 * provider key, which the provider answers without sending twice. After that
 * it is never sent again under that key.
 *
 * Addresses are ciphertext at rest and are opened here only. Nothing in this
 * file logs an address, a name, a subject or a body: only steps and codes.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { buildIcs, type CalendarEvent } from './calendar.ts';
import { decryptSecret, isEncrypted } from './encryption.ts';
import { getFunctionsUrl, getSiteUrl } from './env.ts';
import { escapeHtml } from './email.ts';
import { reportError } from './report.ts';
import { emailLookupHash } from './spam-guard.ts';
import {
  unsubscribeHeaders,
  unsubscribeLinks,
  unsubscribeSecret,
  type UnsubscribeLinks,
} from './marketing-unsubscribe.ts';

export const SUBJECT_MAX = 150;
export const BODY_MAX = 10_000;
const AGENT_NAME_MAX = 60;
const FOOTER_FIELD_MAX = 120;
const PROVIDER_TIMEOUT_MS = 15_000;

/** Why a marketing email is being sent. Add to this list, never to the transactional side. */
export const MARKETING_PURPOSES = ['follow_up', 'check_in', 'listing_match', 'review_request'] as const;
export type MarketingPurpose = (typeof MARKETING_PURPOSES)[number];

/** One of the agent's own contacts or leads. */
export type ClientEmailRecipient = { contactId: string; leadId?: never } | { leadId: string; contactId?: never };

interface CommonRequest {
  /** The agent the email is from. The caller has already established they may act as this agent. */
  agentId: string;
  recipient: ClientEmailRecipient;
}

export interface MarketingRequest extends CommonRequest {
  category: 'marketing';
  purpose: MarketingPurpose;
  answersLeadId?: never;
  calendar?: never;
}

/** A direct answer to something the client asked. Skips consent, not bounces or complaints. */
export interface ReplyRequest extends CommonRequest {
  category: 'transactional';
  purpose: 'requested_reply';
  /** The enquiry (leads.id) being answered. Checked by the database. */
  answersLeadId: string;
  calendar?: never;
}

/** The details of an appointment they have with the agent (US-727). Keyed by {@link appointmentKey}. */
export interface AppointmentRequest extends CommonRequest {
  category: 'transactional';
  purpose: 'appointment';
  answersLeadId?: never;
  /**
   * Attached as an .ics file, with the agent as its organizer. An event, never
   * a file: this is the only thing an email can have attached. `stamp` must be
   * the same on a retry, or the provider sees a different email.
   */
  calendar?: { event: CalendarEvent; stamp: Date };
}

export type ClientEmailRequest = MarketingRequest | ReplyRequest | AppointmentRequest;

/** The one key an appointment email may use: the appointment, its version and the person. */
export function appointmentKey(appointmentId: string, sequence: number, personId: string): string {
  return `appointment:${appointmentId}:${sequence}:${personId}`;
}
/** For asking about an appointment that is not saved yet. Nothing can be sent under it. */
export const NEW_APPOINTMENT_KEY = 'appointment:new';

export interface ClientEmailContent {
  subject: string;
  /** Plain text. Blank lines make paragraphs, web addresses become links, HTML is shown as typed. */
  body: string;
  /**
   * Names this one email, 8 to 200 characters, e.g. `workflow:<run id>:<step id>`
   * or `listing:<listing id>:<contact id>`. Must be the same on every retry.
   */
  idempotencyKey: string;
}

export type ClientEmailInput = ClientEmailRequest & ClientEmailContent;

/**
 * Every reason an email is not sent, in words for the agent. `retryable` means
 * the same call may work later without anyone changing anything.
 */
export const REFUSALS = {
  invalid_request: {
    message: `An email needs a subject of up to ${SUBJECT_MAX} characters and a message of up to 10,000.`,
    retryable: false,
  },
  key_reused: { message: 'This email was already prepared for somebody else.', retryable: false },
  recipient_not_found: { message: 'This client is no longer on your list.', retryable: false },
  recipient_no_email: { message: 'This client has no email address we can use.', retryable: false },
  recipient_changed: { message: 'This client was changed while the email was being prepared.', retryable: true },
  lead_locked: {
    message: "This lead is over your plan's monthly limit. Upgrade to contact them.",
    retryable: false,
  },
  agent_name_missing: { message: 'Add your name to your profile first.', retryable: false },
  agent_email_missing: { message: 'Your account has no email address for replies.', retryable: false },
  no_postal_address: {
    message: 'Add your business postal address in Settings. The law requires one in every marketing email.',
    retryable: false,
  },
  no_consent: { message: 'This client has not agreed to marketing email from you.', retryable: false },
  unsubscribed: { message: 'This client unsubscribed from your emails.', retryable: false },
  suppressed: {
    message: 'Email to this address bounced, was marked as spam, or was turned off by its owner.',
    retryable: false,
  },
  no_enquiry: {
    message: 'There is no enquiry from this client in the last 30 days to reply to.',
    retryable: false,
  },
  no_appointment: {
    message: 'This appointment is over, or was changed somewhere else, so nothing was sent.',
    retryable: false,
  },
  not_in_plan: { message: 'Your plan does not include emailing clients.', retryable: false },
  quota_used: { message: 'You have used all the client emails in your plan this month.', retryable: false },
  in_progress: { message: 'This email is being sent now.', retryable: true },
  /** 'listing_match' only: one listing goes to one address once, whichever client record it is on (US-709). */
  same_address: {
    message: 'Another client with this same email address has been sent this listing.',
    retryable: false,
  },
  not_available: { message: 'We could not check whether this email is allowed, so it was not sent.', retryable: true },
} as const;

export type RefusalReason = keyof typeof REFUSALS;

export interface Refused {
  status: 'refused';
  reason: RefusalReason;
  message: string;
  retryable: boolean;
}

export type SendClientEmailResult =
  /** Accepted by the provider. `duplicate`: by an earlier call with this key. */
  | { status: 'sent'; sendId: string; duplicate: boolean }
  /** Not sent, not charged. */
  | Refused
  /** The provider refused it. Refunded; the same key may be tried again. */
  | { status: 'failed'; sendId: string; code: string; message: string; retryable: true }
  /** It may have been sent. `retryable` is false once it can no longer be settled. */
  | { status: 'unknown'; sendId: string; message: string; retryable: boolean };

export type CheckClientEmailResult =
  | { status: 'allowed' }
  /** This idempotency key has been sent, or may have been, and will not go again. */
  | { status: 'already_sent' }
  | Refused;

// ---------------------------------------------------------------------------
// What it needs from outside
// ---------------------------------------------------------------------------

export interface AgentRow {
  full_name: string | null;
  username: string | null;
  email_display: string | null;
  brokerage_name: string | null;
  license_number: string | null;
  license_state: string | null;
}

export interface PostalAddressRow {
  street: string;
  city: string;
  region: string;
  postal_code: string;
}

export interface BeginArgs {
  _user_id: string;
  _idempotency_key: string;
  _contact_id: string | null;
  _lead_id: string | null;
  _encrypted_email: string;
  _email_hash: string;
  _agent_email_hash: string;
  _category: string;
  _purpose: string;
  _answers_lead_id: string | null;
  _subject: string;
  _dry_run: boolean;
}

/** Every method throws when it cannot answer; null means "there is none". */
export interface ClientEmailStore {
  agent(agentId: string): Promise<AgentRow | null>;
  /** The account's sign-in address. */
  agentEmail(agentId: string): Promise<string | null>;
  postalAddress(agentId: string): Promise<PostalAddressRow | null>;
  recipient(agentId: string, to: ClientEmailRecipient): Promise<{ encrypted_email: string | null } | null>;
  begin(args: BeginArgs): Promise<unknown>;
  finish(args: {
    _send_id: string;
    _attempt: number;
    _outcome: 'sent' | 'failed' | 'unknown';
    _provider_id: string | null;
    _error_code: string | null;
  }): Promise<string | null>;
}

export interface OutgoingEmail {
  from: string;
  to: string;
  replyTo: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  /** An .ics file. */
  calendar?: { content: string; method: 'PUBLISH' | 'CANCEL' };
  /** Repeated on a retry, so the provider sends once. */
  providerKey: string;
}

export type Delivery =
  | { outcome: 'accepted'; providerId: string | null }
  /** Definitely not sent. */
  | { outcome: 'rejected'; code: string }
  | { outcome: 'unknown'; code: string };

export interface ClientEmailDeps {
  store: ClientEmailStore;
  decrypt(value: string): Promise<string | null | undefined>;
  /** Keys the address hashes and unsubscribe links. */
  secret: string | undefined;
  /** The platform's own verified sending address. */
  fromEmail: string;
  siteUrl: string;
  functionsUrl: string;
  deliver(email: OutgoingEmail): Promise<Delivery>;
  /** A step name and a code. Never anything about a person. */
  report(step: string, code: string): void;
}

// ---------------------------------------------------------------------------
// Building the email
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** One plain address: no display name, no list, nothing that could end a header. */
const ADDRESS_RE = /^[^\s@<>",;:\\()[\]\p{C}]+@[^\s@<>",;:\\()[\]\p{C}]+\.[^\s@<>",;:\\()[\]\p{C}]+$/u;

export function isPlainAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && ADDRESS_RE.test(value);
}

/** One line of text: control, line-break and invisible direction characters gone. */
function oneLine(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\p{Cf}+/gu, '')
    .replace(/ +/g, ' ')
    .trim();
}

function clip(value: string, max: number): string {
  // By code point, so an emoji is never cut in half.
  return Array.from(value).slice(0, max).join('').trim();
}

/** The agent's name, safe inside a quoted From display name. */
export function senderName(agent: Pick<AgentRow, 'full_name' | 'username'>): string {
  for (const raw of [agent.full_name, agent.username]) {
    const name = clip(oneLine(raw).replace(/["\\<>@]/g, '').replace(/ +/g, ' ').trim(), AGENT_NAME_MAX);
    if (/[\p{L}\p{N}]/u.test(name)) return name;
  }
  return '';
}

/** `"<agent> via AgentBio" <address>`, or null when the platform address is unusable. */
export function fromHeader(name: string, fromEmail: string): string | null {
  const address = (/<([^<>]+)>\s*$/.exec(fromEmail)?.[1] ?? fromEmail).trim();
  return isPlainAddress(address) ? `"${name} via AgentBio" <${address}>` : null;
}

const URL_RE = /https?:\/\/[^\s<>"']+/gi;

/** Plain text to HTML: everything escaped, web addresses linked, blank lines as paragraphs. */
export function bodyHtml(body: string): string {
  const linked = (text: string) => {
    let html = '';
    let at = 0;
    for (const match of text.matchAll(URL_RE)) {
      const url = match[0].replace(/[.,;:!?)\]]+$/, '');
      html += escapeHtml(text.slice(at, match.index));
      html += `<a href="${escapeHtml(url)}" style="color:#1d4ed8;">${escapeHtml(url)}</a>`;
      at = match.index + url.length;
    }
    return html + escapeHtml(text.slice(at));
  };
  return body
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 16px;">${linked(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

export function formatPostalAddress(row: PostalAddressRow): string {
  const part = (value: string) => clip(oneLine(value), FOOTER_FIELD_MAX);
  return `${part(row.street)}, ${part(row.city)}, ${part(row.region)} ${part(row.postal_code)}`;
}

function footerLines(name: string, agent: AgentRow, address: PostalAddressRow | null): string[] {
  const field = (value: string | null) => clip(oneLine(value), FOOTER_FIELD_MAX);
  const licence = field(agent.license_number);
  const state = field(agent.license_state);
  return [
    name,
    field(agent.brokerage_name),
    licence ? `License ${licence}${state ? ` (${state})` : ''}` : '',
    address ? formatPostalAddress(address) : '',
  ].filter(Boolean);
}

/** Text and HTML bodies with the footer every client email carries. */
export function renderClientEmail(parts: {
  body: string;
  name: string;
  agent: AgentRow;
  address: PostalAddressRow | null;
  purpose: ClientEmailRequest['purpose'];
  links: UnsubscribeLinks;
}): { text: string; html: string } {
  const lines = footerLines(parts.name, parts.agent, parts.address);
  const why =
    parts.purpose === 'requested_reply'
      ? `This is a reply to your message to ${parts.name}.`
      : parts.purpose === 'appointment'
        ? `This is about your appointment with ${parts.name}.`
        : `You agreed to email from ${parts.name}.`;
  const stop = `Unsubscribe from ${parts.name}`;
  return {
    text: `${parts.body}\n\n--\n${lines.join('\n')}\n\n${why}\n${stop}: ${parts.links.pageUrl}\n`,
    html:
      `<div style="max-width:600px;margin:0 auto;font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#1f2933;">\n` +
      `${bodyHtml(parts.body)}\n` +
      `<div style="margin-top:32px;padding-top:16px;border-top:1px solid #d9e2ec;font-size:13px;color:#52606d;">` +
      `<p style="margin:0 0 12px;">${lines.map(escapeHtml).join('<br>')}</p>` +
      `<p style="margin:0;">${escapeHtml(why)} <a href="${escapeHtml(parts.links.pageUrl)}" style="color:#52606d;">${escapeHtml(stop)}</a></p>` +
      `</div>\n</div>`,
  };
}

// ---------------------------------------------------------------------------
// Checking and sending
// ---------------------------------------------------------------------------

function refuse(reason: RefusalReason): Refused {
  return { status: 'refused', reason, ...REFUSALS[reason] };
}

/** Error codes only: a database or decrypt message can quote the data. */
function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[\w-]{1,40}$/.test(code) ? code : 'error';
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * The types already forbid these. Checked again because the input can come
 * from a stored workflow step or a request body, where types prove nothing.
 */
function validRequest(input: ClientEmailRequest): boolean {
  const { agentId, recipient, category, purpose, answersLeadId, calendar } = input as unknown as Record<string, unknown> & {
    recipient: Record<string, unknown> | null;
  };
  if (!isUuid(agentId) || !recipient || typeof recipient !== 'object') return false;
  const ids = [recipient.contactId, recipient.leadId].filter((id) => id !== undefined);
  if (ids.length !== 1 || !isUuid(ids[0])) return false;
  if (category === 'transactional' && purpose === 'appointment') return answersLeadId === undefined;
  if (calendar !== undefined) return false;
  if (category === 'marketing') {
    return (MARKETING_PURPOSES as readonly unknown[]).includes(purpose) && answersLeadId === undefined;
  }
  return category === 'transactional' && purpose === 'requested_reply' && isUuid(answersLeadId);
}

interface Prepared {
  args: BeginArgs;
  to: string;
  from: string;
  replyTo: string;
  name: string;
  agent: AgentRow;
  address: PostalAddressRow | null;
  secret: string;
}

async function prepare(
  deps: ClientEmailDeps,
  input: ClientEmailRequest,
  content: { subject: string; idempotencyKey: string },
  dryRun: boolean
): Promise<Prepared | Refused> {
  if (!deps.secret) {
    deps.report('secret', 'not_set');
    return refuse('not_available');
  }
  const { store } = deps;
  const [agent, accountEmail, address, recipient] = await Promise.all([
    store.agent(input.agentId),
    store.agentEmail(input.agentId),
    store.postalAddress(input.agentId),
    store.recipient(input.agentId, input.recipient),
  ]);
  if (!recipient) return refuse('recipient_not_found');
  if (!recipient.encrypted_email) return refuse('recipient_no_email');

  const name = agent ? senderName(agent) : '';
  if (!agent || !name) return refuse('agent_name_missing');
  const replyTo = [agent.email_display?.trim(), accountEmail?.trim()].find(isPlainAddress);
  if (!replyTo || !isPlainAddress(accountEmail?.trim())) return refuse('agent_email_missing');
  const from = fromHeader(name, deps.fromEmail);
  if (!from) {
    deps.report('from_address', 'invalid');
    return refuse('not_available');
  }

  const to = ((await deps.decrypt(recipient.encrypted_email)) ?? '').trim();
  if (isEncrypted(to)) return refuse('not_available');
  if (!isPlainAddress(to)) return refuse('recipient_no_email');

  const [emailHash, agentEmailHash] = await Promise.all([
    emailLookupHash(to, deps.secret),
    emailLookupHash(accountEmail as string, deps.secret),
  ]);
  return {
    to,
    from,
    replyTo,
    name,
    agent,
    address,
    secret: deps.secret,
    args: {
      _user_id: input.agentId,
      _idempotency_key: content.idempotencyKey,
      _contact_id: input.recipient.contactId ?? null,
      _lead_id: input.recipient.leadId ?? null,
      _encrypted_email: recipient.encrypted_email,
      _email_hash: emailHash,
      _agent_email_hash: agentEmailHash,
      _category: input.category,
      _purpose: input.purpose,
      _answers_lead_id: input.answersLeadId ?? null,
      _subject: content.subject,
      _dry_run: dryRun,
    },
  };
}

type Begun =
  | { state: 'claimed'; sendId: string; attempt: number }
  | { state: 'sent' | 'unknown'; sendId: string }
  | { state: 'allowed' }
  | Refused;

/** The database's answer. Anything unexpected is a refusal, never permission. */
function readBegin(raw: unknown): Begun {
  const answer = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const { state, reason, send_id: sendId, attempt } = answer;
  if (state === 'refused' && typeof reason === 'string' && Object.prototype.hasOwnProperty.call(REFUSALS, reason)) {
    return refuse(reason as RefusalReason);
  }
  if (state === 'in_progress') return refuse('in_progress');
  if (state === 'allowed') return { state };
  if (isUuid(sendId)) {
    if (state === 'sent' || state === 'unknown') return { state, sendId };
    if (state === 'claimed' && typeof attempt === 'number') return { state, sendId, attempt };
  }
  return refuse('not_available');
}

const UNKNOWN_MESSAGE = 'The email service did not confirm this email. It may have been sent.';

/**
 * Whether an email would be sent, without sending, charging or recording
 * anything. The answer can change before the send, which checks again.
 *
 * Pass the idempotency key the send will use to learn that it already went.
 */
export async function checkClientEmail(
  deps: ClientEmailDeps,
  input: ClientEmailRequest,
  idempotencyKey?: string
): Promise<CheckClientEmailResult> {
  if (!validRequest(input)) return refuse('invalid_request');
  try {
    const content = { subject: 'check', idempotencyKey: idempotencyKey ?? `check:${crypto.randomUUID()}` };
    const prepared = await prepare(deps, input, content, true);
    if ('status' in prepared) return prepared;
    const begun = readBegin(await deps.store.begin(prepared.args));
    if ('status' in begun) return begun;
    if (begun.state === 'allowed') return { status: 'allowed' };
    if (begun.state === 'sent' || begun.state === 'unknown') return { status: 'already_sent' };
    return refuse('not_available');
  } catch (error) {
    deps.report('check', codeOf(error));
    return refuse('not_available');
  }
}

/** Send one email to one client in the agent's name. Never throws. */
export async function sendClientEmail(
  deps: ClientEmailDeps,
  input: ClientEmailInput
): Promise<SendClientEmailResult> {
  const subject = typeof input.subject === 'string' ? oneLine(input.subject) : '';
  const body = typeof input.body === 'string' ? input.body.replace(/\r\n?/g, '\n').trim() : '';
  const key = input.idempotencyKey;
  if (
    !validRequest(input) ||
    !subject ||
    Array.from(subject).length > SUBJECT_MAX ||
    !body ||
    body.length > BODY_MAX ||
    typeof key !== 'string' ||
    key.length < 8 ||
    key.length > 200
  ) {
    return refuse('invalid_request');
  }

  let prepared: Prepared | Refused;
  let begun: Begun;
  try {
    prepared = await prepare(deps, input, { subject, idempotencyKey: key }, false);
    if ('status' in prepared) return prepared;
    begun = readBegin(await deps.store.begin(prepared.args));
  } catch (error) {
    // If begin_ ran and only its answer was lost, a retry with the same key
    // picks the send up without charging again.
    deps.report('begin', codeOf(error));
    return refuse('not_available');
  }
  if ('status' in begun) return begun;
  if (begun.state === 'sent') return { status: 'sent', sendId: begun.sendId, duplicate: true };
  if (begun.state === 'unknown') {
    return { status: 'unknown', sendId: begun.sendId, message: UNKNOWN_MESSAGE, retryable: false };
  }
  if (begun.state !== 'claimed') return refuse('not_available');
  const { sendId, attempt } = begun;

  const finish = async (outcome: 'sent' | 'failed' | 'unknown', providerId: string | null, code: string | null) => {
    try {
      return await deps.store.finish({
        _send_id: sendId,
        _attempt: attempt,
        _outcome: outcome,
        _provider_id: providerId,
        _error_code: code,
      });
    } catch (error) {
      deps.report('finish', codeOf(error));
      return null;
    }
  };

  // The address was read just before the database checked it; if it was removed
  // or added in between, the footer would be missing it.
  if (input.category === 'marketing' && !prepared.address) {
    await finish('failed', null, 'no_postal_address');
    return refuse('no_postal_address');
  }

  let delivery: Delivery;
  try {
    const links = await unsubscribeLinks('client', sendId, prepared.secret, {
      siteUrl: deps.siteUrl,
      functionsUrl: deps.functionsUrl,
    });
    const email: OutgoingEmail = {
      from: prepared.from,
      to: prepared.to,
      replyTo: prepared.replyTo,
      subject,
      ...renderClientEmail({
        body,
        name: prepared.name,
        agent: prepared.agent,
        address: prepared.address,
        purpose: input.purpose,
        links,
      }),
      headers: unsubscribeHeaders(links),
      ...(input.purpose === 'appointment' &&
        input.calendar && {
          calendar: {
            content: buildIcs(
              { ...input.calendar.event, organizer: { name: prepared.name, email: prepared.replyTo } },
              input.calendar.stamp
            ),
            method: input.calendar.event.cancelled ? ('CANCEL' as const) : ('PUBLISH' as const),
          },
        }),
      providerKey: `client-email/${sendId}/${attempt}`,
    };
    delivery = await deps.deliver(email);
  } catch {
    delivery = { outcome: 'unknown', code: 'exception' };
  }

  if (delivery.outcome === 'accepted') {
    await finish('sent', delivery.providerId, null);
    return { status: 'sent', sendId, duplicate: false };
  }
  deps.report('deliver', delivery.code);
  const recorded = await finish(delivery.outcome === 'rejected' ? 'failed' : 'unknown', null, delivery.code);
  // An earlier try of this attempt may have got through, in which case the
  // database keeps it as unknown whatever this one said.
  if (delivery.outcome === 'rejected' && recorded === 'failed') {
    return {
      status: 'failed',
      sendId,
      code: delivery.code,
      message: 'The email service did not accept this email, so it was not sent.',
      retryable: true,
    };
  }
  return { status: 'unknown', sendId, message: UNKNOWN_MESSAGE, retryable: true };
}

// ---------------------------------------------------------------------------
// The real thing
// ---------------------------------------------------------------------------

function base64(text: string): string {
  let bytes = '';
  for (const byte of new TextEncoder().encode(text)) bytes += String.fromCharCode(byte);
  return btoa(bytes);
}

/**
 * One email through Resend. sendEmail() is not used because it logs the
 * provider's reply and a masked address, and reports a timeout as a failure.
 */
export async function deliverThroughResend(
  email: OutgoingEmail,
  apiKey: string | undefined,
  timeoutMs = PROVIDER_TIMEOUT_MS
): Promise<Delivery> {
  if (!apiKey) return { outcome: 'rejected', code: 'no_api_key' };
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'Idempotency-Key': email.providerKey,
      },
      body: JSON.stringify({
        from: email.from,
        to: email.to,
        reply_to: email.replyTo,
        subject: email.subject,
        text: email.text,
        html: email.html,
        headers: email.headers,
        ...(email.calendar && {
          attachments: [
            {
              filename: 'appointment.ics',
              content: base64(email.calendar.content),
              content_type: `text/calendar; charset=utf-8; method=${email.calendar.method}`,
            },
          ],
        }),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) {
      const body = (await response.json().catch(() => null)) as { id?: unknown } | null;
      return { outcome: 'accepted', providerId: typeof body?.id === 'string' ? body.id : null };
    }
    await response.body?.cancel().catch(() => undefined);
    const code = `http_${response.status}`;
    // 409: this provider key is in use or was used, so the first try may stand.
    return response.status >= 400 && response.status < 500 && response.status !== 409 && response.status !== 408
      ? { outcome: 'rejected', code }
      : { outcome: 'unknown', code };
  } catch (error) {
    return { outcome: 'unknown', code: (error as Error)?.name === 'TimeoutError' ? 'timeout' : 'network' };
  }
}

/** {@link ClientEmailStore} over a service-role client. */
export function supabaseClientEmailStore(supabase: SupabaseClient): ClientEmailStore {
  return {
    async agent(agentId) {
      const { data, error } = await supabase
        .from('profiles')
        .select('full_name, username, email_display, brokerage_name, license_number, license_state')
        .eq('id', agentId)
        .maybeSingle();
      if (error) throw error;
      return data as AgentRow | null;
    },
    async agentEmail(agentId) {
      const { data, error } = await supabase.auth.admin.getUserById(agentId);
      if (error) throw error;
      return data.user?.email ?? null;
    },
    async postalAddress(agentId) {
      const { data, error } = await supabase
        .from('client_email_settings')
        .select('street, city, region, postal_code')
        .eq('user_id', agentId)
        .maybeSingle();
      if (error) throw error;
      return data as PostalAddressRow | null;
    },
    async recipient(agentId, to) {
      const query = to.contactId
        ? supabase.from('contacts').select('encrypted_email').eq('id', to.contactId)
        : supabase.from('leads').select('encrypted_email').eq('id', to.leadId as string);
      const { data, error } = await query.eq('user_id', agentId).maybeSingle();
      if (error) throw error;
      return data as { encrypted_email: string | null } | null;
    },
    async begin(args) {
      const { data, error } = await supabase.rpc('begin_client_email_send', args);
      if (error) throw error;
      return data;
    },
    async finish(args) {
      const { data, error } = await supabase.rpc('finish_client_email_send', args);
      if (error) throw error;
      return (data as string | null) ?? null;
    },
  };
}

/** What sendClientEmail and checkClientEmail take, from a service-role client and the environment. */
export function clientEmailDeps(supabase: SupabaseClient, functionName: string): ClientEmailDeps {
  return {
    store: supabaseClientEmailStore(supabase),
    decrypt: decryptSecret,
    secret: unsubscribeSecret(),
    fromEmail: Deno.env.get('FROM_EMAIL') ?? 'noreply@agentbio.net',
    siteUrl: getSiteUrl(),
    functionsUrl: getFunctionsUrl(),
    deliver: (email) => deliverThroughResend(email, Deno.env.get('RESEND_API_KEY')),
    report: (step, code) => {
      console.error(`[client-email] ${step} failed (${code})`);
      void reportError(new Error(`client email: ${step} failed (${code})`), { functionName });
    },
  };
}
