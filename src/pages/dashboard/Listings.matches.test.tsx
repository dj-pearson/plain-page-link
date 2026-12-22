/**
 * US-708: a listing says how many open buyers it suits, on its card and after a
 * save, from one call for the page; what could not be compared is counted apart.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor, within } from '@/test/test-utils';

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  update: vi.fn(),
  sonner: vi.fn(),
  listings: [] as unknown[],
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: h.rpc },
  supabaseConfig: { functionsUrl: '' },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'agent' } }),
}));
vi.mock('sonner', () => ({
  toast: Object.assign(h.sonner, { error: vi.fn(), dismiss: vi.fn(), success: vi.fn() }),
}));
vi.mock('@/components/modals/EditListingModal', () => ({
  EditListingModal: ({ onSubmit }: { onSubmit(d: unknown, u: string[]): void }) => (
    <button onClick={() => onSubmit({ photos: [], status: 'active' }, [])}>Save listing</button>
  ),
}));
vi.mock('@/hooks/useListingViewStats', () => ({
  useListingViewStats: () => ({ stats: {}, isReady: false }),
}));
vi.mock('@/hooks/useListings', () => ({
  useListings: () => ({
    listings: h.listings,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    addListing: { mutateAsync: vi.fn() },
    updateListing: { mutateAsync: h.update },
    deleteListing: { mutateAsync: vi.fn() },
    reorderListings: { mutateAsync: vi.fn() },
  }),
}));
vi.mock('@/hooks/useListingImageUpload', () => ({
  useListingImageUpload: () => ({ uploadListingImages: vi.fn() }),
}));
vi.mock('@/hooks/useSubscriptionLimits', () => ({
  useSubscriptionLimits: () => ({ subscription: null, canAdd: () => true }),
}));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ profile: null }) }));
vi.mock('@/components/PlanLimitNotice', () => ({ PlanLimitNotice: () => null }));
vi.mock('@/components/dashboard/QuickStatusUpdate', () => ({ QuickStatusUpdate: () => null }));

import Listings from './Listings';

const listing = (id: string, address: string, status = 'active') => ({
  id,
  address,
  city: 'Austin',
  price: 'Call for price',
  bedrooms: 3,
  bathrooms: 2,
  status,
  photos: null,
  image: null,
});
const match = (over: Record<string, unknown>) => ({
  listing_id: 'a',
  deal_id: 'd1',
  contact_id: 'c1',
  lead_id: null,
  client_name: 'Dana Lee',
  stage: 'touring',
  address: '1 First St, Austin',
  price: 'Call for price',
  is_match: true,
  reason: 'In Austin',
  ...over,
});
const answer = (counts: unknown[], matches: unknown[] = []) =>
  h.rpc.mockImplementation(async (name: string) => ({
    data: name === 'listing_buyer_match_counts' ? counts : matches,
    error: null,
  }));

beforeEach(() => {
  vi.clearAllMocks();
  h.update.mockResolvedValue({ id: 'a' });
  h.listings = [
    listing('a', '1 First St'),
    listing('b', '2 Second St'),
    listing('c', '3 Third St', 'sold'),
  ];
});

describe('Listings buyer matches (US-708)', () => {
  it('shows each count from one call, and lists the buyers with their reasons', async () => {
    answer(
      [
        { listing_id: 'a', buyers: 1, to_check: 1 },
        { listing_id: 'b', buyers: 0, to_check: 0 },
      ],
      [
        match({}),
        match({
          deal_id: 'd2',
          contact_id: 'c2',
          client_name: 'Sam Ray',
          is_match: false,
          reason: 'Price could not be compared; In Austin',
        }),
      ]
    );
    renderWithProviders(<Listings />);
    const count = await screen.findByRole('button', {
      name: '1 buyer matches, 1 to check: 1 First St',
    });
    // The second has none; the sold one says nothing.
    expect(screen.getAllByText('No buyers match')).toHaveLength(1);
    expect(h.rpc).toHaveBeenCalledTimes(1);

    await userEvent.click(count);
    const dialog = await screen.findByRole('dialog', { name: 'Buyers for 1 First St' });
    expect(await within(dialog).findByRole('link', { name: 'Dana Lee' })).toHaveAttribute(
      'href',
      '/dashboard/pipeline?side=buy&deal=d1'
    );
    const toCheck = within(dialog).getByRole('region', { name: 'Check these yourself' });
    expect(within(toCheck).getByText(/Price could not be compared/)).toBeInTheDocument();
    expect(within(toCheck).queryByText('Dana Lee')).toBeNull();
  });

  it('adds the count to the message after a save', async () => {
    answer([], [match({}), match({ contact_id: 'c2' })]);
    renderWithProviders(<Listings />);
    await userEvent.click(screen.getByRole('button', { name: 'Edit 1 First St' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Save listing' }));
    await waitFor(() =>
      expect(h.sonner).toHaveBeenLastCalledWith(
        'Listing updated!',
        expect.objectContaining({ description: expect.stringContaining('2 buyers match.') })
      )
    );
    expect(h.rpc).toHaveBeenCalledWith('listing_buyer_matches', { p_listing_id: 'a' });
  });

  it('still says the listing was saved when the count cannot be had, and shows none', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'no function' } });
    renderWithProviders(<Listings />);
    await userEvent.click(screen.getByRole('button', { name: 'Edit 1 First St' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Save listing' }));
    await waitFor(() => expect(h.sonner).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/match/)).toBeNull();
  });
});
