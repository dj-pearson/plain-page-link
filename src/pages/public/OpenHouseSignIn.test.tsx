/**
 * The open house sign-in kiosk.
 *
 * What matters on a tablet at the door: the right payload reaches submit-lead
 * (lead fields, the preapproved yes/no/not-yet mapping, hasAgent), and the
 * thank-you clears itself so the next visitor never sees the previous one's
 * details.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';

const OPEN_HOUSE_ID = '22222222-2222-2222-2222-222222222222';
const AGENT_ID = '11111111-1111-1111-1111-111111111111';

const submitMock = vi.fn();
let hookResult: {
  data: Record<string, unknown> | 'ended' | null;
  isLoading: boolean;
  isError: boolean;
};

vi.mock('@/config/email-consent', () => ({ ASK_VISITORS_FOR_EMAIL_CONSENT: true }));
vi.mock('@/hooks/useOpenHouses', () => ({
  usePublicOpenHouse: () => hookResult,
  submitOpenHouseSignIn: (...args: unknown[]) => submitMock(...args),
  formatOpenHouseAddress: (l: {
    address: string;
    city: string;
    state?: string | null;
    zip_code?: string | null;
  }) =>
    [l.address, l.city, [l.state, l.zip_code].filter(Boolean).join(' ')].filter(Boolean).join(', '),
}));

const holdMock = vi.fn();
let waiting = 0;
vi.mock('@/hooks/useAgentLook', () => ({ useAgentLook: vi.fn() }));
vi.mock('@/hooks/useHeldSignIns', () => ({
  useHeldSignIns: () => ({ waiting, lost: 0, hold: holdMock, clearLost: vi.fn() }),
}));

// The tablet's own zone (US-669): left on Denver, an hour behind the agent.
let deviceZone: string | null = 'America/Denver';
vi.mock('@/lib/timeZone', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/timeZone')>()),
  detectBrowserTimeZone: () => deviceZone,
}));

import OpenHouseSignIn from './OpenHouseSignIn';
import { OPEN_HOUSE_ENDED_MESSAGE } from '../../../supabase/functions/_shared/open-house-sign-in';

const openHouseRow = {
  id: OPEN_HOUSE_ID,
  user_id: AGENT_ID,
  listing_id: '33333333-3333-3333-3333-333333333333',
  starts_at: '2026-10-03T18:00:00.000Z',
  ends_at: '2026-10-03T20:00:00.000Z',
  public_notes: 'Street parking only. Cookies in the kitchen.',
  address: '12 Elm St',
  city: 'Springfield',
  state: 'IL',
  zip_code: '62701',
  price: '450000',
  beds: 3,
  baths: 2,
  sqft: 1850,
  image: null,
  photos: ['https://example.com/front.jpg'],
  agent_username: 'janedoe',
  agent_full_name: 'Jane Doe',
  agent_avatar_url: null,
  agent_title: 'Realtor',
  agent_brokerage_name: 'Acme Realty',
};

const renderPage = () =>
  render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[`/open-house/${OPEN_HOUSE_ID}`]}>
        <Routes>
          <Route path="/open-house/:openHouseId" element={<OpenHouseSignIn />} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>
  );

const fillRequired = (name = 'Dana Rivers', email = 'dana@example.com') => {
  fireEvent.change(screen.getByLabelText(/^name/i), { target: { value: name } });
  fireEvent.change(screen.getByLabelText(/^email/i), { target: { value: email } });
};

describe('OpenHouseSignIn', () => {
  beforeEach(() => {
    // An hour into the open house: the page stops taking names 12h after it.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-03T19:00:00Z') });
    submitMock.mockReset();
    submitMock.mockResolvedValue(undefined);
    holdMock.mockReset().mockResolvedValue(undefined);
    waiting = 0;
    hookResult = { data: openHouseRow, isLoading: false, isError: false };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the home being toured and who is hosting', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: '12 Elm St' })).toBeInTheDocument();
    expect(screen.getByText('Springfield, IL 62701')).toBeInTheDocument();
    expect(screen.getByText('$450,000')).toBeInTheDocument();
    expect(screen.getByText(/street parking only/i)).toBeInTheDocument();
    expect(screen.getByText('Jane Doe')).toBeInTheDocument();
    expect(screen.getByText(/Jane Doe may contact you/)).toBeInTheDocument();
  });

  // US-669: 18:00Z on Oct 3 is 1 PM at a Chicago property, noon in Denver.
  it("shows the window in the agent's zone, not the tablet's", () => {
    deviceZone = 'America/Denver';
    hookResult = {
      data: { ...openHouseRow, time_zone: 'America/Chicago' },
      isLoading: false,
      isError: false,
    };
    renderPage();
    expect(screen.getByText(/Saturday, October 3.* · 1:00–3:00 PM CDT$/)).toBeInTheDocument();
  });

  it('shows no zone name on a tablet already in the agent zone', () => {
    deviceZone = 'America/Chicago';
    hookResult = {
      data: { ...openHouseRow, time_zone: 'America/Chicago' },
      isLoading: false,
      isError: false,
    };
    renderPage();
    expect(screen.getByText(/Saturday, October 3.* · 1:00–3:00 PM$/)).toBeInTheDocument();
  });

  it('sends the lead fields, the pre-approval mapping and hasAgent', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText(/^name/i), 'Dana Rivers');
    await user.type(screen.getByLabelText(/^email/i), 'dana@example.com');
    await user.type(screen.getByLabelText(/^phone/i), '555-123-4567');
    await user.click(
      within(screen.getByRole('group', { name: /working with an agent/i })).getByRole('button', {
        name: 'No',
      })
    );
    await user.click(
      within(screen.getByRole('group', { name: /pre-approved/i })).getByRole('button', {
        name: 'Yes',
      })
    );
    await user.selectOptions(screen.getByLabelText(/hoping to move/i), '0-3 months');
    await user.selectOptions(screen.getByLabelText(/how did you hear/i), 'Sign');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => expect(submitMock).toHaveBeenCalledTimes(1));
    expect(submitMock).toHaveBeenCalledWith(
      {
        agentId: AGENT_ID,
        openHouseId: OPEN_HOUSE_ID,
        name: 'Dana Rivers',
        email: 'dana@example.com',
        phone: '555-123-4567',
        hasAgent: false,
        preapproved: true,
        timeline: '0-3 months',
        heardFrom: 'Sign',
        // US-220: an empty honeypot and the time the form was open.
        spam: { _hp: '', _elapsed_ms: expect.any(Number) },
      },
      { submissionId: expect.any(String) }
    );
  });

  it('maps "Not yet" to preapproved false and leaves unanswered questions out', async () => {
    const user = userEvent.setup();
    renderPage();

    fillRequired();
    await user.click(
      within(screen.getByRole('group', { name: /pre-approved/i })).getByRole('button', {
        name: 'Not yet',
      })
    );
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => expect(submitMock).toHaveBeenCalledTimes(1));
    const payload = submitMock.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.preapproved).toBe(false);
    expect(payload.hasAgent).toBeUndefined();
    expect(payload.phone).toBeUndefined();
    expect(payload.timeline).toBeUndefined();
  });

  it('does not submit without a name and a valid email', async () => {
    const user = userEvent.setup();
    renderPage();

    fillRequired('', 'not-an-email');
    await user.click(screen.getByRole('button', { name: /^sign in$/i }));

    expect(await screen.findByText(/please enter your name/i)).toBeInTheDocument();
    expect(screen.getByText(/valid email/i)).toBeInTheDocument();
    expect(submitMock).not.toHaveBeenCalled();
  });

  it('thanks the visitor, then clears itself for the next one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderPage();

    fillRequired();
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    expect(await screen.findByText(/thanks for visiting, dana/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^email/i)).toBeNull();

    act(() => {
      vi.advanceTimersByTime(8000);
    });

    expect(screen.queryByText(/thanks for visiting/i)).toBeNull();
    expect(screen.getByLabelText(/^name/i)).toHaveValue('');
    expect(screen.getByLabelText(/^email/i)).toHaveValue('');
  });

  it('"Next visitor" resets immediately', async () => {
    renderPage();
    fillRequired();
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    fireEvent.click(await screen.findByRole('button', { name: /next visitor/i }));
    expect(screen.getByLabelText(/^name/i)).toHaveValue('');
  });

  it('records marketing agreement only when ticked, and unticks it for the next visitor (US-703)', async () => {
    submitMock.mockResolvedValue(undefined);
    renderPage();
    const user = userEvent.setup();
    const box = () => screen.getByRole('checkbox', { name: /^Jane Doe may email me/ });
    expect(box()).not.toBeChecked();
    await user.type(screen.getByLabelText(/^Name/), 'Pat Lee');
    await user.type(screen.getByLabelText(/^Email/), 'pat@example.com');
    await user.click(box());
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await user.click(await screen.findByRole('button', { name: 'Next visitor' }));
    expect(submitMock.mock.calls[0][0].emailConsent).toMatchObject({ form: 'open_house' });

    expect(box()).not.toBeChecked();
    await user.type(screen.getByLabelText(/^Name/), 'Sam Roe');
    await user.type(screen.getByLabelText(/^Email/), 'sam@example.com');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(submitMock).toHaveBeenCalledTimes(2));
    expect(submitMock.mock.calls[1][0].emailConsent).toBeUndefined();
  });

  it('asks the visitor to wait when rate limited', async () => {
    submitMock.mockRejectedValue(new Error('Too many requests'));
    renderPage();
    fillRequired();
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/please wait a moment/i);
    // The typed details stay so the visitor can simply try again.
    expect(screen.getByLabelText(/^email/i)).toHaveValue('dana@example.com');
  });

  it('says so when the open house is not taking sign-ins', () => {
    hookResult = { data: null, isLoading: false, isError: false };
    renderPage();
    expect(
      screen.getByRole('heading', { name: /this open house isn.t taking sign-ins/i })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/^email/i)).toBeNull();
  });

  // US-661
  it('says the open house has ended when the link is old', () => {
    hookResult = { data: 'ended', isLoading: false, isError: false };
    renderPage();
    expect(screen.getByRole('heading', { name: 'This open house has ended' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^email/i)).toBeNull();
  });

  it('stops taking names on a tablet left open twelve hours past the end', () => {
    vi.useFakeTimers({ now: new Date('2026-10-04T07:59:00Z') });
    renderPage();
    expect(screen.getByLabelText(/^email/i)).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByRole('heading', { name: 'This open house has ended' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^email/i)).toBeNull();
  });

  it('believes submit-lead when it says the open house has ended', async () => {
    submitMock.mockRejectedValue(new Error(OPEN_HOUSE_ENDED_MESSAGE));
    renderPage();
    fillRequired();
    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));
    expect(
      await screen.findByRole('heading', { name: 'This open house has ended' })
    ).toBeInTheDocument();
  });

  describe('without a signal (US-719)', () => {
    const signIn = () => fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    it('keeps the sign-in on the device, thanks the visitor and clears the form', async () => {
      submitMock.mockRejectedValue(new TypeError('Failed to fetch'));
      renderPage();
      fillRequired();
      signIn();
      fireEvent.click(await screen.findByRole('button', { name: /next visitor/i }));

      expect(holdMock).toHaveBeenCalledTimes(1);
      const held = holdMock.mock.calls[0][0];
      expect(held.signIn).toEqual(submitMock.mock.calls[0][0]);
      // The same id as the attempt that got no answer: it may have arrived.
      expect(held.id).toBe(submitMock.mock.calls[0][1].submissionId);
      expect(held.takenAt).toBe(Date.now());
      expect(screen.getByLabelText(/^email/i)).toHaveValue('');
    });

    it('never keeps one that was refused, and sends a second try under the same id', async () => {
      submitMock.mockRejectedValue(new Error('Something else'));
      renderPage();
      fillRequired();
      signIn();
      await screen.findByRole('alert');
      signIn();
      await waitFor(() => expect(submitMock).toHaveBeenCalledTimes(2));
      expect(holdMock).not.toHaveBeenCalled();
      const [first, second] = submitMock.mock.calls.map((c) => c[1].submissionId);
      expect(second).toBe(first);

      // Different details are a different sign-in.
      await waitFor(() => expect(screen.getByRole('button', { name: /^sign in$/i })).toBeEnabled());
      fillRequired('Dana Rivers', 'dana@example.org');
      signIn();
      await waitFor(() => expect(submitMock).toHaveBeenCalledTimes(3));
      expect(submitMock.mock.calls[2][1].submissionId).not.toBe(first);
    });

    it('says so when the device cannot keep it, and leaves the details in place', async () => {
      submitMock.mockRejectedValue(new TypeError('Failed to fetch'));
      holdMock.mockRejectedValue(new Error('no storage'));
      renderPage();
      fillRequired();
      signIn();
      expect(await screen.findByRole('alert')).toHaveTextContent(/let the agent know/i);
      expect(screen.getByLabelText(/^email/i)).toHaveValue('dana@example.com');
    });

    it('refuses a phone number submit-lead would refuse later, when the visitor is gone', () => {
      renderPage();
      fillRequired();
      fireEvent.change(screen.getByLabelText(/^phone/i), { target: { value: '12' } });
      signIn();
      expect(screen.getByText(/valid phone number/i)).toBeInTheDocument();
      expect(submitMock).not.toHaveBeenCalled();
    });

    it('shows how many are waiting, on the ended page too', () => {
      waiting = 2;
      const { unmount } = renderPage();
      expect(screen.getByText(/^2 sign-ins are waiting for a connection/)).toBeInTheDocument();
      unmount();
      waiting = 1;
      hookResult = { data: 'ended', isLoading: false, isError: false };
      renderPage();
      expect(screen.getByText(/^1 sign-in is waiting/)).toBeInTheDocument();
    });
  });
});
