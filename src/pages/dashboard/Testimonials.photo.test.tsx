/**
 * US-721: a client's photo chosen in the form is stored and saved with the
 * testimonial; the edit form can change it and Featured; no number is shown twice.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';
import type { Testimonial } from '@/hooks/useTestimonials';

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  update: vi.fn(),
  del: vi.fn(),
  uploadPhoto: vi.fn(),
  removePhoto: vi.fn(),
  rows: [] as unknown[],
}));

vi.mock('@/lib/testimonialPhoto', async () => ({
  ...(await vi.importActual<typeof import('@/lib/testimonialPhoto')>('@/lib/testimonialPhoto')),
  uploadTestimonialPhoto: mocks.uploadPhoto,
  removeTestimonialPhoto: mocks.removePhoto,
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'u-1' } }),
}));
vi.mock('@/components/PlanLimitNotice', () => ({ PlanLimitNotice: () => null }));
vi.mock('@/hooks/useSubscriptionLimits', () => ({
  useSubscriptionLimits: () => ({ subscription: null, canAdd: () => true }),
}));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ profile: null }) }));
vi.mock('@/hooks/useTestimonials', () => ({
  useTestimonials: () => ({
    testimonials: mocks.rows,
    isError: false,
    refetch: vi.fn(),
    addTestimonial: { mutateAsync: mocks.add },
    updateTestimonial: { mutateAsync: mocks.update },
    deleteTestimonial: { mutateAsync: mocks.del },
    setTestimonialPublished: { mutate: vi.fn(), isPending: false },
  }),
}));

import Testimonials from './Testimonials';

const row = {
  id: 't-1',
  client_name: 'Pat Client',
  client_title: null,
  client_photo: 'https://x.test/old.jpg',
  review: 'Great agent, sold in a week',
  rating: 5,
  property_type: 'Condo',
  transaction_type: null,
  is_featured: false,
  is_published: true,
} as unknown as Testimonial;

const photo = () =>
  new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'pat.jpg', { type: 'image/jpeg' });

URL.createObjectURL ??= () => 'blob:preview';
URL.revokeObjectURL ??= () => undefined;

// jsdom's Blob has no arrayBuffer().
Blob.prototype.arrayBuffer ??= function (this: Blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(this);
  });
};

beforeEach(() => {
  mocks.rows = [];
  mocks.add.mockReset().mockResolvedValue({});
  mocks.update.mockReset().mockResolvedValue({});
  mocks.del.mockReset().mockResolvedValue(undefined);
  mocks.uploadPhoto.mockReset().mockResolvedValue('https://x.test/new.jpg');
  mocks.removePhoto.mockReset().mockResolvedValue(undefined);
});

async function fillAddForm() {
  const user = userEvent.setup();
  renderWithProviders(<Testimonials />);
  await user.click(screen.getByRole('button', { name: 'Add Testimonial' }));
  await user.type(await screen.findByLabelText('Client Name *'), 'Pat Client');
  await user.type(screen.getByLabelText('Property Type *'), 'Condo');
  await user.type(screen.getByLabelText('Testimonial Text *'), 'Great agent, sold in a week');
  await user.upload(screen.getByLabelText('Client photo'), photo());
  await screen.findByAltText('Client');
  // The dialog's own button; the page's is hidden behind it.
  await user.click(screen.getByRole('button', { name: 'Add Testimonial' }));
  return user;
}

const openEdit = async () => {
  mocks.rows = [row];
  const user = userEvent.setup();
  renderWithProviders(<Testimonials />);
  await user.click(screen.getByRole('button', { name: 'Edit testimonial' }));
  await screen.findByRole('dialog', { name: 'Edit Testimonial' });
  return user;
};

describe('adding a testimonial', () => {
  it('stores the photo and saves its address', async () => {
    await fillAddForm();
    await waitFor(() =>
      expect(mocks.add).toHaveBeenCalledWith(
        expect.objectContaining({ client_photo: 'https://x.test/new.jpg' })
      )
    );
    expect(mocks.uploadPhoto).toHaveBeenCalledWith('u-1', expect.any(File));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('saves nothing, and keeps what was typed, when the photo cannot be stored', async () => {
    mocks.uploadPhoto.mockRejectedValue(new Error('storage down'));
    await fillAddForm();
    expect(await screen.findByText(/Failed to add testimonial/)).toBeInTheDocument();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Client Name *')).toHaveValue('Pat Client');
  });

  it('does not leave the photo behind when the testimonial is refused', async () => {
    mocks.add.mockRejectedValue(new Error('plan limit'));
    await fillAddForm();
    await waitFor(() =>
      expect(mocks.removePhoto).toHaveBeenCalledWith('u-1', 'https://x.test/new.jpg')
    );
    expect(screen.getByLabelText('Client Name *')).toHaveValue('Pat Client');
  });
});

describe('a saved testimonial', () => {
  it('can be featured from Edit, keeping its photo', async () => {
    const user = await openEdit();
    await user.click(screen.getByLabelText('Feature this testimonial on my profile'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({ is_featured: true, client_photo: 'https://x.test/old.jpg' })
      )
    );
    expect(mocks.removePhoto).not.toHaveBeenCalled();
  });

  it('can lose its photo, which is then deleted', async () => {
    const user = await openEdit();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(mocks.removePhoto).toHaveBeenCalledWith('u-1', 'https://x.test/old.jpg')
    );
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ client_photo: null }));
  });

  it('is counted once', () => {
    mocks.rows = [row];
    renderWithProviders(<Testimonials />);
    expect(screen.getAllByText('Total Reviews')).toHaveLength(1);
  });
});
