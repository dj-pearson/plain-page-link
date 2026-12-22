/** US-703: what an agent sees and can record about one client's consent. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';
import { AGENT_CONSENT_WORDING } from '../../../supabase/functions/_shared/email-consent';

const call = vi.fn();
vi.mock('@/lib/edgeFunctions', async (original) => ({
  ...(await original<typeof import('@/lib/edgeFunctions')>()),
  callEdgeFunction: (...args: unknown[]) => call(...args),
}));

import { MarketingEmailConsent } from './MarketingEmailConsent';

beforeEach(() => {
  call.mockReset();
});

describe('MarketingEmailConsent', () => {
  it('records agreement only with how, when and the statement ticked', async () => {
    const user = userEvent.setup();
    call.mockResolvedValueOnce({ state: 'none' });
    renderWithProviders(<MarketingEmailConsent contactId="c-1" />);
    await user.click(await screen.findByRole('button', { name: 'Record their agreement' }));
    // The function answers nobody without a sign-in.
    expect(call).toHaveBeenLastCalledWith('client-consent', {
      auth: true,
      body: { action: 'status', contact_id: 'c-1' },
    });

    const statement = screen.getByRole('checkbox', { name: AGENT_CONSENT_WORDING });
    expect(statement).not.toBeChecked();
    await user.selectOptions(screen.getByLabelText('How did they agree?'), 'in_person');
    await user.type(screen.getByLabelText('When?'), '2026-01-05');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Tick the statement');
    expect(call).toHaveBeenCalledTimes(1);

    call.mockResolvedValueOnce({
      state: 'agreed',
      consent: { source: 'agent', origin: 'in_person', agreed_at: '2026-01-05T00:00:00+00:00' },
    });
    await user.click(statement);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Agreed on Jan 5, 2026, in person. You recorded this.')
    ).toBeInTheDocument();
    expect(call).toHaveBeenLastCalledWith('client-consent', {
      auth: true,
      body: {
        action: 'record',
        contact_id: 'c-1',
        method: 'in_person',
        agreed_on: '2026-01-05',
        confirmed: true,
        statement: AGENT_CONSENT_WORDING,
      },
    });
  });

  it('asks before stopping, and offers nothing once the client has unsubscribed', async () => {
    const user = userEvent.setup();
    call.mockResolvedValueOnce({ state: 'none' });
    renderWithProviders(<MarketingEmailConsent contactId="c-1" />);
    await user.click(await screen.findByRole('button', { name: 'They asked me to stop' }));
    expect(call).toHaveBeenCalledTimes(1);
    call.mockResolvedValueOnce({ state: 'unsubscribed', since: '2026-02-01T12:00:00Z' });
    await user.click(screen.getByRole('button', { name: 'Stop marketing email' }));
    expect(await screen.findByText(/^Unsubscribed on Feb 1, 2026/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says so when the status cannot be read, instead of "no agreement"', async () => {
    call.mockRejectedValue(new Error('down'));
    renderWithProviders(<MarketingEmailConsent contactId="c-1" />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/could not check/));
    expect(screen.queryByText(/No agreement on record/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Record/ })).not.toBeInTheDocument();
  });
});
