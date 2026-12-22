import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentsSection } from './AppointmentsSection';
import { TodaysAppointments } from './TodaysAppointments';

/** Every call made on a table, so a test can see the filters and the writes. */
const db = vi.hoisted(() => ({
  calls: [] as { table: string; method: string; args: unknown[] }[],
  answer: { data: [] as unknown, error: null as unknown },
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => {
      const listing = { data: { address: '9 Oak Ave', city: 'Austin' }, error: null };
      let wrote = false;
      const chain: unknown = new Proxy(
        {},
        {
          get: (_, method: string) => {
            if (method === 'then') {
              const result =
                table === 'listings'
                  ? listing
                  : wrote
                    ? { data: [{ id: 'new' }], error: null }
                    : db.answer;
              return (resolve: (v: unknown) => void) => resolve(result);
            }
            return (...args: unknown[]) => {
              db.calls.push({ table, method, args });
              if (method === 'insert' || method === 'update') wrote = true;
              if (method === 'single') return Promise.resolve({ data: { id: 'new' }, error: null });
              return chain;
            };
          },
        }
      );
      return chain;
    },
  },
}));
const callEdgeFunction = vi.hoisted(() => vi.fn());
vi.mock('@/lib/edgeFunctions', () => ({ callEdgeFunction }));
const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (select: (s: unknown) => unknown) => select({ user: { id: 'agent' } }),
}));
vi.mock('@/hooks/useAgentTimeZone', () => ({
  useAgentTimeZone: () => ({ timeZone: 'America/Chicago', detected: 'UTC', isLoading: false }),
}));
vi.mock('@/hooks/useContacts', () => ({
  contactName: (c: { first_name: string }) => c.first_name,
  useContacts: () => ({
    contacts: [{ id: 'c1', first_name: 'Dana', city: null }],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

const appointment = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  contact_id: 'c1',
  lead_id: null,
  deal_id: null,
  listing_id: null,
  kind: 'showing',
  starts_at: '2026-07-01T19:00:00Z',
  ends_at: '2026-07-01T20:00:00Z',
  location: '9 Oak Ave',
  notes: null,
  status: 'scheduled',
  sequence: 0,
  contacts: { first_name: 'Dana', last_name: 'Lee' },
  leads: null,
  ...over,
});

const show = (ui: React.ReactElement) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
const section = (preset = {}) => (
  <AppointmentsSection
    scope={{ contactId: 'c1' }}
    preset={{ contactId: 'c1', personName: 'Dana Lee', ...preset }}
  />
);
type Row = Record<string, unknown>;
const written = (method: string) =>
  db.calls.filter((c) => c.table === 'appointments' && c.method === method).map((c) => c.args[0]);

beforeEach(() => {
  vi.clearAllMocks();
  callEdgeFunction.mockImplementation(async (_name: string, { body }: { body: Row }) =>
    body.action === 'check' ? { status: 'allowed' } : { status: 'sent', duplicate: false }
  );
  db.calls = [];
  db.answer = { data: [], error: null };
  // 9:30 PM on July 1 in Chicago, already July 2 in UTC.
  vi.setSystemTime(new Date('2026-07-02T02:30:00Z'));
});

describe("today's appointments on the dashboard (US-725)", () => {
  it("lists the ones on the agent's today, with who, when and where, and names the next", async () => {
    db.answer.data = [
      appointment(),
      appointment({
        id: 'a2',
        kind: 'closing',
        starts_at: '2026-07-02T15:00:00Z',
        ends_at: '2026-07-02T16:00:00Z',
      }),
    ];
    show(<TodaysAppointments />);
    const row = await screen.findByRole('listitem');
    expect(row).toHaveTextContent('Showing with Dana Lee');
    expect(row).toHaveTextContent('2:00–3:00 PM');
    expect(row).toHaveTextContent('9 Oak Ave');
    expect(screen.getByText(/^Next: Closing with Dana Lee, Thu, Jul 2/)).toBeInTheDocument();
    expect(db.calls).toContainEqual({
      table: 'appointments',
      method: 'gte',
      args: ['starts_at', '2026-07-01T05:00:00.000Z'],
    });
    expect(db.calls).toContainEqual({
      table: 'appointments',
      method: 'neq',
      args: ['status', 'cancelled'],
    });
  });

  it('says a day is empty, and still offers to add one', async () => {
    show(<TodaysAppointments />);
    expect(await screen.findByText('Nothing booked today.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add appointment' })).toBeInTheDocument();
  });

  it('is not there on a database without the table, and says so when a read fails', async () => {
    db.answer = { data: null, error: { code: 'PGRST205' } };
    const { container, unmount } = show(<TodaysAppointments />);
    await waitFor(() => expect(written('select')).toHaveLength(1));
    await new Promise((r) => setTimeout(r));
    expect(container).toBeEmptyDOMElement();
    unmount();

    db.answer = { data: null, error: { code: '57014' } };
    show(<TodaysAppointments />);
    expect(await screen.findByText('Your appointments did not load.')).toBeInTheDocument();
  });
});

describe('appointments with one person', () => {
  it('adds one, in the time zone of the agent, linked to where it was opened', async () => {
    show(section({ leadId: 'l1', listingId: 'h1' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add appointment' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an appointment' });
    expect(dialog).toHaveTextContent('With Dana Lee.');
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Where')).toHaveValue('9 Oak Ave, Austin')
    );
    fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2026-07-10' } });
    fireEvent.change(within(dialog).getByLabelText('Starts'), { target: { value: '14:00' } });
    fireEvent.change(within(dialog).getByLabelText('Private notes'), {
      target: { value: ' Lockbox 4417 ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add appointment' }));
    await waitFor(() => expect(written('insert')).toHaveLength(1));
    expect(written('insert')[0]).toEqual({
      user_id: 'agent',
      kind: 'showing',
      starts_at: '2026-07-10T19:00:00.000Z',
      ends_at: '2026-07-10T20:00:00.000Z',
      location: '9 Oak Ave, Austin',
      notes: 'Lockbox 4417',
      contact_id: 'c1',
      lead_id: 'l1',
      deal_id: null,
      listing_id: 'h1',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('does not save an end before the start', async () => {
    show(section());
    fireEvent.click(await screen.findByRole('button', { name: 'Add appointment' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Ends'), { target: { value: '01:00' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add appointment' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The end time must be after the start time.'
    );
    expect(written('insert')).toEqual([]);
  });

  it('marks one done or a no-show, and undoes it', async () => {
    db.answer.data = [
      appointment({ id: 'done', status: 'completed', starts_at: '2026-06-01T19:00:00Z' }),
      appointment(),
    ];
    show(section());
    fireEvent.click(await screen.findByRole('button', { name: /^Mark done: Showing/ }));
    await waitFor(() => expect(written('update')).toEqual([{ status: 'completed' }]));
    fireEvent.click(screen.getByRole('button', { name: /^Mark as a no-show/ }));
    await waitFor(() => expect(written('update')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: /^Put back on the list/ }));
    await waitFor(() =>
      expect(written('update')).toEqual([
        { status: 'completed' },
        { status: 'no_show' },
        { status: 'scheduled' },
      ])
    );
  });

  it('offers the calendar for one still on, as a file and as a Google link (US-726)', async () => {
    db.answer.data = [
      appointment({ notes: 'Lockbox 4417', sequence: 2 }),
      appointment({ id: 'off', status: 'cancelled' }),
    ];
    const blobs: Blob[] = [];
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: (b: Blob) => (blobs.push(b), 'blob:x'),
        revokeObjectURL: vi.fn(),
      })
    );
    show(section());
    const buttons = await screen.findAllByRole('button', { name: /^Add to calendar: Showing/ });
    expect(buttons).toHaveLength(1);
    fireEvent.keyDown(buttons[0], { key: 'Enter' });
    const google = await screen.findByRole('menuitem', { name: 'Google Calendar' });
    const link = new URL(google.getAttribute('href')!);
    expect(link.searchParams.get('text')).toBe('Showing with Dana Lee');
    expect(link.searchParams.get('dates')).toBe('20260701T190000Z/20260701T200000Z');
    expect(link.href).not.toContain('4417');
    fireEvent.click(screen.getByRole('menuitem', { name: /\.ics/ }));
    expect(blobs).toHaveLength(1);
    const ics = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blobs[0]);
    });
    expect(ics).toContain('UID:a1@agentbio.net');
    expect(ics).toContain('SEQUENCE:2');
    expect(ics).not.toContain('4417');
  });

  it('changes one without touching what it was not asked to, and cancels only when confirmed', async () => {
    db.answer.data = [appointment({ deal_id: 'd1' })];
    show(section());
    fireEvent.click(await screen.findByRole('button', { name: /^Change or cancel/ }));
    let dialog = await screen.findByRole('dialog', { name: 'Change appointment' });
    fireEvent.change(within(dialog).getByLabelText('Starts'), { target: { value: '15:30' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(written('update')).toHaveLength(1));
    expect(written('update')[0]).toEqual({
      kind: 'showing',
      starts_at: '2026-07-01T20:30:00.000Z',
      ends_at: '2026-07-01T21:30:00.000Z',
      location: '9 Oak Ave',
      notes: null,
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^Change or cancel/ }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel appointment' }));
    expect(written('update')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, cancel it' }));
    await waitFor(() => expect(written('update')[1]).toEqual({ status: 'cancelled' }));
  });
});

describe('emailing the client (US-727)', () => {
  const sends = () =>
    callEdgeFunction.mock.calls.filter(([, o]) => o.body.action === 'send').map(([, o]) => o.body);
  /** The form for a change to an appointment tomorrow. */
  const openChange = async (over: Row = {}) => {
    db.answer.data = [
      appointment({ starts_at: '2026-07-03T19:00:00Z', ends_at: '2026-07-03T20:00:00Z', ...over }),
    ];
    show(section());
    fireEvent.click(await screen.findByRole('button', { name: /^Change or cancel/ }));
    return within(await screen.findByRole('dialog', { name: 'Change appointment' }));
  };

  it('sends nothing unless ticked', async () => {
    const dialog = await openChange();
    const tick = dialog.getByRole('checkbox', { name: 'Email Dana the details' });
    await waitFor(() => expect(tick).toBeEnabled());
    expect(tick).not.toBeChecked();
    expect(tick).toHaveAccessibleDescription(/private notes are not included/);
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Appointment changed'));
    expect(sends()).toEqual([]);
  });

  it('saves first, then sends by id alone, and says it went', async () => {
    const dialog = await openChange();
    const tick = dialog.getByRole('checkbox');
    await waitFor(() => expect(tick).toBeEnabled());
    fireEvent.click(tick);
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Appointment changed. Dana was emailed.')
    );
    expect(written('update')).toHaveLength(1);
    expect(sends()).toEqual([{ action: 'send', appointment_id: 'a1' }]);
  });

  it('says who and why when they cannot be emailed, and cannot be ticked', async () => {
    callEdgeFunction.mockResolvedValue({
      status: 'refused',
      reason: 'suppressed',
      message: 'Email to this address bounced.',
    });
    const dialog = await openChange();
    expect(await dialog.findByText('Email to this address bounced.')).toBeInTheDocument();
    expect(dialog.getByRole('checkbox', { name: 'Email Dana the details' })).toBeDisabled();
  });

  it('is off for a time that has passed, and when the function is not there', async () => {
    callEdgeFunction.mockRejectedValue(new Error('404'));
    const dialog = await openChange();
    expect(
      await dialog.findByText('Emailing appointments is not available right now.')
    ).toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('Date'), { target: { value: '2026-06-01' } });
    expect(dialog.getByText(/This time has passed/)).toBeInTheDocument();
    expect(dialog.getByRole('checkbox')).toBeDisabled();
  });

  it('keeps the change and warns when the email did not go', async () => {
    const dialog = await openChange();
    await waitFor(() => expect(dialog.getByRole('checkbox')).toBeEnabled());
    fireEvent.click(dialog.getByRole('checkbox'));
    callEdgeFunction.mockResolvedValue({
      status: 'refused',
      reason: 'quota_used',
      message: 'None left.',
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Appointment changed. Dana was not emailed. None left.',
        expect.anything()
      )
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('asks again on cancelling: a tick for the details is not a tick for that', async () => {
    const dialog = await openChange();
    await waitFor(() => expect(dialog.getByRole('checkbox')).toBeEnabled());
    fireEvent.click(dialog.getByRole('checkbox'));
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel appointment' }));
    const tick = dialog.getByRole('checkbox', { name: 'Tell Dana by email' });
    expect(tick).not.toBeChecked();
    fireEvent.click(tick);
    fireEvent.click(dialog.getByRole('button', { name: 'Yes, cancel it' }));
    await waitFor(() => expect(sends()).toEqual([{ action: 'send', appointment_id: 'a1' }]));
    expect(written('update')).toEqual([{ status: 'cancelled' }]);
  });
});
