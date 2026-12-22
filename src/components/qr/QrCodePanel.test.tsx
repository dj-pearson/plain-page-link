/** US-720: the QR code can be saved as an image big enough to print. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { error } = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error, success: vi.fn() } }));
vi.mock('qrcode.react', () => ({
  QRCodeCanvas: ({ value, size }: { value: string; size: number }) => (
    <canvas data-value={value} width={size} height={size} />
  ),
}));

import PageQrDialog from './PageQrDialog';

afterEach(() => vi.restoreAllMocks());

const open = (isPublished = true) =>
  render(<PageQrDialog username="jane" isPublished={isPublished} onClose={() => undefined} />);

describe('PageQrDialog', () => {
  it('downloads the code for the agent’s page as a PNG', async () => {
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((done) => done(new Blob(['x'], { type: 'image/png' })));
    URL.createObjectURL = vi.fn(() => 'blob:qr');
    URL.revokeObjectURL = vi.fn();
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      saved.push(this.download);
    });

    open();
    const canvas = document.querySelector('canvas')!;
    expect(canvas.dataset.value).toBe(`${window.location.origin}/jane`);
    expect(canvas.width).toBeGreaterThanOrEqual(1000);
    await userEvent.click(screen.getByRole('button', { name: 'Download image' }));
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png');
    expect(saved).toEqual(['jane-qr-code.png']);
  });

  it('says so when the image cannot be made', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(null));
    open();
    await userEvent.click(screen.getByRole('button', { name: 'Download image' }));
    expect(error).toHaveBeenCalled();
  });

  it('warns before printing a code for a page visitors cannot see', () => {
    open(false);
    expect(screen.getByText(/isn’t published yet/)).toBeInTheDocument();
  });
});
