/**
 * US-681: merging deletes a client record, so the agent sees every value that
 * would be dropped, the record they have open wins by default, and nothing is
 * sent until they press the button that says so.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from '@/test/test-utils';
import type { Contact } from '@/hooks/useContacts';

const { rpc, state, indexOwnContacts } = vi.hoisted(() => ({
  rpc: vi.fn(),
  state: { other: null as unknown },
  indexOwnContacts: vi.fn(async () => true),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc },
  supabaseConfig: { url: 'http://localhost', anonKey: 'k' },
}));
vi.mock('@/lib/pii', () => ({
  findContactsMatchingDetails: vi.fn(async () => []),
  indexOwnContacts,
}));
vi.mock('@/hooks/useContacts', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useContacts')>('@/hooks/useContacts');
  return {
    ...actual,
    useContacts: () => ({ contacts: [keep, state.other], isLoading: false, refetch: vi.fn() }),
    useContact: () => ({ data: state.other, isPending: false, isError: false, refetch: vi.fn() }),
  };
});

import { toast } from 'sonner';
import { mergeChoices } from '@/hooks/useMergeContacts';
import { MergeClientsDialog } from './MergeClientsDialog';

function record(over: Partial<Contact>): Contact {
  return {
    id: 'c-1',
    user_id: 'u-1',
    lead_id: null,
    first_name: 'Dana',
    last_name: 'Reyes',
    email: null,
    phone: null,
    relationship: 'past_client',
    preferred_contact: null,
    address: null,
    city: null,
    state: null,
    zip_code: null,
    occupation: null,
    employer: null,
    referred_by: null,
    source: null,
    household: [],
    interests: [],
    tags: [],
    notes: null,
    touch_frequency_days: null,
    last_contacted_at: null,
    next_touch_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}
const keep = record({ email: 'dana@old.example', phone: '(512) 555-0142' });

async function compare(other: Partial<Contact>) {
  state.other = record({ id: 'c-2', last_name: 'Reyes-Ortiz', ...other });
  const onOpenChange = vi.fn();
  renderWithProviders(<MergeClientsDialog contact={keep} open onOpenChange={onOpenChange} />);
  const list = screen.getByRole('list', { name: 'Matching clients' });
  // The open record is not offered as its own duplicate.
  expect(within(list).getAllByRole('button')).toHaveLength(1);
  await userEvent.click(within(list).getByRole('button', { name: 'Dana Reyes-Ortiz' }));
  return onOpenChange;
}
const mergeButton = () => screen.getByRole('button', { name: 'Merge and delete the other' });

describe('who referred them (US-724)', () => {
  it('is a choice between two clients, but not when one of the pair sent the other', () => {
    const by = (id: string, referrer: string | null) =>
      record({ id, referred_by_contact_id: referrer });
    const fields = (a: Contact, b: Contact) => mergeChoices(a, b).map((c) => c.field);
    expect(fields(by('c-1', 'x'), by('c-2', 'y'))).toEqual(['referred_by_contact_id']);
    expect(fields(by('c-1', 'c-2'), by('c-2', 'y'))).toEqual([]);
    expect(fields(by('c-1', 'x'), by('c-2', 'c-1'))).toEqual([]);
  });
});

describe('MergeClientsDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rpc.mockResolvedValue({ data: { opted_out: false }, error: null });
  });

  it('asks only about real differences, and keeps the open record by default', async () => {
    const onOpenChange = await compare({
      email: 'dana@new.example',
      phone: '512-555-0142', // the same number, written another way
      employer: 'Acme', // only on the other: nothing to choose
    });
    expect(screen.getAllByRole('group').map((g) => g.querySelector('legend')?.textContent)).toEqual(
      ['Name', 'Email']
    );
    expect(screen.getByLabelText(/dana@old\.example/)).toBeChecked();
    expect(rpc).not.toHaveBeenCalled();

    await userEvent.click(mergeButton());
    expect(rpc).toHaveBeenCalledExactlyOnceWith('merge_contacts', {
      p_keep_id: 'c-1',
      p_remove_id: 'c-2',
      p_take: [],
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('treats "never remind me" as a choice against a number', () => {
    expect(mergeChoices(keep, record({ touch_never: true }))).toEqual([]);
    expect(
      mergeChoices(record({ touch_never: true }), record({ touch_frequency_days: 90 }))
    ).toEqual([{ field: 'touch_frequency_days', kept: 'never', removed: '90' }]);
  });

  it('takes the values the agent picked from the other record', async () => {
    await compare({ email: 'dana@new.example' });
    fireEvent.click(screen.getByLabelText(/Dana Reyes-Ortiz \(the other record\)/));
    fireEvent.click(screen.getByLabelText(/dana@new\.example/));
    fireEvent.click(screen.getByLabelText(/Dana Reyes \(this record\)/));
    await userEvent.click(mergeButton());
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_take: ['email'] });
  });

  it('will not merge what it could not read', async () => {
    await compare({ detailsUnread: 'failed' });
    expect(screen.getByText(/did not load, so they cannot be compared/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Merge and delete/ })).not.toBeInTheDocument();
  });

  it('has the addresses fingerprinted and asks again when opt-outs could not be compared', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { details: 'merge_not_ready', message: 'x' } });
    rpc.mockResolvedValueOnce({ data: { opted_out: true }, error: null });
    await compare({});
    await userEvent.click(mergeButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(indexOwnContacts.mock.calls.slice(0, 2)).toEqual([['c-1'], ['c-2']]);
    expect(vi.mocked(toast.success).mock.calls[0][1]?.description).toMatch(/stop marketing email/);
  });

  it('says nothing changed when the database has no merge yet, and stays open', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'no function' } });
    const onOpenChange = await compare({});
    await userEvent.click(mergeButton());
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Merging clients is not available yet. Nothing was changed.'
      )
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
