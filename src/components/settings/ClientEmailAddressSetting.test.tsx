/** US-703: the postal address every marketing email must carry. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';

const { read, upsert } = vi.hoisted(() => ({ read: vi.fn(), upsert: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: read }) }), upsert }),
  },
}));
vi.mock('@/lib/edgeFunctions', () => ({ callEdgeFunction: vi.fn() }));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'u-1' } }),
}));

import { ClientEmailAddressSetting } from './ClientEmailAddressSetting';

beforeEach(() => {
  read.mockReset().mockResolvedValue({ data: null, error: null });
  upsert.mockReset().mockResolvedValue({ error: null });
});

describe('ClientEmailAddressSetting', () => {
  it('says who will see it, and saves a complete address', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ClientEmailAddressSetting />);
    expect(screen.getByText(/every client who gets it can read it/)).toBeInTheDocument();
    const street = screen.getByLabelText('Street address or PO box');
    await waitFor(() => expect(street).toBeEnabled());

    await user.type(street, ' PO Box 12 ');
    await user.click(screen.getByRole('button', { name: 'Save postal address' }));
    expect(screen.getByText('Enter a city')).toBeInTheDocument();
    expect(screen.getByLabelText('City')).toHaveFocus();
    expect(upsert).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('City'), 'Austin');
    await user.type(screen.getByLabelText('State'), 'TX');
    await user.type(screen.getByLabelText('ZIP code'), '78701');
    await user.click(screen.getByRole('button', { name: 'Save postal address' }));
    await waitFor(() =>
      expect(upsert).toHaveBeenCalledWith(
        { user_id: 'u-1', street: 'PO Box 12', city: 'Austin', region: 'TX', postal_code: '78701' },
        { onConflict: 'user_id' }
      )
    );
  });

  it('does not offer an empty form over an address it could not read', async () => {
    read.mockResolvedValue({ data: null, error: { code: '42P01', message: 'no table' } });
    renderWithProviders(<ClientEmailAddressSetting />);
    expect(await screen.findByRole('alert')).toHaveTextContent('did not load');
    expect(screen.queryByLabelText('City')).not.toBeInTheDocument();
  });
});
