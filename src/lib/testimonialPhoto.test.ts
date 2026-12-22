/** US-721: where a client's photo is kept, and what is refused. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { from, upload, remove } = vi.hoisted(() => ({
  from: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { storage: { from } } }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn() } }));

import { removeTestimonialPhoto, uploadTestimonialPhoto } from './testimonialPhoto';

const jpeg = (bytes = [0xff, 0xd8, 0xff, 0xe0]) =>
  new File([new Uint8Array(bytes)], 'Sam and Lee.JPG', { type: 'image/jpeg' });
const url = (path: string) => `https://x.test/storage/v1/object/public/listing-photos/${path}`;

// jsdom's Blob has no arrayBuffer().
Blob.prototype.arrayBuffer ??= function (this: Blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(this);
  });
};

beforeEach(() => {
  upload.mockReset().mockResolvedValue({ error: null });
  remove.mockReset().mockResolvedValue({ error: null });
  from.mockReset().mockReturnValue({
    upload,
    remove,
    getPublicUrl: (path: string) => ({ data: { publicUrl: url(path) } }),
  });
});

describe('uploadTestimonialPhoto', () => {
  it('stores it in the agent’s own folder under a name that says nothing', async () => {
    const stored = await uploadTestimonialPhoto('u-1', jpeg());
    expect(from).toHaveBeenCalledWith('listing-photos');
    const [path, , options] = upload.mock.calls[0];
    expect(path).toMatch(/^u-1\/testimonials\/[0-9a-f-]{36}\.jpeg$/);
    expect(options.contentType).toBe('image/jpeg');
    expect(stored).toBe(url(path));
  });

  it('refuses a file that is not the image it claims to be, and reports a failed upload', async () => {
    await expect(uploadTestimonialPhoto('u-1', jpeg([1, 2, 3, 4]))).rejects.toThrow(/don't match/);
    expect(upload).not.toHaveBeenCalled();
    upload.mockResolvedValue({ error: new Error('storage down') });
    await expect(uploadTestimonialPhoto('u-1', jpeg())).rejects.toThrow('storage down');
  });
});

describe('removeTestimonialPhoto', () => {
  it('removes only the agent’s own testimonial photos, and never throws', async () => {
    for (const other of [
      null,
      'https://elsewhere.test/pat.jpg',
      url('u-2/testimonials/a.jpg'),
      url('u-1/listing/a.jpg'),
      url('u-1/testimonials/../a.jpg'),
    ]) {
      await removeTestimonialPhoto('u-1', other);
    }
    expect(remove).not.toHaveBeenCalled();
    remove.mockResolvedValue({ error: new Error('no') });
    await removeTestimonialPhoto('u-1', url('u-1/testimonials/a.jpg'));
    expect(remove).toHaveBeenCalledWith(['u-1/testimonials/a.jpg']);
  });
});
