/**
 * US-709: emailing a listing to the buyers it matches. "Never twice" itself is
 * SQL and is held by scripts/verify-schema.mjs. These hold who is asked for,
 * that the browser is not believed, and that everybody gets an answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BeginArgs, ClientEmailDeps, Delivery, OutgoingEmail } from '../_shared/client-email.ts';
import { DEAL_STAGES } from '../../../src/lib/deals.ts';
import {
  addressText,
  BUDGET_MS,
  createPacer,
  listingEmail,
  parseSendListingRequest,
  previewListing,
  priceText,
  sendListing,
  UNDER_CONTRACT_STAGES,
  type ListingRow,
  type MatchRow,
  type SendListingDeps,
} from './sendListing.ts';

const AGENT = '11111111-1111-4111-8111-111111111111';
const LISTING = '99999999-9999-4999-8999-999999999999';
const client = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;

const listing: ListingRow = {
  id: LISTING,
  address: '12 Oak St',
  city: 'Austin',
  state: 'TX',
  zip_code: '78701',
  price: '450000',
  bedrooms: 3,
  bathrooms: 2.5,
  square_feet: 1800,
  status: 'active',
  is_sample: false,
};
const page = { username: 'alex', full_name: 'Alex Agent', is_published: true, show_listings: true };
const match = (n: number, over: Partial<MatchRow> = {}): MatchRow => ({
  contact_id: client(n),
  client_name: `Client ${n}`,
  stage: 'touring',
  is_match: true,
  reason: '3 beds',
  ...over,
});

let clock = 0;
beforeEach(() => {
  clock = 0;
});

function setup(
  over: {
    listing?: Partial<ListingRow> | null;
    page?: Partial<typeof page>;
    matches?: MatchRow[];
    /** By client number; the default is one address each. */
    address?: (contactId: string) => string | null;
    begin?: (args: BeginArgs) => unknown;
    delivery?: () => Delivery;
    store?: Partial<SendListingDeps['store']>;
  } = {}
) {
  const matches = over.matches ?? [match(1), match(2)];
  const addressOf = over.address ?? ((id: string) => `enc:${id}@example.com`);
  const agent = vi.fn(async () => ({
    full_name: 'Alex Agent',
    username: 'alex',
    email_display: null,
    brokerage_name: null,
    license_number: null,
    license_state: null,
  }));
  const begin = vi.fn(async (args: BeginArgs) =>
    over.begin
      ? over.begin(args)
      : args._dry_run
        ? { state: 'allowed' }
        : { state: 'claimed', send_id: args._contact_id, attempt: 1 }
  );
  const deliver = vi.fn(async (_email: OutgoingEmail) => over.delivery?.() ?? { outcome: 'accepted' as const, providerId: 'p' });
  const addresses = vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, addressOf(id)])));
  const recipient = vi.fn(async () => {
    throw new Error('one read per client');
  });
  const email: ClientEmailDeps = {
    store: {
      agent,
      agentEmail: async () => 'alex@example.com',
      postalAddress: async () => ({ street: '1 Main St', city: 'Austin', region: 'TX', postal_code: '78701' }),
      recipient,
      begin,
      finish: async (args) => args._outcome,
    },
    decrypt: async (value) => value?.replace('enc:', ''),
    secret: 'secret',
    fromEmail: 'noreply@agentbio.net',
    siteUrl: 'https://site.test',
    functionsUrl: 'https://functions.test',
    deliver,
    report: vi.fn(),
  };
  const deps: SendListingDeps = {
    agentId: AGENT,
    email,
    siteUrl: 'https://site.test',
    now: () => clock,
    store: {
      listing: async () => (over.listing === null ? null : { ...listing, ...over.listing }),
      page: async () => ({ ...page, ...over.page }),
      matches: async () => matches,
      addresses,
      emailsLeft: async () => 40,
      ...over.store,
    },
  };
  return { deps, begin, deliver, agent, addresses, recipient };
}

const request = (ids: string[]) => ({
  action: 'send' as const,
  listingId: LISTING,
  contactIds: ids,
  subject: 'Subject',
  message: 'Message',
});
const outcomes = async (deps: SendListingDeps, ids: string[]) => {
  const answer = await sendListing(deps, request(ids));
  if (!answer.ok) throw new Error(answer.code);
  return answer.results.map((r) => r.reason ?? r.outcome);
};

describe('the request', () => {
  it('needs a listing, people, a subject and a message', () => {
    const good = { action: 'send', listing_id: LISTING, contact_ids: [client(1), client(1)], subject: 'S', message: 'M' };
    expect(parseSendListingRequest(good)).toEqual({ ok: true, request: { ...request([client(1)]), subject: 'S', message: 'M' } });
    for (const bad of [
      null,
      { ...good, listing_id: 'x' },
      { ...good, action: 'send_all' },
      { ...good, contact_ids: [] },
      { ...good, contact_ids: ['x'] },
      { ...good, contact_ids: client(1) },
      { ...good, contact_ids: Array.from({ length: 1001 }, (_, i) => client(i)) },
      { ...good, subject: ' ' },
      { ...good, subject: 'x'.repeat(151) },
      { ...good, message: '' },
    ]) {
      expect(parseSendListingRequest(bad).ok).toBe(false);
    }
  });
});

describe('which listings can be sent', () => {
  it.each([
    [{ listing: { status: 'pending' } }, 'not_active'],
    // Unset counts as active in the matcher, but its public page does not open.
    [{ listing: { status: null } }, 'not_active'],
    [{ listing: { is_sample: true } }, 'sample'],
    [{ page: { is_published: false } }, 'page_unpublished'],
    [{ page: { show_listings: false } }, 'listings_hidden'],
  ])('%o is refused as %s, by the preview and the send', async (over, reason) => {
    const { deps, begin } = setup(over);
    expect(await previewListing(deps, LISTING)).toMatchObject({ blocked: { reason }, buyers: [] });
    expect(await sendListing(deps, request([client(1)]))).toMatchObject({ ok: false, code: 'blocked', reason });
    expect(begin).not.toHaveBeenCalled();
  });

  it("another agent's listing is not found", async () => {
    const { deps } = setup({ listing: null });
    expect(await previewListing(deps, LISTING)).toBeNull();
    expect(await sendListing(deps, request([client(1)]))).toEqual({ ok: false, code: 'not_found' });
  });
});

it('under contract means that stage and the ones after it', () => {
  const stages = DEAL_STAGES.buy.map((s) => s.value as string);
  expect(UNDER_CONTRACT_STAGES).toEqual(stages.slice(stages.indexOf('under_contract')));
});

describe('the preview', () => {
  it('says who gets it, who does not and why, and keeps the ones to check apart', async () => {
    const { deps, deliver, begin } = setup({
      matches: [
        match(1),
        match(2),
        match(3),
        match(4, { stage: 'under_contract' }),
        match(5, { is_match: false, reason: 'Price could not be compared' }),
      ],
      begin: (args) => {
        if (args._contact_id === client(2)) return { state: 'refused', reason: 'no_consent' };
        if (args._contact_id === client(3)) return { state: 'sent', send_id: client(3) };
        return { state: 'allowed' };
      },
    });
    const preview = await previewListing(deps, LISTING);
    expect(preview?.buyers.map((b) => [b.name, b.outcome, b.reason, b.under_contract])).toEqual([
      ['Client 1', 'ready', null, false],
      ['Client 2', 'refused', 'no_consent', false],
      ['Client 3', 'already_sent', null, false],
      ['Client 4', 'ready', null, true],
    ]);
    expect(preview?.to_check).toEqual([{ contact_id: client(5), name: 'Client 5', fit: 'Price could not be compared' }]);
    expect(preview?.emails_left).toBe(40);
    expect(begin.mock.calls.every(([args]) => args._dry_run)).toBe(true);
    // Clients are asked about side by side, so the calls come in any order.
    expect(begin.mock.calls.find(([args]) => args._contact_id === client(1))?.[0]).toMatchObject({
      _purpose: 'listing_match',
      _category: 'marketing',
      _idempotency_key: `listing:${LISTING}:${client(1)}`,
    });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('offers one email when two clients share an address, to the one still looking', async () => {
    const { deps } = setup({
      matches: [match(1, { stage: 'clear_to_close' }), match(2)],
      address: () => 'enc:home@example.com',
    });
    const preview = await previewListing(deps, LISTING);
    expect(preview?.buyers[1].outcome).toBe('ready');
    expect(preview?.buyers[0]).toMatchObject({ outcome: 'refused', reason: 'same_address' });
    expect(preview?.buyers[0].message).toContain('Client 2');
    expect(JSON.stringify(preview)).not.toContain('home@');
  });

  it('reads the agent once and the addresses together, however many clients', async () => {
    const { deps, agent, addresses, recipient } = setup({ matches: Array.from({ length: 60 }, (_, i) => match(i)) });
    const preview = await previewListing(deps, LISTING);
    expect(preview?.buyers.every((b) => b.outcome === 'ready')).toBe(true);
    expect(agent).toHaveBeenCalledTimes(1);
    expect(addresses).toHaveBeenCalledTimes(1);
    expect(recipient).not.toHaveBeenCalled();
  });

  it('never calls a client ready it did not get to check', async () => {
    const { deps } = setup({
      matches: Array.from({ length: 30 }, (_, i) => match(i)),
      begin: () => {
        clock += BUDGET_MS / 10;
        return { state: 'allowed' };
      },
    });
    const preview = await previewListing(deps, LISTING);
    const unchecked = preview?.buyers.filter((b) => b.reason === 'not_available') ?? [];
    expect(unchecked.length).toBeGreaterThan(0);
    expect(unchecked.every((b) => b.outcome === 'refused')).toBe(true);
  });
});

describe('sending', () => {
  it('goes only to matches found now, whatever ids the browser sends', async () => {
    const { deps, begin, addresses } = setup({ matches: [match(1), match(2, { is_match: false })] });
    expect(await outcomes(deps, [client(1), client(2), client(3)])).toEqual(['sent', 'not_a_match', 'not_a_match']);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(addresses).toHaveBeenCalledWith([client(1)]);
  });

  it('keeps sent, sent earlier, refused, failed and unknown apart', async () => {
    const answers: Record<string, unknown> = {
      [client(2)]: { state: 'sent', send_id: client(2) },
      [client(3)]: { state: 'refused', reason: 'quota_used' },
      [client(4)]: { state: 'unknown', send_id: client(4) },
    };
    const begin = (args: BeginArgs) =>
      answers[args._contact_id as string] ?? { state: 'claimed', send_id: args._contact_id, attempt: 1 };
    const ids = [1, 2, 3, 4].map(client);
    const matches = [1, 2, 3, 4].map((n) => match(n));
    expect(await outcomes(setup({ matches, begin }).deps, ids)).toEqual(['sent', 'already_sent', 'quota_used', 'unknown']);
    const rejected = setup({ matches, begin, delivery: () => ({ outcome: 'rejected', code: 'http_422' }) });
    expect((await outcomes(rejected.deps, ids))[0]).toBe('failed');
  });

  it('stops starting new ones when time runs out and says who was not reached', async () => {
    const matches = Array.from({ length: 12 }, (_, i) => match(i));
    const { deps, deliver } = setup({
      matches,
      delivery: () => {
        clock += BUDGET_MS / 4;
        return { outcome: 'accepted', providerId: null };
      },
    });
    const got = await outcomes(deps, matches.map((m) => m.contact_id));
    const sent = got.filter((o) => o === 'sent').length;
    expect(sent).toBe(deliver.mock.calls.length);
    expect(sent).toBeLessThan(12);
    expect(got.filter((o) => o === 'not_started')).toHaveLength(12 - sent);
  });

  it('sends nothing when the matches cannot be read', async () => {
    const { deps, begin } = setup({ store: { matches: async () => Promise.reject(new Error('down')) } });
    await expect(sendListing(deps, request([client(1)]))).rejects.toThrow('down');
    expect(begin).not.toHaveBeenCalled();
  });
});

describe('the words', () => {
  it.each([
    ['450000', '$450,000'],
    ['$1,250,000.00', '$1,250,000'],
    ['$1.2M', '$1.2M'],
    ['450', '450'],
    ['Call for  price', 'Call for price'],
    ['$450k - $475k', '$450k - $475k'],
    [null, ''],
  ])('price %s is written %s', (typed, written) => {
    expect(priceText(typed)).toBe(written);
  });

  it('states facts of the listing and links to its page', () => {
    const { subject, message } = listingEmail(listing, page, 'https://site.test');
    expect(subject).toBe('A listing you may want to see: 12 Oak St, Austin, TX 78701');
    expect(message).toContain('Price: $450,000\n3 bedrooms, 2.5 bathrooms, 1,800 sq ft');
    expect(message).toContain(`https://site.test/alex/listing/${LISTING}`);
    expect(message.endsWith('Alex Agent')).toBe(true);
  });

  it('leaves out what is not filled in', () => {
    const bare = { ...listing, price: '', bedrooms: 0, bathrooms: 0, square_feet: null, state: null, zip_code: null };
    const { message } = listingEmail(bare, page, 'https://site.test');
    expect(message).not.toMatch(/Price|bedroom|bathroom|sq ft|undefined|null/);
    expect(addressText({ ...listing, address: '12 Oak St, Austin, TX 78701' })).toBe('12 Oak St, Austin, TX 78701');
    expect(addressText({ ...listing, city: 'Austin, TX' })).toBe('12 Oak St, Austin, TX 78701');
  });
});

describe('the pacer', () => {
  it('spaces deliveries and waits out one 429 with the same key', async () => {
    const at: [string, number][] = [];
    const answers: Delivery[] = [
      { outcome: 'accepted', providerId: null },
      { outcome: 'rejected', code: 'http_429' },
      { outcome: 'accepted', providerId: null },
    ];
    const deliver = createPacer({
      intervalMs: 600,
      backoffMs: 1500,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    })(async (email) => {
      at.push([email.providerKey, clock]);
      return answers[at.length - 1];
    });
    const email = (providerKey: string) => ({ providerKey }) as OutgoingEmail;
    await deliver(email('a'));
    expect(await deliver(email('b'))).toEqual({ outcome: 'accepted', providerId: null });
    expect(at).toEqual([
      ['a', 0],
      ['b', 600],
      ['b', 2100],
    ]);
  });
});
