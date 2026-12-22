/** US-708: a buyer's deal shows its matching listings and saves what they want. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';
import type { Deal } from '@/hooks/useDeals';

const h = vi.hoisted(() => ({ rpc: vi.fn(), updateDeal: vi.fn() }));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: h.rpc },
  supabaseConfig: { functionsUrl: '' },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'agent' } }),
}));
vi.mock('@/hooks/useListings', () => ({
  useListings: () => ({ listings: [], isLoading: false }),
}));
vi.mock('@/hooks/useDeals', () => ({
  dealClientName: () => 'Dana Lee',
  useDealHistory: () => ({ data: [], isError: false }),
  useDeals: () => ({ updateDeal: { mutateAsync: h.updateDeal }, deleteDeal: {} }),
}));
// These have their own tests.
vi.mock('./DealTasks', () => ({ DealTasks: () => null }));
vi.mock('@/components/appointments/LazyAppointments', () => ({ AppointmentsFor: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { DealDetailDialog } from './DealDetailDialog';

const deal = (over: Partial<Deal> = {}) =>
  ({
    id: 'd1',
    contact_id: 'c1',
    side: 'buy',
    stage: 'touring',
    listing_id: null,
    property_address: null,
    expected_price: null,
    commission_type: null,
    commission_value: null,
    expected_close_date: null,
    notes: null,
    criteria_max_price: 500000,
    ...over,
  }) as Deal;
const open = (d: Deal) => renderWithProviders(<DealDetailDialog deal={d} onClose={vi.fn()} />);
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
const saved = () => h.updateDeal.mock.calls[0][0].input;

beforeEach(() => {
  vi.clearAllMocks();
  h.updateDeal.mockResolvedValue(undefined);
  h.rpc.mockResolvedValue({ data: [], error: null });
});

describe('a buyer deal', () => {
  it('lists the homes that fit, and apart from them the ones it could not compare', async () => {
    const home = { listing_id: 'a', address: '1 Oak, Austin', price: '450000', is_match: true };
    h.rpc.mockResolvedValue({
      data: [
        { ...home, reason: 'Price fits up to $500,000' },
        {
          ...home,
          listing_id: 'b',
          address: '2 Elm, Austin',
          price: 'Call for price',
          is_match: false,
          reason: 'Price could not be compared',
        },
      ],
      error: null,
    });
    open(deal());
    expect(await screen.findByText('$450,000')).toBeInTheDocument();
    expect(h.rpc).toHaveBeenCalledWith('listing_buyer_matches', { p_deal_id: 'd1' });
    const heading = screen.getByRole('heading', { name: 'Check these yourself' });
    const unsure = screen.getByText('2 Elm, Austin');
    expect(heading.compareDocumentPosition(unsure)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByText('Call for price')).toBeInTheDocument();
  });

  it('saves what they are looking for', async () => {
    open(deal());
    const highest = screen.getByLabelText('Highest price ($)');
    expect(highest).toHaveValue('500,000');
    await userEvent.clear(highest);
    await userEvent.type(highest, '1.2m');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Condo' }));
    await userEvent.type(screen.getByLabelText('Cities or zip codes'), 'Austin, TX, 78704');
    await save();
    await waitFor(() => expect(h.updateDeal).toHaveBeenCalled());
    expect(saved()).toMatchObject({
      criteria_min_price: null,
      criteria_max_price: 1200000,
      criteria_property_types: ['condo'],
      criteria_areas: ['Austin, TX', '78704'],
    });
  });

  it('clears a limit that is emptied', async () => {
    open(deal());
    await userEvent.clear(screen.getByLabelText('Highest price ($)'));
    await save();
    await waitFor(() => expect(h.updateDeal).toHaveBeenCalled());
    expect(saved().criteria_max_price).toBeNull();
  });

  it('does not save a price it cannot read', async () => {
    open(deal());
    await userEvent.type(screen.getByLabelText('Lowest price ($)'), '400');
    await save();
    expect(await screen.findByText('Enter a price, like 400,000 or 400k')).toBeInTheDocument();
    expect(h.updateDeal).not.toHaveBeenCalled();
  });
});

it('a seller deal has no buyer criteria and looks for no listings', async () => {
  open(deal({ side: 'sell', stage: 'on_market', criteria_max_price: null }));
  expect(screen.queryByText('What they are looking for')).toBeNull();
  await save();
  await waitFor(() => expect(h.updateDeal).toHaveBeenCalled());
  expect(Object.keys(saved()).filter((k) => k.startsWith('criteria_'))).toEqual([]);
  expect(h.rpc).not.toHaveBeenCalled();
});
