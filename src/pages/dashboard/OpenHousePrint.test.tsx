/** US-720: the printable flyer and sign for an open house. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { fireEvent, waitFor, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const h = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  profile: {} as Record<string, unknown>,
}));
vi.mock('@/hooks/usePrintableOpenHouse', async () => ({
  ...(await vi.importActual<object>('@/hooks/usePrintableOpenHouse')),
  usePrintableOpenHouse: () => ({ data: h.row, isLoading: false, isError: false }),
}));
vi.mock('@/hooks/useProfile', () => ({
  useProfile: () => ({ profile: h.profile, isLoading: false }),
}));
vi.mock('@/hooks/useAgentTimeZone', () => ({
  useAgentTimeZone: () => ({ timeZone: 'America/Chicago', detected: 'UTC', isLoading: false }),
}));
vi.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value }: { value: string }) => <svg data-qr={value} />,
}));

import { PRINTABLE_OPEN_HOUSE_COLUMNS } from '@/hooks/usePrintableOpenHouse';
import OpenHousePrint from './OpenHousePrint';

const show = (search = '') =>
  render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[`/dashboard/open-houses/oh-1/print${search}`]}>
        <Routes>
          <Route path="/dashboard/open-houses/:openHouseId/print" element={<OpenHousePrint />} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>
  );
const sheet = () => within(screen.getByRole('article'));
const qr = () => document.querySelector('[data-qr]')?.getAttribute('data-qr');

beforeEach(() => {
  h.row = {
    id: 'oh-1',
    starts_at: '2030-11-16T19:00:00Z',
    ends_at: '2030-11-16T21:00:00Z',
    status: 'scheduled',
    public_notes: 'Park on Elm Street',
    // The query never asks for this; the page must not show it if it did.
    private_notes: 'Lockbox 4471',
    listings: {
      id: 'l-1',
      address: '1 First St',
      city: 'Austin',
      state: 'TX',
      zip_code: '78701',
      price: '450000',
      status: 'active',
      bedrooms: 3,
      bathrooms: 2.5,
      square_feet: 1850,
      image: null,
      photos: [],
    },
  };
  h.profile = {
    username: 'jane',
    full_name: 'Jane Agent',
    title: 'REALTOR',
    brokerage_name: 'Lone Star Realty',
    license_number: '123456',
    license_state: 'TX',
    phone: '512-555-0100',
    is_published: true,
  };
});

describe('open house print page', () => {
  it('puts the home, the time where it is, and the required agent details on the flyer', () => {
    show();
    const s = sheet();
    expect(s.getByText('1 First St')).toBeInTheDocument();
    expect(s.getByText('$450,000')).toBeInTheDocument();
    expect(s.getByText(/3 beds, 2.5 baths, 1,850 sq ft/)).toBeInTheDocument();
    expect(s.getByText(/1:00–3:00 PM/)).toBeInTheDocument();
    expect(s.getByText('Park on Elm Street')).toBeInTheDocument();
    expect(s.getByText('Jane Agent')).toBeInTheDocument();
    expect(s.getByText(/Lone Star Realty/)).toBeInTheDocument();
    expect(s.getByText('License #123456 (TX)')).toBeInTheDocument();
    expect(s.getByRole('img', { name: 'Equal Housing Opportunity' })).toBeInTheDocument();
    expect(qr()).toBe(`${window.location.origin}/jane/listing/l-1`);
  });

  it('puts the sign-in link and the same agent details on the sign', () => {
    show('?sheet=sign');
    const s = sheet();
    expect(s.getByText('Scan to sign in')).toBeInTheDocument();
    expect(s.getByText('Jane Agent')).toBeInTheDocument();
    expect(s.getByText(/Lone Star Realty/)).toBeInTheDocument();
    expect(s.getByText('License #123456 (TX)')).toBeInTheDocument();
    expect(s.getByRole('img', { name: 'Equal Housing Opportunity' })).toBeInTheDocument();
    expect(qr()).toBe(`${window.location.origin}/open-house/oh-1`);
  });

  it.each(['', '?sheet=sign'])('never shows the private notes (%s)', (search) => {
    show(search);
    expect(document.body.textContent).not.toContain('4471');
    expect(PRINTABLE_OPEN_HOUSE_COLUMNS).not.toContain('private_notes');
    expect(PRINTABLE_OPEN_HOUSE_COLUMNS).not.toContain('*');
  });

  it('says which required detail is missing from the profile', () => {
    h.profile = { ...h.profile, license_number: null };
    show();
    expect(screen.getByText(/Your profile has no license number/)).toBeInTheDocument();
  });

  it('prints from the button, once the Equal Housing logo has loaded (US-746)', async () => {
    window.print = vi.fn();
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Print flyer' }));
    expect(window.print).not.toHaveBeenCalled();
    const mark = sheet().getByRole('img', { name: 'Equal Housing Opportunity' });
    // A lazy picture can be missing from the paper.
    expect(mark).toHaveAttribute('loading', 'eager');
    fireEvent.load(mark);
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
  });

  it('will not print one that was cancelled', () => {
    h.row = { ...h.row, status: 'cancelled' };
    show();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    expect(screen.getByText('This open house was cancelled')).toBeInTheDocument();
  });
});
