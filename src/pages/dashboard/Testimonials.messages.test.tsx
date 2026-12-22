/** US-743: the page and its hook each said a review was added or deleted. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';
import { createQueryBuilder } from '@/test/mocks/supabase';

const { toast, answer } = vi.hoisted(() => ({
  toast: vi.fn(),
  answer: { error: null as { message: string } | null },
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/integrations/supabase/client', () => {
  const row = {
    id: 't-1',
    client_name: 'Pat Client',
    client_title: null,
    client_photo: null,
    review: 'Great agent, sold in a week',
    rating: 5,
    property_type: 'Condo',
    is_published: true,
  };
  return {
    supabase: {
      from: () => {
        const reads = createQueryBuilder({ data: [row], error: null });
        const writes = createQueryBuilder({ data: row, error: answer.error });
        reads.insert = () => writes;
        reads.delete = () => writes;
        return reads;
      },
    },
  };
});
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'u-1' } }),
}));
vi.mock('@/components/PlanLimitNotice', () => ({ PlanLimitNotice: () => null }));
vi.mock('@/hooks/useSubscriptionLimits', () => ({
  useSubscriptionLimits: () => ({ subscription: null, canAdd: () => true }),
}));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ profile: null }) }));

import Testimonials from './Testimonials';

beforeEach(() => {
  toast.mockClear();
  answer.error = null;
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

const remove = async () => {
  renderWithProviders(<Testimonials />);
  await userEvent.click(await screen.findByRole('button', { name: 'Delete testimonial' }));
  await waitFor(() => expect(toast).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 0));
};

describe('what the Testimonials page says', () => {
  it('says once that a review was added', async () => {
    renderWithProviders(<Testimonials />);
    await userEvent.click(screen.getByRole('button', { name: 'Add Testimonial' }));
    await userEvent.type(await screen.findByLabelText('Client Name *'), 'Pat Client');
    await userEvent.type(screen.getByLabelText('Property Type *'), 'Condo');
    await userEvent.type(screen.getByLabelText('Testimonial Text *'), 'Great agent, sold quickly');
    await userEvent.click(screen.getByRole('button', { name: 'Add Testimonial' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(toast.mock.calls.map(([t]) => t.title)).toEqual(['Testimonial Added']);
  });

  it('says once that a review was deleted', async () => {
    await remove();
    expect(toast.mock.calls.map(([t]) => t.title)).toEqual(['Testimonial Deleted']);
  });

  it('says once that a review was not deleted', async () => {
    answer.error = { message: 'down' };
    await remove();
    expect(toast.mock.calls.map(([t]) => t.title)).toEqual(['Failed to Delete Testimonial']);
  });
});
