/**
 * US-724: linking a client to the client who referred them, showing both
 * directions, and carrying on as before while the database lacks the column.
 */
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';
import type { Contact } from '@/hooks/useContacts';

const h = vi.hoisted(() => ({
  hasColumn: true,
  referred: [] as unknown[],
  row: {} as Record<string, unknown>,
  update: { mutateAsync: vi.fn(), isPending: false },
  create: { mutateAsync: vi.fn(), isPending: false },
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => ({
      select: (columns: string) => {
        const refused =
          table === 'contacts' && columns.includes('referred_by_contact_id') && !h.hasColumn;
        const answer = (data: unknown) =>
          refused ? { data: null, error: { code: '42703' } } : { data, error: null };
        const chain: Record<string, unknown> = {
          limit: async () => answer([]),
          maybeSingle: async () => answer(h.row),
          then: (done: (v: unknown) => void) =>
            done(h.hasColumn ? answer(h.referred) : { data: null, error: { code: '42703' } }),
        };
        for (const step of ['eq', 'order']) chain[step] = () => chain;
        return chain;
      },
    }),
  },
  supabaseConfig: { functionsUrl: '' },
}));
vi.mock('@/stores/useAuthStore', () => {
  const state = { user: { id: 'u-1' } };
  return { useAuthStore: (pick?: (s: typeof state) => unknown) => (pick ? pick(state) : state) };
});
vi.mock('@/lib/pii', () => ({
  decryptContactDetails: async () => new Map(),
  findContactsMatchingDetails: async () => [],
}));
vi.mock('@/hooks/usePlanUsage', () => ({ usePlanUsage: () => ({ planName: 'Free' }) }));
vi.mock('@/hooks/useTouchDefaults', () => ({
  useTouchDefaults: () => ({ defaults: undefined, isUnavailable: true }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/hooks/useContacts', async (original) => ({
  ...(await original<typeof import('@/hooks/useContacts')>()),
  useContacts: () => ({
    contacts: [
      { id: 'c-1', first_name: 'Dana', last_name: 'Lee', city: null },
      { id: 'c-2', first_name: 'Ann', last_name: 'Diaz', city: null },
      { id: 'c-3', first_name: 'Bob', last_name: 'Ortiz', city: null },
    ],
    isLoading: false,
    error: null,
    createContact: h.create,
    updateContact: h.update,
  }),
}));

import { useContact } from '@/hooks/useContacts';
import { ContactFormDialog } from './ContactFormDialog';
import { ReferredBy, ReferredClients } from './Referrals';

const contact = (over: Partial<Contact> = {}) =>
  ({
    id: 'c-1',
    first_name: 'Dana',
    last_name: 'Lee',
    relationship: 'past_client',
    household: [],
    interests: [],
    tags: [],
    referred_by: 'Ann from church',
    referred_by_contact_id: null,
    ...over,
  }) as unknown as Contact;
const form = (over?: Partial<Contact>) =>
  renderWithProviders(<ContactFormDialog open onOpenChange={vi.fn()} contact={contact(over)} />);
const click = async (name: string | RegExp) =>
  userEvent.click(await screen.findByRole('button', { name }));
const saved = async () => {
  await click('Save changes');
  await waitFor(() => expect(h.update.mutateAsync).toHaveBeenCalled());
  return h.update.mutateAsync.mock.calls[0][0].input;
};

beforeEach(() => {
  h.hasColumn = true;
  h.referred = [];
  h.row = { id: 'c-1', first_name: 'Dana', household: [], referred_by_contact_id: 'c-2' };
  h.update.mutateAsync.mockReset().mockResolvedValue(undefined);
});

describe('the client form', () => {
  it('links a client, starting from what was typed, and keeps the text', async () => {
    form({ referred_by: 'ann' });
    await click('Link to one of your clients');
    expect(screen.queryByRole('button', { name: /Bob/ })).not.toBeInTheDocument();
    await click(/Ann Diaz/);
    expect(await saved()).toMatchObject({ referred_by: 'ann', referred_by_contact_id: 'c-2' });
  });

  it('does not offer the client themselves', async () => {
    form({ referred_by: '' });
    await click('Link to one of your clients');
    expect(screen.queryByRole('button', { name: /Dana/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Bob/ })).toBeInTheDocument();
  });

  it('removes the link', async () => {
    form({ referred_by_contact_id: 'c-2' });
    await click('Change');
    await click('Not one of my clients');
    expect(await saved()).toMatchObject({ referred_by_contact_id: null });
  });

  it('says nothing about the link when it did not change', async () => {
    form({ referred_by_contact_id: 'c-2' });
    await screen.findByText('Ann Diaz');
    expect(await saved()).not.toHaveProperty('referred_by_contact_id');
  });

  it('is as before while the database lacks the column', async () => {
    h.hasColumn = false;
    form({ referred_by_contact_id: undefined });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('button', { name: /Link to/ })).not.toBeInTheDocument();
    expect(await saved()).not.toHaveProperty('referred_by_contact_id');
  });
});

describe('the client page', () => {
  it('links to who referred them, with what was typed beside it', () => {
    renderWithProviders(<ReferredBy contact={contact({ referred_by_contact_id: 'c-2' })} />);
    expect(screen.getByRole('link', { name: 'Ann Diaz' })).toHaveAttribute(
      'href',
      '/dashboard/clients?client=c-2'
    );
    expect(screen.getByText('Ann from church')).toBeInTheDocument();
  });

  it('shows the text alone where there is no link', () => {
    renderWithProviders(<ReferredBy contact={contact()} />);
    expect(screen.getByText('Ann from church')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('lists who they referred', async () => {
    h.referred = [
      { id: 'c-1', first_name: 'Dana', last_name: 'Lee' },
      { id: 'c-3', first_name: 'Bob', last_name: 'Ortiz' },
    ];
    renderWithProviders(<ReferredClients contactId="c-2" />);
    expect(await screen.findByText('Referred 2 clients')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Bob Ortiz' })).toBeInTheDocument();
  });

  it('opens a client, and shows no referrals, while the database lacks the column', async () => {
    h.hasColumn = false;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useContact('c-1'), { wrapper });
    await waitFor(() => expect(result.current.data?.first_name).toBe('Dana'));

    renderWithProviders(<ReferredClients contactId="c-1" />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/Referred|did not load/)).not.toBeInTheDocument();
  });
});
