/**
 * US-707: marking a deal closed or lost, correcting it and reopening it. The
 * database's half (once only, all or nothing) is in scripts/verify-schema.mjs.
 *
 * West of Greenwich on purpose: a date read as UTC would show a day early.
 */
process.env.TZ = 'America/Los_Angeles';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Deal } from '@/hooks/useDeals';

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  update: vi.fn(),
  updated: [{ id: 'd1' }] as { id: string }[],
  closed: [] as unknown[],
  listings: [] as unknown[],
  onFile: null as unknown,
  hidden: {} as { data?: unknown; error?: unknown },
}));

vi.mock('@/integrations/supabase/client', () => {
  const from = (table: string) => {
    if (table === 'listing_private_prices') {
      return { select: () => ({ eq: async () => h.hidden }) };
    }
    let writing = false;
    const chain: Record<string, unknown> = {
      update: (patch: unknown) => ((writing = true), h.update(patch), chain),
      select: () => (writing ? Promise.resolve({ data: h.updated, error: null }) : chain),
      maybeSingle: async () => ({ data: h.onFile, error: null }),
      limit: async () => ({ data: h.closed, error: null }),
    };
    for (const filter of ['eq', 'neq', 'in', 'order']) chain[filter] = () => chain;
    return chain;
  };
  return { supabase: { from, rpc: h.rpc }, supabaseConfig: { functionsUrl: '' } };
});
vi.mock('@/stores/useAuthStore', () => {
  const state = { user: { id: 'agent' } };
  return { useAuthStore: (pick?: (s: typeof state) => unknown) => (pick ? pick(state) : state) };
});
vi.mock('@/hooks/useListings', () => ({ useListings: () => ({ listings: h.listings }) }));
vi.mock('@/hooks/usePlanUsage', () => ({
  usePlanUsage: () => ({ plan: { plan_name: 'free' } }),
}));
vi.mock('@/hooks/useAgentTimeZone', () => ({
  useAgentTimeZone: () => ({ timeZone: null, isLoading: false }),
}));
vi.mock('@/lib/errorHandler', () => ({ errorHandler: { captureException: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { errorHandler } from '@/lib/errorHandler';
import { ClosedDeals } from './ClosedDeals';
import { DealOutcome } from './DealOutcome';

const deal = (over: Partial<Deal> = {}) =>
  ({
    id: 'd1',
    contact_id: 'c1',
    contacts: { first_name: 'Dana', last_name: 'Lee' },
    side: 'sell',
    stage: 'clear_to_close',
    status: 'open',
    listing_id: 'l1',
    property_address: '1 Oak, Austin',
    expected_price: 450000,
    expected_close_date: '2026-03-05',
    final_price: null,
    actual_close_date: null,
    lost_reason: null,
    ...over,
  }) as Deal;

const onDone = vi.fn();
const show = (ui: React.ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
const click = async (name: string | RegExp) =>
  userEvent.click(await screen.findByRole('button', { name }));
const openClose = async (over?: Partial<Deal>) => {
  show(<DealOutcome deal={deal(over)} onDone={onDone} />);
  await click('Mark closed');
  await screen.findByRole('dialog', { name: 'Mark closed' });
};
const planLimit = {
  code: '23514',
  details: 'plan_limit:sold_properties',
  message: 'Your plan allows 3 sold properties. Upgrade to add more.',
};

beforeEach(() => {
  vi.clearAllMocks();
  // 11pm on 9 March in Los Angeles; already the 10th in UTC.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-10T06:00:00Z') });
  h.listings = [{ id: 'l1', address: '1 Oak', city: 'Austin', status: 'active' }];
  h.updated = [{ id: 'd1' }];
  h.closed = [];
  h.onFile = null;
  h.hidden = { data: null, error: { code: 'PGRST205' } };
  h.rpc.mockReset().mockResolvedValue({
    data: {
      outcome: 'closed',
      client_updated: true,
      anniversary: 'added',
      listing_sold: true,
      review_added: true,
    },
    error: null,
  });
});
afterEach(() => vi.useRealTimers());

describe('marking a deal closed', () => {
  it('sends the date as picked, the price as a number and the address, in one call', async () => {
    await openClose();
    expect(screen.getByLabelText('Closing date')).toHaveValue('2026-03-05');
    expect(screen.getByText(/ask for a review on Mar 12, 2026/)).toBeInTheDocument();
    await click('Mark closed');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(h.rpc).toHaveBeenCalledWith('close_deal', {
      p_deal_id: 'd1',
      p_close_date: '2026-03-05',
      p_final_price: 450000,
      p_property_address: '1 Oak, Austin',
      p_listing_id: undefined,
      p_mark_listing_sold: true,
      p_time_zone: 'America/Los_Angeles',
    });
    expect(toast.success).toHaveBeenCalledWith('Deal closed', {
      description: expect.stringMatching(/Dana Lee is now a past client.*Mar 12, 2026/),
    });
  });

  it("starts from the agent's own today, and refuses tomorrow", async () => {
    await openClose({ expected_close_date: null });
    const date = screen.getByLabelText('Closing date');
    expect(date).toHaveValue('2026-03-09');
    fireEvent.change(date, { target: { value: '2026-03-10' } });
    await click('Mark closed');
    expect(screen.getByText('The closing date cannot be in the future')).toBeInTheDocument();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('asks for a price and an address, and goes to the first that is missing', async () => {
    await openClose({ expected_price: null, property_address: null });
    await click('Mark closed');
    expect(screen.getByLabelText('Final price ($)')).toHaveFocus();
    expect(screen.getByText('Enter the address of the property')).toBeInTheDocument();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('does not say a purchase marks the listing sold', async () => {
    await openClose({ side: 'buy' });
    expect(screen.queryByText(/marks 1 Oak sold/)).not.toBeInTheDocument();
    expect(screen.getByText(/Your own listing stays as it is/)).toBeInTheDocument();
  });

  it('closes a deal with no client and no listing', async () => {
    h.listings = [];
    await openClose({ contact_id: null, contacts: null, listing_id: null });
    expect(screen.queryByText(/past client/)).not.toBeInTheDocument();
    await click('Mark closed');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it('says when the plan refuses the sold listing, and offers to leave it', async () => {
    h.rpc.mockResolvedValueOnce({ data: null, error: planLimit });
    await openClose();
    await click('Mark closed');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/The deal was not closed\. Your plan allows 3 sold properties/);
    expect(alert).toHaveTextContent(/Starter .* includes 10 sold properties/);
    expect(onDone).not.toHaveBeenCalled();
    expect(errorHandler.captureException).not.toHaveBeenCalled();
    await click('Close it and leave the listing as it is');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(h.rpc.mock.lastCall?.[1]).toMatchObject({ p_mark_listing_sold: false });
  });

  it("shows the database's own words, and keeps a raw error to itself", async () => {
    h.rpc
      .mockResolvedValueOnce({
        data: null,
        error: { details: 'deal_is_lost', message: 'This deal is marked lost.' },
      })
      .mockResolvedValueOnce({ data: null, error: { message: 'deadlock detected' } });
    await openClose();
    await click('Mark closed');
    expect(await screen.findByRole('alert')).toHaveTextContent('This deal is marked lost.');
    await click('Mark closed');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Nothing was saved/));
  });
});

describe("offering a purchase as the client's address (US-722)", () => {
  const purchase = { side: 'buy', property_address: '1 Oak St, Austin, TX 78701' } as const;
  const old = { address: '9 Elm', city: 'Dallas', state: 'TX', zip_code: '75001' };
  const offer = () => screen.findByRole('checkbox', { name: /Dana Lee's new home/ });

  it('shows the old address, and changes nothing unless ticked', async () => {
    h.onFile = old;
    await openClose(purchase);
    expect(await offer()).not.toBeChecked();
    expect(screen.getByText('Replaces 9 Elm, Dallas, TX 75001')).toBeInTheDocument();
    await click('Mark closed');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(h.update).not.toHaveBeenCalled();
  });

  it('saves all four parts as shown, corrections included', async () => {
    h.onFile = old;
    await openClose(purchase);
    await userEvent.click(await offer());
    expect(screen.getByLabelText('City')).toHaveValue('Austin');
    await userEvent.type(screen.getByLabelText('Street address'), ' #2');
    await click('Mark closed');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(h.update.mock.calls).toEqual([
      [{ address: '1 Oak St #2', city: 'Austin', state: 'TX', zip_code: '78701' }],
    ]);
    // The property's own address is what was typed there.
    expect(h.rpc.mock.lastCall?.[1].p_property_address).toBe('1 Oak St, Austin, TX 78701');
  });

  it('does not touch the client when the deal did not close, and says when only the address failed', async () => {
    h.onFile = { address: null, city: null, state: null, zip_code: null };
    h.rpc.mockResolvedValueOnce({ data: null, error: { message: 'no' } });
    h.updated = [];
    await openClose(purchase);
    await userEvent.click(await offer());
    expect(screen.getByText('They have no address on file')).toBeInTheDocument();
    await click('Mark closed');
    await screen.findByRole('alert');
    expect(h.update).not.toHaveBeenCalled();
    await click('Mark closed');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalledWith(
      "Dana Lee's new address was not saved",
      expect.anything()
    );
    expect(toast.success).toHaveBeenCalledWith('Deal closed', expect.anything());
  });

  it('is not offered when it is already their address', async () => {
    h.onFile = { address: '1 Oak St', city: 'Austin', state: 'TX', zip_code: '78701' };
    await openClose(purchase);
    // Typing another address brings the offer back, so it had been read.
    const property = screen.getByLabelText('Property address');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.change(property, { target: { value: '2 Oak St, Austin' } });
    expect(screen.getByRole('checkbox')).toBeInTheDocument();
  });

  it('is not offered on a sale', async () => {
    h.onFile = old;
    await openClose({ ...purchase, side: 'sell' });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
});

describe('marking a deal lost', () => {
  it('needs a reason', async () => {
    show(<DealOutcome deal={deal()} onDone={onDone} />);
    await click('Mark lost');
    await click('Mark lost');
    expect(screen.getByRole('alert')).toHaveTextContent('Say why');
    expect(h.update).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('What happened?'), ' Moved away ');
    await click('Mark lost');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(h.update).toHaveBeenCalledWith({ status: 'lost', lost_reason: 'Moved away' });
  });

  it('does not claim success when the deal was closed elsewhere', async () => {
    h.updated = [];
    show(<DealOutcome deal={deal()} onDone={onDone} />);
    await click('Mark lost');
    await userEvent.type(screen.getByLabelText('What happened?'), 'x');
    await click('Mark lost');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('closed and lost deals', () => {
  const won = deal({ status: 'won', actual_close_date: '2026-03-05', final_price: 455000 });
  const lost = deal({
    id: 'd2',
    status: 'lost',
    lost_reason: 'Moved away',
    contacts: { first_name: 'Sam', last_name: null },
  });

  it('corrects a closed deal from what was entered', async () => {
    h.closed = [won, lost];
    h.rpc.mockResolvedValue({ data: { outcome: 'corrected' }, error: null });
    show(<ClosedDeals />);
    await click('Closed and lost deals');
    expect(await screen.findByText('Sold Mar 5, 2026 for $455,000')).toBeInTheDocument();
    expect(screen.getByText('Lost: Moved away')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Correct .* Sam/ })).not.toBeInTheDocument();

    await click('Correct details of the deal with Dana Lee');
    const price = await screen.findByLabelText('Final price ($)');
    expect(price).toHaveValue('455,000');
    await userEvent.clear(price);
    await userEvent.type(price, '465,000');
    await click('Save corrections');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Closing details saved'));
    expect(h.rpc.mock.lastCall?.[1]).toMatchObject({
      p_close_date: '2026-03-05',
      p_final_price: 465000,
    });
  });

  it('reopens one, and offers to leave the listing sold when the plan is full', async () => {
    h.closed = [won];
    h.rpc
      .mockResolvedValueOnce({
        data: null,
        error: { ...planLimit, details: 'plan_limit:listings' },
      })
      .mockResolvedValueOnce({ data: null, error: null });
    show(<ClosedDeals />);
    await click('Closed and lost deals');
    await click('Reopen the deal with Dana Lee');
    await click('Reopen deal');
    await click('Reopen it and leave the listing as sold');
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Deal reopened in Clear to close')
    );
    expect(h.rpc.mock.calls.map(([fn, args]) => [fn, args.p_restore_listing])).toEqual([
      ['reopen_deal', true],
      ['reopen_deal', false],
    ]);
  });
});

describe('keeping the final price from visitors (US-747)', () => {
  const box = () => screen.queryByRole('checkbox', { name: 'Show the price publicly' });
  const sent = () => h.rpc.mock.lastCall?.[1];

  it('asks on a sale, ticked, and says what visitors will see', async () => {
    h.hidden = { data: [], error: null };
    await openClose();
    await waitFor(() => expect(box()).toBeChecked());
    expect(screen.getByText(/shows it as sold for this price/)).toBeInTheDocument();
    await userEvent.click(box()!);
    expect(screen.getByText(/shows it as sold, with no price/)).toBeInTheDocument();
    await click('Mark closed');
    await waitFor(() => expect(sent()).toMatchObject({ p_show_price: false }));
  });

  it('is not offered, or sent, where the database cannot keep it', async () => {
    await openClose();
    const submit = screen.getByRole('button', { name: 'Mark closed' });
    await waitFor(() => expect(submit).toBeEnabled());
    expect(box()).toBeNull();
    await userEvent.click(submit);
    await waitFor(() => expect(h.rpc).toHaveBeenCalled());
    expect(sent()).not.toHaveProperty('p_show_price');
  });

  it('is not asked of a buyer, whose close publishes nothing', async () => {
    h.hidden = { data: [], error: null };
    await openClose({ side: 'buy' });
    await click('Mark closed');
    await waitFor(() => expect(h.rpc).toHaveBeenCalled());
    expect(box()).toBeNull();
    expect(sent()).not.toHaveProperty('p_show_price');
  });

  it('starts from the choice already made when a closing is corrected', async () => {
    h.hidden = { data: [{ listing_id: 'l1', price: '455000' }], error: null };
    h.listings = [{ id: 'l1', address: '1 Oak', status: 'sold', price_private: true }];
    h.closed = [deal({ status: 'won', final_price: 455000, actual_close_date: '2026-03-05' })];
    show(<ClosedDeals />);
    await click('Closed and lost deals');
    await click('Correct details of the deal with Dana Lee');
    await waitFor(() => expect(box()).not.toBeNull());
    expect(box()).not.toBeChecked();
    await click('Save corrections');
    await waitFor(() => expect(sent()).toMatchObject({ p_show_price: false }));
  });
});
