/**
 * US-664: the visitor list and its CSV were formatted by date-fns, which the
 * dialog downloaded for four patterns. What an agent sees and exports stays the
 * same, to the character.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, userEvent } from '@/test/test-utils';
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
      ],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    }),
  };
});

import { OpenHouseVisitorsDialog } from './OpenHouseVisitorsDialog';

describe('OpenHouseVisitorsDialog', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the day and times, and exports the same CSV and file name as before', async () => {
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

    expect(screen.getByText(/Sat, Mar 7, 2026/)).toBeInTheDocument();
    expect(screen.getByText(/2:05 PM/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /csv|export|download/i }));
    expect(fileName).toBe('open-house-visitors-2026-03-07.csv');
    const csv = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob!);
    });
    expect(csv).toContain('2026-03-07 14:05');
    expect(csv).toContain('Yard sign');
  });
});
