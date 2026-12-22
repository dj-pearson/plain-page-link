/** US-722: the client export, and that the import takes it back. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  contacts: [] as Record<string, unknown>[],
  dates: [] as Record<string, unknown>[],
  call: vi.fn(),
  file: '',
  hasReferrer: true,
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => {
      const rows = table === 'contacts' ? h.contacts : h.dates;
      let missing = false;
      const chain: Record<string, unknown> = {
        range: async (from: number, to: number) =>
          missing
            ? { data: null, error: { code: '42703' } }
            : { data: rows.slice(from, to + 1), error: null, count: rows.length },
        select: (columns: string) => {
          missing = columns.includes('referred_by_contact_id') && !h.hasReferrer;
          return chain;
        },
      };
      for (const step of ['eq', 'order']) chain[step] = () => chain;
      return chain;
    },
  },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));
vi.mock('@/lib/errorHandler', () => ({ errorHandler: { captureException: vi.fn() } }));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: Object.assign(vi.fn(), { getState: () => ({ user: { id: 'u1' } }) }),
}));
vi.mock('@/lib/edgeFunctions', () => ({ callEdgeFunction: h.call }));
vi.mock('@/lib/contactCsvImport', async (original) => ({
  ...(await original<typeof import('./contactCsvImport')>()),
  downloadCsv: (_name: string, csv: string) => (h.file = csv),
}));

import { toast } from 'sonner';
import { checkFile, matchColumns, readContactsCsv } from './contactCsvImport';
import { exportContacts, EXPORT_HEADERS, exportShown } from './contactExport';

const contact = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  first_name: 'Dana',
  last_name: 'Lee',
  encrypted_email: 'enc:v1:e',
  encrypted_phone: 'enc:v1:p',
  relationship: 'past_client',
  address: '12 Oak St, Apt 4',
  city: 'Austin',
  state: 'TX',
  zip_code: '78701',
  occupation: null,
  employer: null,
  referred_by: null,
  source: null,
  household: [],
  interests: [],
  tags: [],
  notes: null,
  last_contacted_at: null,
  next_touch_at: null,
  created_at: '2026-01-01T12:00:00Z',
  ...over,
});
const date = (over: Record<string, unknown>) => ({
  id: String(Math.random()),
  contact_id: 'c1',
  kind: 'birthday',
  label: 'Birthday',
  person_name: null,
  event_date: '1980-05-14',
  year_known: true,
  ...over,
});
type Ask = { body: { op: string; contactIds: string[] } };
const opened = (id: string) => ({ id, email: `${id}@example.com`, phone: '+1 512 555 0142' });
const sleep = vi.fn(async () => undefined);
const run = (ids: string[] | null = null) => exportContacts({ userId: 'u1', ids, sleep });

/** The file as the import reads it, and the cells by column. */
function readBack() {
  const read = readContactsCsv(h.file);
  if (!read.ok) throw new Error(read.message);
  const cells = read.file.records.map((r) =>
    Object.fromEntries(EXPORT_HEADERS.map((name, i) => [name, r.cells[i]]))
  );
  return { file: read.file, cells };
}

beforeEach(() => {
  h.contacts = [contact()];
  h.dates = [];
  h.file = '';
  h.hasReferrer = true;
  sleep.mockClear();
  h.call.mockReset().mockImplementation(async (_fn: string, { body }: Ask) => ({
    contacts: body.contactIds.map(opened),
  }));
});

describe('the file', () => {
  it('goes back in through the import with nothing lost', async () => {
    h.contacts = [
      contact({
        tags: ['vip', 'first home'],
        notes: 'Two kids, "loves" gardening\nCall after 5',
        household: [{ name: 'Sam', relation: 'spouse' }],
      }),
      contact({ id: 'c2', first_name: 'Sam', last_name: null }),
    ];
    h.dates = [
      date({}),
      date({ person_name: 'Leo', event_date: '2015-02-03' }),
      date({ kind: 'home_anniversary', label: 'Home anniversary', event_date: '2019-01-02' }),
      date({ kind: 'home_anniversary', label: 'Second home', event_date: '2021-08-20' }),
      date({ contact_id: 'c2', event_date: '2000-11-03', year_known: false }),
    ];
    await run();
    const { file, cells } = readBack();
    expect(cells[0]['Other dates']).toBe(
      'Birthday (Leo): 2015-02-03; Home anniversary: 2019-01-02'
    );
    expect(cells[0].Household).toMatch(/^Sam \(/);

    // Whichever way round the agent says dates are written.
    for (const order of ['mdy', 'dmy'] as const) {
      const checked = checkFile(file, matchColumns(file), order, new Date('2026-12-22T12:00:00Z'));
      expect(checked.problems).toEqual([]);
      expect(checked.ready.map((r) => r.contact)).toMatchObject([
        {
          first_name: 'Dana',
          last_name: 'Lee',
          email: 'c1@example.com',
          phone: '+1 512 555 0142',
          tags: ['vip', 'first home'],
          address: '12 Oak St, Apt 4',
          city: 'Austin',
          state: 'TX',
          zip_code: '78701',
          notes: 'Two kids, "loves" gardening\nCall after 5',
          key_dates: [
            { kind: 'birthday', event_date: '1980-05-14', year_known: true },
            { kind: 'home_anniversary', event_date: '2021-08-20', year_known: true },
          ],
        },
        {
          first_name: 'Sam',
          last_name: null,
          key_dates: [{ kind: 'birthday', event_date: '2000-11-03', year_known: false }],
        },
      ]);
    }
  });

  it('cannot run a formula in a spreadsheet', async () => {
    h.contacts = [contact({ first_name: '=HYPERLINK("http://x")', notes: '@SUM(A1)' })];
    await run();
    expect(h.file).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(h.file).toContain(`,'@SUM(A1),`);
    expect(h.file).toContain(`,'+1 512 555 0142,`);
  });

  it('names the client who referred them, and still exports without the column (US-724)', async () => {
    h.contacts = [
      contact({ referred_by: 'church', referred_by_contact_id: 'c2' }),
      contact({ id: 'c2', first_name: 'Sam', referred_by: 'an old friend' }),
    ];
    await run();
    expect(readBack().cells.map((c) => c['Referred by'])).toEqual([
      'Sam Lee; church',
      'an old friend',
    ]);
    h.hasReferrer = false;
    h.contacts = [contact({ referred_by: 'church' })];
    await run();
    expect(readBack().cells[0]['Referred by']).toBe('church');
  });

  it('holds only the people asked for', async () => {
    h.contacts = [contact(), contact({ id: 'c2', first_name: 'Sam' })];
    expect((await run(['c2'])).count).toBe(1);
    expect(readBack().cells.map((c) => c['First name'])).toEqual(['Sam']);
    expect(h.call.mock.calls[0][1].body.contactIds).toEqual(['c2']);
  });
});

describe('opening the details', () => {
  it('asks a hundred at a time for thousands, and not about people who have none', async () => {
    h.contacts = Array.from({ length: 2350 }, (_, i) =>
      contact({ id: `c${i}`, ...(i === 0 && { encrypted_email: null, encrypted_phone: null }) })
    );
    const progress = vi.fn();
    const result = await exportContacts({ userId: 'u1', ids: null, onProgress: progress, sleep });
    expect(result).toEqual({ count: 2350, leftOut: '' });
    expect(h.call).toHaveBeenCalledTimes(24);
    expect(h.call.mock.calls[0][1].body.contactIds).toHaveLength(99);
    expect(progress).toHaveBeenLastCalledWith(2350);
    expect(h.file.split('\r\n')).toHaveLength(2352);
  });

  it('keeps a locked lead shut, and says how many were left out', async () => {
    h.contacts = [contact(), contact({ id: 'c2' }), contact({ id: 'c3' })];
    h.call.mockResolvedValue({
      contacts: [
        opened('c1'),
        { id: 'c2', email: null, phone: null, locked: true },
        // A value that would not decrypt comes back as it is stored.
        { id: 'c3', email: 'enc:v1:e', phone: '+1 512 555 0142' },
      ],
    });
    const { leftOut } = await run();
    expect(leftOut).toMatch(/email and phone of 1 client are not in the file.*monthly limit/);
    expect(leftOut).toMatch(/email or phone of 1 client could not be read/);
    expect(h.file).not.toContain('enc:v1:');
    expect(readBack().cells.map((c) => c.Email)).toEqual(['c1@example.com', '', '']);
  });

  it('waits out the per-minute limit', async () => {
    h.call.mockRejectedValueOnce(
      Object.assign(new Error('slow down'), { status: 429, retryAfterSeconds: 12 })
    );
    await run();
    expect(sleep).toHaveBeenCalledWith(12_000);
    expect(readBack().cells[0].Email).toBe('c1@example.com');
  });

  it('gives no file rather than one with gaps', async () => {
    h.call.mockRejectedValue(new Error('offline'));
    await expect(run()).rejects.toThrow('offline');
    expect(h.call).toHaveBeenCalledTimes(4);
    expect(h.file).toBe('');
  });
});

describe('what the agent is told', () => {
  it('says how many, whether that is everyone, and whose details were left out', async () => {
    h.contacts = [contact(), contact({ id: 'c2' })];
    await exportShown([{ id: 'c1' }, { id: 'c2' }], 2, vi.fn());
    expect(toast.success).toHaveBeenLastCalledWith('Exported 2 clients', {
      description: undefined,
      duration: undefined,
    });
    h.call.mockResolvedValue({ contacts: [{ id: 'c2', email: null, phone: null, locked: true }] });
    await exportShown([{ id: 'c2' }], 2, vi.fn());
    expect(toast.success).toHaveBeenLastCalledWith('Exported the 1 client shown', {
      description: expect.stringMatching(/1 client are not in the file/),
      duration: 15_000,
    });
  });
});
