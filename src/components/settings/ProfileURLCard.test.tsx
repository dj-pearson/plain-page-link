import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const record = vi.fn();
vi.mock('@/lib/activation', () => ({ recordFirstLinkCopied: () => record() }));

import { ProfileURLCard } from './ProfileURLCard';

describe('ProfileURLCard (US-701)', () => {
  it('records the copied link only when the copy worked', async () => {
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error('denied'))
      .mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render(<ProfileURLCard username="dana" />);
    fireEvent.click(screen.getByRole('button', { name: /Copy Link/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r));
    expect(record).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Copy Link/ }));
    await waitFor(() => expect(record).toHaveBeenCalledTimes(1));
    vi.unstubAllGlobals();
  });
});
