import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const rpc = vi.fn();
let role = 'admin';
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: () => ({ user: { id: 'u' }, role }),
}));

import ActivationPage from './ActivationPage';

const renderPage = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <ActivationPage />
      </MemoryRouter>
    </QueryClientProvider>
  );

describe('ActivationPage (US-701)', () => {
  beforeEach(() => {
    rpc.mockReset();
    role = 'admin';
  });

  it('shows each signup week with counts and conversion, and says how it counts', async () => {
    rpc.mockResolvedValue({
      data: [
        { signup_week: '2026-12-14', step: 'signed_up', agents: 4, also_did_previous: 4 },
        {
          signup_week: '2026-12-14',
          step: 'onboarding_completed',
          agents: 2,
          also_did_previous: 2,
        },
        { signup_week: '2026-12-14', step: 'profile_published', agents: 4, also_did_previous: 2 },
        { signup_week: '2026-12-14', step: 'first_listing', agents: 1, also_did_previous: 1 },
      ],
      error: null,
    });
    renderPage();
    const week = await screen.findByRole('table', { name: 'Week of Dec 14, 2026' });
    const listing = within(week).getByRole('row', { name: /Added a listing/ });
    expect(
      within(listing)
        .getAllByRole('cell')
        .map((c) => c.textContent)
    ).toEqual(['1', '25%', '25%']);
    expect(screen.getByText(/belongs to the week they signed up/)).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith('activation_funnel', { p_weeks: 12 });
  });

  it('says so when the numbers do not load, instead of showing zeros', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'missing' } });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(/did not load/);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('asks for nothing when the visitor is not an admin', () => {
    role = 'user';
    renderPage();
    expect(rpc).not.toHaveBeenCalled();
  });
});
