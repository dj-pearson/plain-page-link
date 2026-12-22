/**
 * US-664: the visitor list and its CSV were formatted by date-fns, which the
 * dialog downloaded for four patterns. What an agent sees and exports stays the
 * same, to the character.
 */
process.env.TZ = 'UTC';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, renderWithProviders, screen, userEvent } from '@/test/test-utils';
import type { OpenHouse } from '@/hooks/useOpenHouses';

vi.mock('@/hooks/useOpenHouses', async () => {
  const actual =
    await vi.importActual<typeof import('@/hooks/useOpenHouses')>('@/hooks/useOpenHouses');
  return {
    ...actual,
    useOpenHouseVisitors: () => ({
      data: [
        {
          id: 'l-1',
          name: 'Dana Reyes',
          email: 'dana@example.com',
          phone: '5125550142',
          created_at: new Date(2026, 2, 7, 14, 5).toISOString(),
          timeline: 'Soon',
          preapproved: true,
          form_data: { hasAgent: false, heardFrom: 'Yard sign' },
        },
        {
          id: 'l-2',
          name: 'Sam Ortiz',
          email: null,
          phone: null,
          status: 'contacted',
          contacted_at: new Date(2026, 2, 8, 9, 30).toISOString(),
          created_at: new Date(2026, 2, 7, 14, 10).toISOString(),
          form_data: null,
        },
      ],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    }),
  };
});

const zone = vi.hoisted(() => ({ saved: null as string | null }));
vi.mock('@/hooks/useAgentTimeZone', () => ({
  useAgentTimeZone: () => ({ timeZone: zone.saved }),
}));

const recordContact = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useLeadContactAction', () => ({ useLeadContactAction: () => recordContact }));

import { OpenHouseVisitorsDialog } from './OpenHouseVisitorsDialog';

describe('OpenHouseVisitorsDialog', () => {
  afterEach(() => {
    zone.saved = null;
    vi.restoreAllMocks();
  });

  // Kiritimati is 14 hours ahead of UTC: Mar 7 at 13:00 UTC is the 8th there.
  it.each([
    [null, 'Sat, Mar 7, 2026', '2:05 PM', '2026-03-07 14:05', '2026-03-07'],
    ['Pacific/Kiritimati', 'Sun, Mar 8, 2026', '4:05 AM', '2026-03-08 04:05', '2026-03-08'],
  ])('shows and exports the times in the saved zone (%s)', async (saved, day, time, row, file) => {
    zone.saved = saved;
    let blob: Blob | undefined;
    let fileName = '';
    URL.createObjectURL = vi.fn((b: Blob | MediaSource) => {
      blob = b as Blob;
      return 'blob:x';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      fileName = this.download;
    });
    const openHouse = {
      id: 'o-1',
      starts_at: new Date(2026, 2, 7, 13, 0).toISOString(),
      listings: null,
    } as unknown as OpenHouse;
    renderWithProviders(<OpenHouseVisitorsDialog openHouse={openHouse} onOpenChange={vi.fn()} />);

    expect(screen.getByText(new RegExp(day))).toBeInTheDocument();
    expect(screen.getByText(time)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /csv|export|download/i }));
    expect(fileName).toBe(`open-house-visitors-${file}.csv`);
    const csv = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob!);
    });
    expect(csv).toContain(row);
    expect(csv).toContain('Yard sign');
  });

  it('logs a call, text or email to a visitor, and says who has been contacted (US-716)', () => {
    const openHouse = { id: 'o-1', starts_at: new Date(2026, 2, 7).toISOString(), listings: null };
    renderWithProviders(
      <OpenHouseVisitorsDialog
        openHouse={openHouse as unknown as OpenHouse}
        onOpenChange={vi.fn()}
      />
    );
    const text = screen.getByRole('link', { name: 'Text' });
    expect(text).toHaveAttribute('href', 'sms:5125550142');
    fireEvent.click(text);
    fireEvent.click(screen.getByRole('link', { name: '5125550142' }));
    fireEvent.click(screen.getByRole('link', { name: 'dana@example.com' }));
    expect(recordContact.mock.calls.map(([lead, channel]) => [lead.id, channel])).toEqual([
      ['l-1', 'sms'],
      ['l-1', 'call'],
      ['l-1', 'email'],
    ]);
    expect(screen.getByText('Not contacted yet')).toBeInTheDocument();
    expect(screen.getByText('Contacted Mar 8, 9:30 AM')).toBeInTheDocument();
  });
});
