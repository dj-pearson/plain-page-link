/** US-738: an empty dashboard says that the second step of sign-in is missing. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const h = vi.hoisted(() => ({ aal: vi.fn(), fetch: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: 't' } } }),
      mfa: { getAuthenticatorAssuranceLevel: h.aal },
    },
  },
  supabaseConfig: { functionsUrl: 'https://functions.example.test' },
}));

import SecondFactorNotice from '@/components/auth/mfa/SecondFactorNotice';
import { decryptContactDetails } from '@/lib/pii';
import { useSecondFactorNeeded } from '@/lib/secondFactor';
import { useSecondFactorCheck } from './useSecondFactorCheck';

const refused = () =>
  new Response(
    JSON.stringify({
      success: false,
      error: { code: 'AUTH_MFA_REQUIRED', message: 'Enter your code' },
    }),
    { status: 403 }
  );
const allowed = () => new Response(JSON.stringify({ success: true, data: { leads: [] } }));

beforeEach(() => {
  h.aal.mockReset().mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' } });
  h.fetch.mockReset();
  vi.stubGlobal('fetch', h.fetch);
  useSecondFactorNeeded.setState({ needed: false });
});

describe('useSecondFactorCheck', () => {
  it('is needed when the server refuses a session without its code', async () => {
    h.fetch.mockResolvedValue(refused());
    const { result } = renderHook(() => useSecondFactorCheck());
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('shows nothing until the rule is in force', async () => {
    h.fetch.mockResolvedValue(allowed());
    const { result } = renderHook(() => useSecondFactorCheck());
    await waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
    expect(result.current).toBe(false);
  });

  it.each([
    ['no second factor', { currentLevel: 'aal1', nextLevel: 'aal1' }],
    ['the code already entered', { currentLevel: 'aal2', nextLevel: 'aal2' }],
  ])('asks nothing, and clears an old notice, with %s', async (_name, data) => {
    h.aal.mockResolvedValue({ data });
    useSecondFactorNeeded.setState({ needed: true });
    const { result } = renderHook(() => useSecondFactorCheck());
    await waitFor(() => expect(result.current).toBe(false));
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('is needed as soon as a detail is refused, though the caller shows a blank', async () => {
    h.fetch.mockResolvedValue(refused());
    expect((await decryptContactDetails(['c1'])).size).toBe(0);
    expect(useSecondFactorNeeded.getState().needed).toBe(true);
  });
});

it('the notice says nothing is lost and leads to the code', () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route path="/dashboard" element={<SecondFactorNotice />} />
          <Route path="/auth/mfa" element={<p>code page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  expect(screen.getByRole('alert')).toHaveTextContent(/hidden for now.*Nothing is lost/);
  fireEvent.click(screen.getByRole('button', { name: 'Enter your code' }));
  expect(screen.getByText('code page')).toBeInTheDocument();
});
