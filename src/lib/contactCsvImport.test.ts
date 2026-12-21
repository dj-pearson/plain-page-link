import { describe, it, expect, vi } from 'vitest';
import {
  batchRows,
  buildRejectsCsv,
  checkFile,
  decodeCsv,
  matchColumns,
  NOT_REACHED,
  readContactsCsv,
  REASON_HEADER,
  runContactImport,
  TEMPLATE_CSV,
  type ImportBatchRequest,
  type ImportBatchResponse,
  type ParsedFile,
} from './contactCsvImport';
import { csvCell } from './csv';

const TODAY = new Date('2026-12-21T12:00:00Z');

function read(text: string): ParsedFile {
  const result = readContactsCsv(text);
  if (!result.ok) throw new Error(result.message);
  return result.file;
}
const named = (file: ParsedFile) =>
  Object.fromEntries(
    Object.entries(matchColumns(file)).map(([field, i]) => [field, file.headers[i as number]])
  );

describe('matching columns', () => {
  it('matches the template to every column it has', () => {
    const file = read(TEMPLATE_CSV);
    expect(Object.keys(matchColumns(file))).toHaveLength(file.headers.length);
    expect(checkFile(file, matchColumns(file), 'mdy', TODAY)).toMatchObject({
      ready: [{ row: { row: 2 } }, { row: { row: 3 } }],
      problems: [],
    });
  });

  it('recognises Google Contacts and Outlook exports', () => {
    expect(
      named(
        read(
          'First Name,Last Name,Birthday,Notes,Labels,E-mail 1 - Value,Phone 1 - Value\nA,B,,,,,'
        )
      )
    ).toEqual({
      first_name: 'First Name',
      last_name: 'Last Name',
      birthday: 'Birthday',
      notes: 'Notes',
      tags: 'Labels',
      email: 'E-mail 1 - Value',
      phone: 'Phone 1 - Value',
    });
  });

  it('prefers the phone column that has numbers in it', () => {
    expect(named(read('Name,Mobile Phone,Home Phone\nA,,512-555-0142')).phone).toBe('Home Phone');
  });
});

describe('reading the file', () => {
  it("keeps accents from Excel's Windows encoding", () => {
    expect(decodeCsv(new Uint8Array([0x4a, 0x6f, 0x73, 0xe9]))).toBe('José');
    expect(decodeCsv(new TextEncoder().encode('José'))).toBe('José');
  });

  it.each([
    ['', /empty/],
    ['Name,Email', /only one row/],
    ['Name;Email\nA;a@b.co', /not separated by commas/],
    [`Name\n${'A\n'.repeat(2001)}`, /2,001 rows/],
  ])('explains what is wrong with %j', (text, message) => {
    const result = readContactsCsv(text);
    expect(result.ok ? '' : result.message).toMatch(message);
  });

  it('rejects a row an unquoted comma pushed out of line', () => {
    const file = read('Name,Address,Notes\nA,12 Oak St, Austin,x\nB,"12 Oak St, Austin",x');
    const checked = checkFile(file, matchColumns(file), 'mdy', TODAY);
    expect(checked.problems).toEqual([
      { row: 2, reason: expect.stringContaining('more columns than the first row') },
    ]);
    expect(checked.ready[0].contact.address).toBe('12 Oak St, Austin');
  });

  it('counts dates that are in the other order', () => {
    const file = read('Name,Birthday\nA,14/05/1980\nB,05/06/1980');
    expect(checkFile(file, matchColumns(file), 'mdy', TODAY).otherOrderDates).toBe(1);
    const dayFirst = checkFile(file, matchColumns(file), 'dmy', TODAY);
    expect(dayFirst.otherOrderDates).toBe(0);
    expect(dayFirst.ready).toHaveLength(2);
  });
});

describe('the rejects file', () => {
  it('cannot run a formula, and reads back as it was', () => {
    const original = 'Name,Phone,Notes\n=HYPERLINK("http://x"),+1 512 555 0142,"-2, @home"';
    const csv = buildRejectsCsv(read(original), [{ row: 2, reason: 'why' }]);
    expect(csv.split('\r\n')).toEqual([
      `${REASON_HEADER},Name,Phone,Notes`,
      `why,"'=HYPERLINK(""http://x"")",'+1 512 555 0142,"'-2, @home"`,
      '',
    ]);
    const again = read(csv);
    expect(again.records[0].cells[2]).toBe('+1 512 555 0142');
    // A second round replaces the reason rather than adding a column.
    expect(buildRejectsCsv(again, [{ row: 2, reason: 'new' }]).split('\r\n')[0]).toBe(
      `${REASON_HEADER},Name,Phone,Notes`
    );
  });

  it('guards every formula character', () => {
    for (const c of ['=', '+', '-', '@', '\t']) expect(csvCell(`${c}x`)).toBe(`'${c}x`);
  });
});

describe('runContactImport', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ row: i + 2, name: `P${i}` }));
  const allAdded = (r: ImportBatchRequest): ImportBatchResponse => ({
    status: 'done',
    results: r.rows.map(({ row }) => ({ row, status: 'added' })),
  });
  const options = { importId: 'i', relationship: 'past_client', dateOrder: 'mdy' as const };
  const sleep = async () => undefined;

  it('sends 1,000 people in ten requests', async () => {
    const send = vi.fn(async (r: ImportBatchRequest) => allAdded(r));
    const onProgress = vi.fn();
    const outcome = await runContactImport(rows(1000), { ...options, send, onProgress, sleep });
    expect(send).toHaveBeenCalledTimes(10);
    expect(onProgress).toHaveBeenLastCalledWith(1000);
    expect(outcome).toEqual({
      added: 1000,
      duplicates: 0,
      notAdded: [],
      overLimit: 0,
      stopped: null,
    });
  });

  it('keeps a batch of long notes under the size limit', () => {
    const long = Array.from({ length: 300 }, (_, i) => ({ row: i + 2, notes: 'x'.repeat(10000) }));
    const batches = batchRows(long);
    expect(batches.flat()).toHaveLength(300);
    for (const b of batches) expect(JSON.stringify(b).length).toBeLessThan(1_100_000);
  });

  it('sends the same batch again while existing clients are being checked', async () => {
    let calls = 0;
    const send = vi.fn(async (r: ImportBatchRequest) =>
      ++calls < 4 ? ({ status: 'preparing' } as const) : allAdded(r)
    );
    expect((await runContactImport(rows(3), { ...options, send, sleep })).added).toBe(3);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('repeats a request that got no answer, with the same import id and rows', async () => {
    const send = vi.fn(async (r: ImportBatchRequest) => allAdded(r));
    send.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    send.mockRejectedValueOnce(
      Object.assign(new Error('slow'), { status: 429, retryAfterSeconds: 7 })
    );
    const waited: number[] = [];
    const outcome = await runContactImport(rows(2), {
      ...options,
      send,
      sleep: async (ms) => void waited.push(ms),
    });
    expect(outcome).toMatchObject({ added: 2, stopped: null });
    expect(send.mock.calls[2][0]).toEqual(send.mock.calls[0][0]);
    expect(waited).toEqual([2000, 7000]);
  });

  it('stops at an error that will not go away and accounts for every row', async () => {
    const send = vi.fn(async (r: ImportBatchRequest) => {
      if (r.rows[0].row > 2) throw Object.assign(new Error('no'), { status: 400 });
      return allAdded(r);
    });
    const outcome = await runContactImport(rows(250), { ...options, send, sleep });
    expect(outcome).toMatchObject({ added: 100, stopped: 'by_error' });
    expect(outcome.notAdded).toHaveLength(150);
    expect(outcome.notAdded[0]).toEqual({ row: 102, reason: NOT_REACHED });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('stops between batches when asked', async () => {
    let stop = false;
    const send = async (r: ImportBatchRequest) => {
      stop = true;
      return allAdded(r);
    };
    const outcome = await runContactImport(rows(150), {
      ...options,
      send,
      sleep,
      shouldStop: () => stop,
    });
    expect(outcome).toMatchObject({ added: 100, stopped: 'by_agent' });
    expect(outcome.notAdded).toHaveLength(50);
  });

  it('separates duplicates, the plan limit and refused rows', async () => {
    const send = async (): Promise<ImportBatchResponse> => ({
      status: 'done',
      results: [
        { row: 2, status: 'duplicate' },
        { row: 3, status: 'over_limit' },
        { row: 4, status: 'invalid', reason: 'Name is missing' },
      ],
    });
    const outcome = await runContactImport(rows(4), { ...options, send, sleep });
    expect(outcome).toMatchObject({ added: 0, duplicates: 1, overLimit: 1 });
    expect(outcome.notAdded.map((r) => r.reason)).toEqual([
      expect.stringContaining('Already one of your clients'),
      expect.stringContaining('client limit'),
      'Name is missing',
      'Could not be saved', // the server said nothing about row 5
    ]);
  });
});
