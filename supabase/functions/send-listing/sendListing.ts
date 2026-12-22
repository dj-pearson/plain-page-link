/**
 * Email one of the agent's listings to the buyers it matches (US-709).
 *
 *   preview  who would get it, who would not and why, and the words to start from
 *   send     sends to the clients the agent ticked
 *
 * The browser's list of people is a request, never permission. Every call reads
 * the listing, the agent's page and listing_buyer_matches() again, and only a
 * client the database calls a match (is_match) is emailed. Consent,
 * suppression, locks, quota and "never twice" are sendClientEmail's.
 *
 * A send works to a time budget and answers for everybody it was asked about:
 * those it did not reach come back as 'not_started'. Asking again is always
 * safe, because the key is the listing and the client.
 */
import {
  BODY_MAX,
  checkClientEmail,
  sendClientEmail,
  SUBJECT_MAX,
  type ClientEmailDeps,
  type Delivery,
  type MarketingRequest,
  type OutgoingEmail,
  type RefusalReason,
} from '../_shared/client-email.ts';

/** Enough for anyone's open buyers, and a bound on one request. */
export const RECIPIENTS_MAX = 1000;
const CHECKS_AT_ONCE = 8;
const SENDS_AT_ONCE = 3;
/** Nothing new is started after this; what is under way may take 15 seconds more. */
export const BUDGET_MS = 20_000;

/** Open buy-side stages at which the client has a home. The test holds these to DEAL_STAGES. */
export const UNDER_CONTRACT_STAGES: readonly string[] = ['under_contract', 'clear_to_close'];

export interface ListingRow {
  id: string;
  address: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
  price: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  square_feet: number | null;
  status: string | null;
  is_sample: boolean;
}

export interface PageRow {
  username: string | null;
  full_name: string | null;
  is_published: boolean | null;
  show_listings: boolean | null;
}

/** A row of listing_buyer_matches(). */
export interface MatchRow {
  contact_id: string;
  client_name: string;
  stage: string;
  is_match: boolean;
  reason: string;
}

/** Every method answers for one signed-in agent, and throws when it cannot answer. */
export interface SendListingStore {
  /** The agent's own listing. */
  listing(listingId: string): Promise<ListingRow | null>;
  page(): Promise<PageRow | null>;
  /** Asked with the agent's own token: the function answers for auth.uid(). */
  matches(listingId: string): Promise<MatchRow[]>;
  /** encrypted_email of the agent's own contacts, by id. */
  addresses(contactIds: string[]): Promise<Map<string, string | null>>;
  /** Client emails left this month, or null for no limit. */
  emailsLeft(): Promise<number | null>;
}

export interface SendListingDeps {
  agentId: string;
  store: SendListingStore;
  email: ClientEmailDeps;
  siteUrl: string;
  now(): number;
}

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

export type SendListingRequest =
  | { action: 'preview'; listingId: string }
  | { action: 'send'; listingId: string; contactIds: string[]; subject: string; message: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseSendListingRequest(
  raw: unknown
): { ok: true; request: SendListingRequest } | { ok: false; message: string } {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const { action, listing_id: listingId, contact_ids: contactIds, subject, message } = body;
  if (typeof listingId !== 'string' || !UUID_RE.test(listingId)) {
    return { ok: false, message: 'Say which listing to send' };
  }
  if (action === 'preview') return { ok: true, request: { action, listingId } };
  if (action !== 'send') return { ok: false, message: 'Unknown action' };
  if (
    !Array.isArray(contactIds) ||
    contactIds.length === 0 ||
    contactIds.length > RECIPIENTS_MAX ||
    !contactIds.every((id): id is string => typeof id === 'string' && UUID_RE.test(id))
  ) {
    return { ok: false, message: `Choose between 1 and ${RECIPIENTS_MAX} clients` };
  }
  if (typeof subject !== 'string' || !subject.trim() || Array.from(subject.trim()).length > SUBJECT_MAX) {
    return { ok: false, message: `Write a subject of up to ${SUBJECT_MAX} characters` };
  }
  if (typeof message !== 'string' || !message.trim() || message.trim().length > BODY_MAX) {
    return { ok: false, message: 'Write a message of up to 10,000 characters' };
  }
  return {
    ok: true,
    request: { action, listingId, contactIds: [...new Set(contactIds)], subject, message },
  };
}

// ---------------------------------------------------------------------------
// Whether this listing can be sent at all
// ---------------------------------------------------------------------------

export const BLOCKS = {
  sample: 'This is a sample listing, so it cannot be sent.',
  not_active: 'Only an active listing can be sent. Change its status to Active first.',
  page_unpublished:
    'Your page is not published, so the link in the email would not open. Publish your page first.',
  listings_hidden:
    'Your page is set not to show listings, so the link in the email would not open. Turn listings on in Settings first.',
} as const;
export type BlockReason = keyof typeof BLOCKS;

/** The rules of the public listing page (selectListingForPage), narrowed to active listings. */
function blockOf(listing: ListingRow, page: PageRow | null): BlockReason | null {
  if (listing.is_sample) return 'sample';
  if (listing.status !== 'active') return 'not_active';
  if (!page?.is_published || !page.username) return 'page_unpublished';
  if (page.show_listings === false) return 'listings_hidden';
  return null;
}

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

const tidy = (value: string | null) => (value ?? '').replace(/\s+/g, ' ').trim();

/**
 * listings.price is whatever the agent typed. A plain number is written as
 * dollars. Anything else ("$1.2M", "Call for price") is repeated as typed, and
 * so is a number under 1,000, which may be shorthand.
 */
export function priceText(price: string | null): string {
  const typed = tidy(price);
  const plain = /^\$? ?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?$/.exec(typed);
  if (!plain) return typed;
  const amount = Number(plain[1].replace(/,/g, '') + (plain[2] ?? ''));
  if (amount < 1000) return typed;
  return amount.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  });
}

/** "12 Oak St, Austin, TX 78701", without repeating a city typed into the address. */
export function addressText(listing: ListingRow): string {
  const street = tidy(listing.address);
  const city = tidy(listing.city);
  if (street && city && street.toLowerCase().includes(`, ${city.toLowerCase()}`)) return street;
  const zip = tidy(listing.zip_code);
  // Some agents type "Austin, TX" as the city.
  const place = /,\s*[a-z]{2}$/i.test(city)
    ? `${city} ${zip}`.trim()
    : [city, `${tidy(listing.state)} ${zip}`.trim()].filter(Boolean).join(', ');
  return [street, place].filter(Boolean).join(', ');
}

/**
 * What the agent starts from. Facts of the listing only: nothing about the
 * buyer, the area or who a home suits, and nothing the listing does not say.
 */
export function listingEmail(listing: ListingRow, page: PageRow, siteUrl: string): { subject: string; message: string } {
  const address = addressText(listing);
  const count = (n: number | null, one: string, many: string) =>
    n && n > 0 ? `${n.toLocaleString('en-US')} ${n === 1 ? one : many}` : '';
  const facts = [
    count(listing.bedrooms, 'bedroom', 'bedrooms'),
    count(listing.bathrooms, 'bathroom', 'bathrooms'),
    count(listing.square_feet, 'sq ft', 'sq ft'),
  ].filter(Boolean);
  const price = priceText(listing.price);
  const url = `${siteUrl}/${encodeURIComponent(page.username ?? '')}/listing/${encodeURIComponent(listing.id)}`;
  return {
    subject: Array.from(`A listing you may want to see: ${address}`).slice(0, SUBJECT_MAX).join('').trim(),
    message: [
      'Hello,',
      'I have a listing you may want to see.',
      [address, price && `Price: ${price}`, facts.join(', ')].filter(Boolean).join('\n'),
      `Photos and details: ${url}`,
      'Reply to this email if you have a question or would like to see it in person.',
      tidy(page.full_name),
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
}

// ---------------------------------------------------------------------------
// Shared by preview and send
// ---------------------------------------------------------------------------

const requestFor = (agentId: string, contactId: string): MarketingRequest => ({
  agentId,
  recipient: { contactId },
  category: 'marketing',
  purpose: 'listing_match',
});
const keyFor = (listingId: string, contactId: string) => `listing:${listingId}:${contactId}`;

/** Asks once. A failure is not kept, so the next caller asks again. */
function once<T>(ask: () => Promise<T>): () => Promise<T> {
  let asked: Promise<T> | null = null;
  return () => {
    asked ??= ask().catch((error) => {
      asked = null;
      throw error;
    });
    return asked;
  };
}

/**
 * The same dependencies for many clients in one request: the agent's details
 * are read once and the clients' addresses in one go. begin_client_email_send
 * still checks each client's current address and the postal address itself.
 */
function forMany(deps: SendListingDeps, addresses: Map<string, string | null>): ClientEmailDeps {
  const { store } = deps.email;
  const agent = once(() => store.agent(deps.agentId));
  const agentEmail = once(() => store.agentEmail(deps.agentId));
  const postalAddress = once(() => store.postalAddress(deps.agentId));
  return {
    ...deps.email,
    store: {
      begin: (args) => store.begin(args),
      finish: (args) => store.finish(args),
      agent,
      agentEmail,
      postalAddress,
      recipient: (_agentId, to) => {
        const id = to.contactId ?? '';
        return Promise.resolve(addresses.has(id) ? { encrypted_email: addresses.get(id) ?? null } : null);
      },
    },
  };
}

/** Runs `work` over the items, a few at a time, starting none once `mayStart` says no. */
async function inTurn<T>(items: T[], width: number, mayStart: () => boolean, work: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length && mayStart()) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

export interface PreviewBuyer {
  contact_id: string;
  name: string;
  stage: string;
  under_contract: boolean;
  /** Why the listing suits them, in one line. */
  fit: string;
  outcome: 'ready' | 'already_sent' | 'refused';
  /** With 'refused'. */
  reason: RefusalReason | null;
  message: string | null;
}

export interface SendListingPreview {
  /** Set when the listing cannot be sent to anybody; the lists are then empty. */
  blocked: { reason: BlockReason; message: string } | null;
  subject: string;
  message: string;
  buyers: PreviewBuyer[];
  /** Something they asked for could not be compared. Never sendable. */
  to_check: { contact_id: string; name: string; fit: string }[];
  /** Null for no limit. */
  emails_left: number | null;
}

export async function previewListing(deps: SendListingDeps, listingId: string): Promise<SendListingPreview | null> {
  const startedAt = deps.now();
  const [listing, page] = await Promise.all([deps.store.listing(listingId), deps.store.page()]);
  if (!listing) return null;
  const block = blockOf(listing, page);
  if (block || !page) {
    const reason = block ?? 'page_unpublished';
    return {
      blocked: { reason, message: BLOCKS[reason] },
      subject: '',
      message: '',
      buyers: [],
      to_check: [],
      emails_left: null,
    };
  }

  const matches = await deps.store.matches(listing.id);
  const fits = matches.filter((m) => m.is_match === true);
  const [addresses, emailsLeft] = await Promise.all([
    deps.store.addresses(fits.map((m) => m.contact_id)),
    deps.store.emailsLeft(),
  ]);

  const email = forMany(deps, addresses);
  // The hash each client was checked under, to see two clients with one address
  // before either has been sent anything. It stays in this function.
  const hashes = new Map<string, string>();
  const { begin } = email.store;
  email.store.begin = (args) => {
    if (args._contact_id) hashes.set(args._contact_id, args._email_hash);
    return begin(args);
  };

  const checked = new Map<string, Pick<PreviewBuyer, 'outcome' | 'reason' | 'message'>>();
  await inTurn(fits, CHECKS_AT_ONCE, () => deps.now() - startedAt < BUDGET_MS, async (m) => {
    const answer = await checkClientEmail(email, requestFor(deps.agentId, m.contact_id), keyFor(listing.id, m.contact_id));
    checked.set(
      m.contact_id,
      answer.status === 'refused'
        ? { outcome: 'refused', reason: answer.reason, message: answer.message }
        : { outcome: answer.status === 'allowed' ? 'ready' : 'already_sent', reason: null, message: null }
    );
  });

  const buyers = fits.map((m): PreviewBuyer => ({
    contact_id: m.contact_id,
    name: m.client_name,
    stage: m.stage,
    under_contract: UNDER_CONTRACT_STAGES.includes(m.stage),
    fit: m.reason,
    ...(checked.get(m.contact_id) ?? {
      outcome: 'refused' as const,
      reason: 'not_available' as const,
      message: 'We ran out of time checking this client. Send to the others, then open this again.',
    }),
  }));

  // One address gets one email. It goes to the client still looking, if any.
  const firstWith = new Map<string, PreviewBuyer>();
  const ready = buyers.filter((b) => b.outcome === 'ready');
  for (const buyer of [...ready.filter((b) => !b.under_contract), ...ready.filter((b) => b.under_contract)]) {
    const hash = hashes.get(buyer.contact_id) ?? buyer.contact_id;
    const first = firstWith.get(hash);
    if (!first) {
      firstWith.set(hash, buyer);
    } else {
      buyer.outcome = 'refused';
      buyer.reason = 'same_address';
      buyer.message = `Has the same email address as ${first.name}, who is listed too.`;
    }
  }

  return {
    blocked: null,
    ...listingEmail(listing, page, deps.siteUrl),
    buyers,
    to_check: matches
      .filter((m) => m.is_match !== true)
      .map((m) => ({ contact_id: m.contact_id, name: m.client_name, fit: m.reason })),
    emails_left: emailsLeft,
  };
}

// ---------------------------------------------------------------------------
// Send
// ---------------------------------------------------------------------------

export interface SendResult {
  contact_id: string;
  outcome:
    | 'sent'
    /** By an earlier try or another tab. */
    | 'already_sent'
    | 'refused'
    /** The provider said no. Not sent, not charged. */
    | 'failed'
    /** It may have been sent. */
    | 'unknown'
    /** Time ran out first. */
    | 'not_started';
  reason: RefusalReason | 'not_a_match' | null;
  message: string | null;
  /** The same request may do better later. */
  retryable: boolean;
}

export type SendOutcome =
  | { ok: true; results: SendResult[] }
  | { ok: false; code: 'not_found' }
  | { ok: false; code: 'blocked'; reason: BlockReason; message: string };

export async function sendListing(
  deps: SendListingDeps,
  request: Extract<SendListingRequest, { action: 'send' }>
): Promise<SendOutcome> {
  const startedAt = deps.now();
  const [listing, page] = await Promise.all([deps.store.listing(request.listingId), deps.store.page()]);
  if (!listing) return { ok: false, code: 'not_found' };
  const block = blockOf(listing, page);
  if (block) return { ok: false, code: 'blocked', reason: block, message: BLOCKS[block] };

  const matching = new Set(
    (await deps.store.matches(listing.id)).filter((m) => m.is_match === true).map((m) => m.contact_id)
  );
  const results = new Map<string, SendResult>();
  const record = (contactId: string, result: Pick<SendResult, 'outcome'> & Partial<SendResult>) =>
    results.set(contactId, { contact_id: contactId, reason: null, message: null, retryable: false, ...result });

  const toSend = request.contactIds.filter((id) => matching.has(id));
  const email = forMany(deps, toSend.length ? await deps.store.addresses(toSend) : new Map());

  await inTurn(toSend, SENDS_AT_ONCE, () => deps.now() - startedAt < BUDGET_MS, async (contactId) => {
    const sent = await sendClientEmail(email, {
      ...requestFor(deps.agentId, contactId),
      subject: request.subject,
      body: request.message,
      idempotencyKey: keyFor(listing.id, contactId),
    });
    if (sent.status === 'sent') record(contactId, { outcome: sent.duplicate ? 'already_sent' : 'sent' });
    else {
      record(contactId, {
        outcome: sent.status,
        reason: sent.status === 'refused' ? sent.reason : null,
        message: sent.message,
        retryable: sent.retryable,
      });
    }
  });

  for (const id of request.contactIds) {
    if (results.has(id)) continue;
    if (matching.has(id)) record(id, { outcome: 'not_started', retryable: true });
    else {
      record(id, {
        outcome: 'refused',
        reason: 'not_a_match',
        message: 'This listing no longer matches what this client is looking for.',
      });
    }
  }
  return { ok: true, results: request.contactIds.map((id) => results.get(id) as SendResult) };
}

// ---------------------------------------------------------------------------
// The provider's own limit
// ---------------------------------------------------------------------------

/**
 * Spaces deliveries out. The provider takes a couple of requests a second for
 * the whole platform and answers 429 past that, so a long list sent flat out
 * would mostly fail. One 429 is waited out and repeated with the same key.
 * Make one per process, so two agents or two tabs share it.
 */
export function createPacer(options: {
  intervalMs: number;
  backoffMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}) {
  let nextSlot = 0;
  const turn = () => {
    const now = options.now();
    const at = Math.max(now, nextSlot);
    nextSlot = at + options.intervalMs;
    return at > now ? options.sleep(at - now) : Promise.resolve();
  };
  return (deliver: (email: OutgoingEmail) => Promise<Delivery>) =>
    async (email: OutgoingEmail): Promise<Delivery> => {
      await turn();
      const first = await deliver(email);
      if (first.outcome !== 'rejected' || first.code !== 'http_429') return first;
      nextSlot = Math.max(nextSlot, options.now() + options.backoffMs);
      await turn();
      return deliver(email);
    };
}
