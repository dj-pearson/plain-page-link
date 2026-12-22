/** US-720: a listing card says when its next public open house is. */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, renderHook, screen, waitFor } from '@testing-library/react';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));

import ListingCard from '@/components/profile/ListingCard';
import type { PublicProfileListing } from '@/types';
import { useOpenHouseBadges } from './useOpenHouseBadges';

const row = (listing_id: string, starts_at: string, ends_at: string) => ({
  listing_id,
  starts_at,
  ends_at,
  time_zone: 'America/Los_Angeles',
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-10T12:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('useOpenHouseBadges', () => {
  it('names the soonest open house that has not ended, in the agent’s time zone', async () => {
    rpc.mockResolvedValue({
      data: [
        row('l-1', '2026-11-21T21:00:00Z', '2026-11-21T23:00:00Z'),
        row('l-1', '2026-11-14T21:00:00Z', '2026-11-14T23:00:00Z'),
        row('l-1', '2026-11-09T21:00:00Z', '2026-11-09T23:00:00Z'),
        row('l-2', '2026-11-08T21:00:00Z', '2026-11-08T23:00:00Z'),
      ],
      error: null,
    });
    const { result } = renderHook(() => useOpenHouseBadges('agent-1'), { wrapper });
    await waitFor(() => expect(result.current['l-1']).toBeTruthy());
    // 21:00 UTC is 1 PM in Los Angeles.
    expect(result.current['l-1']).toMatch(/^Sat, Nov 14 · 1:00–3:00 PM/);
    expect(result.current['l-2']).toBeUndefined();
    // The function that returns only public, scheduled ones.
    expect(rpc).toHaveBeenCalledWith('list_public_open_houses', { _user_id: 'agent-1' });
  });

  it('says nothing when the open houses cannot be read', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    const { result } = renderHook(() => useOpenHouseBadges('agent-2'), { wrapper });
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(result.current).toEqual({});
  });
});

describe('ListingCard', () => {
  const listing = {
    id: 'l-1',
    address: '1 First St',
    city: 'Springfield',
    price: '450000',
    status: 'active',
  } as PublicProfileListing;

  it('shows the open house on the card', () => {
    render(<ListingCard listing={listing} openHouse="Sat, Nov 14 · 1:00–3:00 PM" />);
    expect(screen.getByText(/Open house Sat, Nov 14 · 1:00–3:00 PM/)).toBeInTheDocument();
  });

  it('shows nothing about open houses when there is none', () => {
    render(<ListingCard listing={listing} />);
    expect(screen.queryByText(/open house/i)).not.toBeInTheDocument();
  });
});
