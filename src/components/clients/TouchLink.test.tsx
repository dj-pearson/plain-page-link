/** US-716: Call, Text and Email on a client log the touch, once, with an undo. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, renderWithProviders, screen, waitFor } from '@/test/test-utils';
import type { Contact } from '@/hooks/useContacts';

const h = vi.hoisted(() => ({
  calls: [] as { table: string; op: string; args: unknown[] }[],
  insertError: null as { message: string } | null,
  touch: { id: 'i-1', occurred_at: '2026-06-01T10:00:00+00:00' },
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const op of ['insert', 'update', 'delete', 'select', 'eq', 'or']) {
        chain[op] = (...args: unknown[]) => {
          h.calls.push({ table, op, args });
          return chain;
        };
      }
      chain.single = async () =>
        h.insertError ? { data: null, error: h.insertError } : { data: h.touch, error: null };
      chain.then = (done: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(done);
      return chain;
    },
  },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: <T,>(select: (s: { user: { id: string } }) => T) => select({ user: { id: 'u-1' } }),
}));
vi.mock('@/lib/pii', () => ({}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from 'sonner';
import { TouchLink } from './TouchLink';

const ops = (table: string, op: string) =>
  h.calls.filter((c) => c.table === table && c.op === op).map((c) => c.args);

let n = 0;
/** A client of its own for each test: taps are remembered for a minute. */
const client = (last_contacted_at: string | null = null) =>
  ({
    id: `c-${++n}`,
    first_name: 'Dana',
    last_name: null,
    phone: '5125550142',
    email: 'dana@example.com',
    last_contacted_at,
  }) as unknown as Contact;

async function tapAndUndo() {
  fireEvent.click(screen.getByRole('link', { name: 'Call' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  const [, options] = vi.mocked(toast.success).mock.calls.at(-1)!;
  const action = options!.action as unknown as { label: string; onClick(): void };
  expect(action.label).toBe('Undo');
  vi.mocked(toast.success).mockClear();
  action.onClick();
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Removed from Dana's activity"));
}

beforeEach(() => {
  h.calls.length = 0;
  h.insertError = null;
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('TouchLink', () => {
  it.each([
    ['call', 'tel:5125550142'],
    ['text', 'sms:5125550142'],
    ['email', 'mailto:dana@example.com'],
  ] as const)('opens the %s app and logs it, once for a double tap', async (kind, href) => {
    const contact = client();
    renderWithProviders(
      <TouchLink contact={contact} kind={kind}>
        Go
      </TouchLink>
    );
    const link = screen.getByRole('link', { name: 'Go' });
    expect(link).toHaveAttribute('href', href);
    // True: the browser was left to follow the link.
    expect(fireEvent.click(link)).toBe(true);
    fireEvent.click(link);
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(ops('contact_interactions', 'insert')).toEqual([
      [{ contact_id: contact.id, kind, user_id: 'u-1' }],
    ]);
  });

  it('undoes it, puts back a last contact no log holds, and can log again', async () => {
    const before = '2026-05-01T09:00:00+00:00';
    renderWithProviders(
      <TouchLink contact={client(before)} kind="call">
        Call
      </TouchLink>
    );
    await tapAndUndo();
    expect(ops('contact_interactions', 'eq')).toContainEqual(['id', 'i-1']);
    expect(ops('contacts', 'update')).toEqual([[{ last_contacted_at: before }]]);
    // Never over a later contact.
    expect(ops('contacts', 'or')).toEqual([
      [`last_contacted_at.is.null,last_contacted_at.lt."${before}"`],
    ]);
    fireEvent.click(screen.getByRole('link', { name: 'Call' }));
    await waitFor(() => expect(ops('contact_interactions', 'insert')).toHaveLength(2));
  });

  it('writes no date for a client never contacted before', async () => {
    renderWithProviders(
      <TouchLink contact={client()} kind="call">
        Call
      </TouchLink>
    );
    await tapAndUndo();
    expect(ops('contacts', 'update')).toEqual([]);
  });

  it('says when it was not logged, and lets the next tap try again', async () => {
    h.insertError = { message: 'offline' };
    renderWithProviders(
      <TouchLink contact={client()} kind="call">
        Call
      </TouchLink>
    );
    fireEvent.click(screen.getByRole('link', { name: 'Call' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('link', { name: 'Call' }));
    await waitFor(() => expect(ops('contact_interactions', 'insert')).toHaveLength(2));
  });
});
