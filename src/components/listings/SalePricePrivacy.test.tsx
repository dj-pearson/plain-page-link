/** US-747: a hidden sale price, on the agent's own dashboard. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  rows: [] as unknown[],
  hidden: {} as { data: unknown; error: unknown },
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabaseConfig: { functionsUrl: '' },
  supabase: {
    rpc: h.rpc,
    from: (table: string) => {
      const answer = () =>
        table === 'listing_private_prices' ? h.hidden : { data: h.rows, error: null };
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        then: (done: (value: unknown) => unknown) => Promise.resolve(answer()).then(done),
      };
      return chain;
    },
  },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'agent' } }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { useListings } from '@/hooks/useListings';
import { useSalePricePrivacy } from '@/hooks/useSalePricePrivacy';
import { SalePricePrivacy } from './SalePricePrivacy';

function Card() {
  const { listings } = useListings();
  const privacy = useSalePricePrivacy();
  return listings.map((l) => (
    <div key={l.id}>
      <p>{`${l.address}: ${l.price || 'no price'}`}</p>
      <SalePricePrivacy listing={l} privacy={privacy} />
    </div>
  ));
}

const row = (over: Record<string, unknown>) => ({
  id: 'l1',
  address: '1 Oak',
  status: 'sold',
  price: '',
  photos: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.rpc.mockResolvedValue({ error: null });
  h.rows = [row({})];
  h.hidden = { data: [{ listing_id: 'l1', price: '455000' }], error: null };
});

describe('a sale price hidden from visitors', () => {
  it('is still there for the agent, who can show it again', async () => {
    renderWithProviders(<Card />);
    expect(await screen.findByText('1 Oak: 455000')).toBeInTheDocument();
    expect(screen.getByText('Visitors see no price.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show the sale price of 1 Oak' }));
    await waitFor(() =>
      expect(h.rpc).toHaveBeenCalledWith('set_listing_price_private', {
        p_listing_id: 'l1',
        p_private: false,
      })
    );
  });

  it('can be hidden from the sold listing, and only from a sold one', async () => {
    h.hidden = { data: [], error: null };
    h.rows = [
      row({ price: '455000' }),
      row({ id: 'l2', address: '2 Elm', status: 'active', price: '1' }),
    ];
    renderWithProviders(<Card />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Hide the sale price of 1 Oak' })
    );
    expect(h.rpc.mock.lastCall?.[1]).toEqual({ p_listing_id: 'l1', p_private: true });
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('gives way to the asking price when the home is for sale again', async () => {
    h.rows = [row({ status: 'active', price: '475000' })];
    renderWithProviders(<Card />);
    expect(await screen.findByText('1 Oak: 475000')).toBeInTheDocument();
  });

  it('is not offered on a database that cannot hide one', async () => {
    h.hidden = { data: null, error: { code: 'PGRST205' } };
    h.rows = [row({ price: '455000' })];
    renderWithProviders(<Card />);
    expect(await screen.findByText('1 Oak: 455000')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
