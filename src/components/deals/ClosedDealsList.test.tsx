/** US-715: a client's ended deal links to its own row in the closed list. */
import { describe, it, expect, vi } from 'vitest';
import { renderWithProviders, screen } from '@/test/test-utils';

const deal = (id: string, name: string) => ({
  id,
  side: 'buy',
  status: 'lost',
  lost_reason: 'Moved away',
  contacts: { first_name: name, last_name: null },
});
vi.mock('@/hooks/useClosedDeals', () => ({
  CLOSED_DEALS_LIMIT: 100,
  useClosedDeals: () => ({
    data: [deal('d-1', 'Ann'), deal('d-2', 'Bob')],
    isError: false,
    refetch: vi.fn(),
  }),
}));

import { ClosedDealsList } from './ClosedDealsList';

describe('ClosedDealsList', () => {
  it('brings the deal a link asked for into view and focuses it', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    renderWithProviders(<ClosedDealsList dealId="d-2" />);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByText('Bob').closest('li'));
  });
});
