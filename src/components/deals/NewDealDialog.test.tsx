/** US-704: starting a deal from a lead links or creates one client, never two. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import { mockLead } from '@/test/fixtures/lead';
import type { Lead } from '@/types/lead';

const h = vi.hoisted(() => ({
  createContact: vi.fn(),
  updateContact: vi.fn(),
  createDeal: vi.fn(),
  fetchOwnLead: vi.fn(),
  findMatches: vi.fn(),
  /** The contact holding this lead, as the database would answer. */
  linked: null as string | null,
  hasLinksTable: true,
  insertLink: vi.fn(),
}));

vi.mock('@/stores/useAuthStore', () => {
  const state = { user: { id: 'agent' } };
  return { useAuthStore: (pick?: (s: typeof state) => unknown) => (pick ? pick(state) : state) };
});
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => {
      const missing = table === 'contact_leads' && !h.hasLinksTable;
      const chain = {
        select: () => chain,
        eq: () => chain,
        insert: h.insertLink,
        maybeSingle: async () =>
          missing
            ? { data: null, error: { code: 'PGRST205' } }
            : { data: h.linked ? { id: h.linked, contact_id: h.linked } : null, error: null },
      };
      return chain;
    },
  },
}));
vi.mock('@/hooks/useContacts', () => ({
  contactName: (c: { first_name: string }) => c.first_name,
  useContacts: () => ({
    contacts: [
      { id: 'c-dana', first_name: 'Dana', relationship: 'active_seller' },
      { id: 'c-sam', first_name: 'Sam', relationship: 'sphere' },
    ],
    isLoading: false,
    error: null,
    createContact: { mutateAsync: h.createContact, isPending: false },
    updateContact: { mutateAsync: h.updateContact, isPending: false },
  }),
}));
vi.mock('@/hooks/useDeals', () => ({
  useDeals: () => ({ deals: [], createDeal: { mutateAsync: h.createDeal } }),
}));
vi.mock('@/hooks/useListings', () => ({
  useListings: () => ({
    listings: [{ id: 'l1', address: '1 Oak', city: 'Austin', price: '$450,000', status: 'active' }],
    isLoading: false,
  }),
}));
vi.mock('@/hooks/usePlanUsage', () => ({ usePlanUsage: () => ({ planName: 'free' }) }));
vi.mock('@/hooks/useLeads', () => ({ fetchOwnLead: h.fetchOwnLead }));
vi.mock('@/lib/pii', () => ({ findContactsMatchingLead: h.findMatches }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { NewDealDialog } from './NewDealDialog';

const onCreated = vi.fn();
function open(props: { leadId?: string; clientId?: string }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NewDealDialog defaultSide="buy" onClose={vi.fn()} onCreated={onCreated} {...props} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}
const start = async () =>
  userEvent.click(await screen.findByRole('button', { name: 'Start the deal' }));
const match = {
  id: 'c-dana',
  first_name: 'Dana',
  last_name: 'Lee',
  lead_id: null,
  matched_on: 'email',
};

// What jsdom lacks and Radix Select calls.
Element.prototype.scrollIntoView = () => undefined;
Element.prototype.hasPointerCapture = () => false;

beforeEach(() => {
  vi.clearAllMocks();
  h.linked = null;
  h.hasLinksTable = true;
  h.insertLink.mockReset().mockResolvedValue({ error: null });
  h.fetchOwnLead.mockReset().mockResolvedValue(mockLead);
  h.findMatches.mockReset().mockResolvedValue([]);
  h.createDeal.mockReset().mockResolvedValue(undefined);
  h.updateContact.mockReset().mockResolvedValue(undefined);
  h.createContact.mockReset().mockImplementation(async () => (h.linked = 'c-new'));
});

describe('starting a deal from a lead', () => {
  it('creates the client, then the deal for it', async () => {
    open({ leadId: mockLead.id });
    await start();
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(h.createContact).toHaveBeenCalledTimes(1);
    expect(h.createContact.mock.calls[0][0]).toMatchObject({ lead_id: mockLead.id });
    expect(h.createDeal.mock.calls[0][0]).toMatchObject({
      contact_id: 'c-new',
      lead_id: mockLead.id,
      stage: 'consultation',
    });
  });

  it('fills in what the buyer said they want, and saves it with the deal (US-708)', async () => {
    h.fetchOwnLead.mockResolvedValue({
      ...mockLead,
      lead_type: 'buyer',
      price_range: '500k-750k',
      form_data: { bedrooms: '3', propertyType: 'condo' },
    } as Lead);
    open({ leadId: mockLead.id });
    expect(await screen.findByLabelText('Highest price ($)')).toHaveValue('750,000');
    await start();
    await waitFor(() => expect(h.createDeal).toHaveBeenCalled());
    expect(h.createDeal.mock.calls[0][0]).toMatchObject({
      criteria_min_price: 500000,
      criteria_max_price: 750000,
      criteria_min_beds: 3,
      criteria_property_types: ['condo', 'townhouse'],
      criteria_areas: null,
    });
  });

  it('uses the client the lead already is', async () => {
    h.linked = 'c-sam';
    open({ leadId: mockLead.id });
    await start();
    await waitFor(() => expect(h.createDeal).toHaveBeenCalled());
    expect(h.createDeal.mock.calls[0][0].contact_id).toBe('c-sam');
    expect(h.findMatches).not.toHaveBeenCalled();
    expect(h.createContact).not.toHaveBeenCalled();
  });

  it('asks when the person may already be a client, and links the one chosen', async () => {
    h.findMatches.mockResolvedValue([match]);
    open({ leadId: mockLead.id });
    await start();
    expect(await screen.findByText('Choose a client')).toBeInTheDocument();
    expect(h.createDeal).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('radio', { name: /Yes, Dana Lee/ }));
    await start();
    await waitFor(() => expect(h.createDeal).toHaveBeenCalled());
    expect(h.insertLink).toHaveBeenCalledWith({
      user_id: 'agent',
      contact_id: 'c-dana',
      lead_id: mockLead.id,
    });
    expect(h.createDeal.mock.calls[0][0].contact_id).toBe('c-dana');
    expect(h.createContact).not.toHaveBeenCalled();
  });

  it.each([
    ['links the lead to a client who already has one', true, 1],
    ['leaves the link alone where a client can hold only one', false, 0],
  ])('%s (US-715)', async (_what, hasLinksTable, linksMade) => {
    h.hasLinksTable = hasLinksTable;
    h.findMatches.mockResolvedValue([{ ...match, lead_id: 'older-lead' }]);
    open({ leadId: mockLead.id });
    await userEvent.click(await screen.findByRole('radio', { name: /Yes, Dana Lee/ }));
    await start();
    await waitFor(() => expect(h.createDeal).toHaveBeenCalled());
    expect(h.createDeal.mock.calls[0][0].contact_id).toBe('c-dana');
    expect(h.insertLink).toHaveBeenCalledTimes(linksMade);
    expect(h.updateContact).not.toHaveBeenCalled();
  });

  it('takes the client another tab has just made instead of failing', async () => {
    h.createContact.mockImplementation(async () => {
      h.linked = 'c-other-tab';
      throw { code: '23505', message: 'duplicate key' };
    });
    open({ leadId: mockLead.id });
    await start();
    await waitFor(() => expect(h.createDeal).toHaveBeenCalled());
    expect(h.createDeal.mock.calls[0][0].contact_id).toBe('c-other-tab');
  });

  it('does not add the client again when the deal failed and is retried', async () => {
    h.createDeal.mockRejectedValueOnce(new Error('offline'));
    open({ leadId: mockLead.id });
    await start();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await start();
    await waitFor(() => expect(h.createDeal).toHaveBeenCalledTimes(2));
    expect(h.createContact).toHaveBeenCalledTimes(1);
  });

  it('shows the plan limit when the client is refused, and starts no deal', async () => {
    h.createContact.mockRejectedValue({
      code: '23514',
      message: 'Your plan allows 50 clients. Upgrade to add more.',
      details: 'plan_limit:contacts',
    });
    open({ leadId: mockLead.id });
    await start();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Your plan allows 50 clients. Upgrade to add more.',
        expect.anything()
      )
    );
    expect(h.createDeal).not.toHaveBeenCalled();
  });

  it('creates nobody when it could not check for an existing client', async () => {
    h.findMatches.mockRejectedValue(new Error('unreachable'));
    open({ leadId: mockLead.id });
    expect(await screen.findByText(/could not check whether/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start the deal' })).toBeNull();
  });

  it('refuses a locked lead without matching it to anyone', async () => {
    h.fetchOwnLead.mockResolvedValue({ ...mockLead, contact_locked: true } as Lead);
    open({ leadId: mockLead.id });
    expect(await screen.findByText(/details are locked/)).toBeInTheDocument();
    expect(h.findMatches).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Start the deal' })).toBeNull();
  });

  it("does not start one from a teammate's lead", async () => {
    h.fetchOwnLead.mockResolvedValue(null);
    open({ leadId: mockLead.id });
    expect(await screen.findByText(/not one of yours/)).toBeInTheDocument();
  });
});

describe('starting a deal from a client', () => {
  it('needs a client, and stores numbers as numbers', async () => {
    open({});
    await start();
    expect(await screen.findByText('Choose a client')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Client'), 'sam');
    await userEvent.click(screen.getByRole('button', { name: 'Sam' }));
    await userEvent.type(screen.getByLabelText('Expected price ($)'), '450k');
    await start();
    expect(await screen.findByText(/Enter the price in full/)).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Expected price ($)'));
    await userEvent.type(screen.getByLabelText('Expected price ($)'), '$450,000');
    await userEvent.click(screen.getByLabelText('Commission'));
    await userEvent.click(await screen.findByRole('option', { name: 'Percent of the price' }));
    await userEvent.type(screen.getByLabelText('Percent (%)'), '2.5');
    expect(screen.getByText('$11,250 at the expected price')).toBeInTheDocument();
    await start();
    await waitFor(() => expect(h.createDeal).toHaveBeenCalled());
    expect(h.createDeal.mock.calls[0][0]).toMatchObject({
      contact_id: 'c-sam',
      lead_id: null,
      side: 'buy',
      expected_price: 450000,
      commission_type: 'percent',
      commission_value: 2.5,
      listing_id: null,
      property_address: null,
    });
  });

  it('opens on the side the client is down as, and fills in from a listing', async () => {
    open({ clientId: 'c-dana' });
    expect(await screen.findByRole('radio', { name: 'Selling' })).toBeChecked();
    await userEvent.click(screen.getByLabelText('Your listing'));
    await userEvent.click(await screen.findByRole('option', { name: '1 Oak, Austin' }));
    expect(screen.getByLabelText('Property address')).toHaveValue('1 Oak, Austin');
    expect(screen.getByLabelText('Expected price ($)')).toHaveValue('450,000');
  });
});
