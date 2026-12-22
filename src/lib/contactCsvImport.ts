/**
 * Importing past clients from a CSV file (US-700): reading the file, matching
 * its columns, and sending it to the import-contacts function in batches.
 *
 * What a row must look like is decided by contact-import.ts, which the edge
 * function runs too; this module only previews with it. Everything here is
 * free of React so unit tests hold it.
 */
import { parseCsvRecords, stripFormulaGuard, toCsv } from '@/lib/csv';
import {
  checkImportRow,
  IMPORT_BATCH_ROWS,
  parseImportDate,
  type DateOrder,
  type ImportContact,
  type ImportField,
  type ImportRow,
} from '../../supabase/functions/_shared/contact-import';

export type { DateOrder, ImportContact, ImportField, ImportRow };

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_ROWS = 2000;
/** Keeps a batch of long notes well inside what the function accepts. */
const MAX_BATCH_CHARS = 1_000_000;

export const REASON_HEADER = 'Why it was not added';

export const IMPORT_FIELD_LABELS: { field: ImportField; label: string }[] = [
  { field: 'name', label: 'Full name' },
  { field: 'first_name', label: 'First name' },
  { field: 'last_name', label: 'Last name' },
  { field: 'email', label: 'Email' },
  { field: 'phone', label: 'Phone' },
  { field: 'birthday', label: 'Birthday' },
  { field: 'closing_date', label: 'Closing date' },
  { field: 'tags', label: 'Tags' },
  { field: 'address', label: 'Address' },
  { field: 'city', label: 'City' },
  { field: 'state', label: 'State' },
  { field: 'zip_code', label: 'ZIP code' },
  { field: 'notes', label: 'Notes' },
];

/**
 * Column names other tools use, most specific first. Compared with everything
 * but letters and digits removed, so "E-mail 1 - Value" is `email1value`.
 */
const HEADER_ALIASES: Record<ImportField, string[]> = {
  name: ['name', 'fullname', 'clientname', 'contactname', 'displayname', 'client', 'contact'],
  first_name: ['firstname', 'first', 'givenname', 'clientfirstname', 'fname'],
  last_name: ['lastname', 'last', 'surname', 'familyname', 'clientlastname', 'lname'],
  email: [
    'email',
    'emailaddress',
    'email1value',
    'email1',
    'primaryemail',
    'homeemail',
    'personalemail',
    'workemail',
  ],
  phone: [
    'phone',
    'phonenumber',
    'mobile',
    'mobilephone',
    'cell',
    'cellphone',
    'phone1value',
    'phone1',
    'primaryphone',
    'homephone',
    'telephone',
    'workphone',
    'businessphone',
  ],
  tags: ['tags', 'tag', 'labels', 'groups', 'groupmembership', 'categories', 'category'],
  birthday: ['birthday', 'birthdate', 'dateofbirth', 'dob', 'bday'],
  closing_date: [
    'closingdate',
    'closedate',
    'closeddate',
    'closing',
    'dateclosed',
    'solddate',
    'purchasedate',
    'homeanniversary',
  ],
  address: [
    'address',
    'streetaddress',
    'street',
    'homeaddress',
    'propertyaddress',
    'mailingaddress',
    'homestreet',
    'address1street',
    'address1formatted',
    'address1',
  ],
  city: ['city', 'homecity', 'mailingcity', 'address1city'],
  state: ['state', 'homestate', 'mailingstate', 'address1region', 'region', 'province'],
  zip_code: ['zip', 'zipcode', 'postalcode', 'homepostalcode', 'mailingzip', 'address1postalcode'],
  notes: ['notes', 'note', 'comments', 'comment', 'description'],
};

const headerKey = (header: string): string => header.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface ParsedFile {
  headers: string[];
  /** `row` is the record's position with the header as row 1; cells as written. */
  records: { row: number; cells: string[] }[];
}

/** Which column of the file feeds each field. Absent: not in the file. */
export type ColumnMapping = Partial<Record<ImportField, number>>;

/**
 * The file's text. Excel's plain "CSV" is saved in the Windows code page, not
 * UTF-8, and read as UTF-8 it turns José into Jos\uFFFD.
 */
export function decodeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export type ReadResult = { ok: true; file: ParsedFile } | { ok: false; message: string };

export function readContactsCsv(text: string): ReadResult {
  const records = parseCsvRecords(text);
  if (records.length === 0) return { ok: false, message: 'That file is empty.' };
  const headers = records[0].map((h) => h.trim());
  if (headers.length === 1 && /[;\t]/.test(headers[0])) {
    return {
      ok: false,
      message:
        'The columns in that file are not separated by commas. Save it again as "CSV (comma separated)".',
    };
  }
  if (records.length === 1) {
    return {
      ok: false,
      message:
        'That file has only one row. The first row holds the column names, then one person per row.',
    };
  }
  if (records.length - 1 > MAX_FILE_ROWS) {
    return {
      ok: false,
      message: `That file has ${(records.length - 1).toLocaleString()} rows. Split it into files of ${MAX_FILE_ROWS.toLocaleString()} or fewer.`,
    };
  }
  return {
    ok: true,
    file: {
      headers,
      records: records.slice(1).map((cells, i) => ({
        row: i + 2,
        cells: cells.map((c) => stripFormulaGuard(c.trim())),
      })),
    },
  };
}

/**
 * The likely column for each field. Where several fit (Outlook has a Mobile
 * Phone and a Home Phone column), the first one that has anything in it.
 */
export function matchColumns(file: ParsedFile): ColumnMapping {
  const keys = file.headers.map(headerKey);
  const hasData = (column: number) => file.records.some((r) => !!r.cells[column]);
  const mapping: ColumnMapping = {};
  for (const { field } of IMPORT_FIELD_LABELS) {
    const candidates = HEADER_ALIASES[field].map((a) => keys.indexOf(a)).filter((i) => i >= 0);
    const column = candidates.find(hasData) ?? candidates[0];
    if (column !== undefined) mapping[field] = column;
  }
  return mapping;
}

export const hasNameColumn = (m: ColumnMapping): boolean =>
  m.name !== undefined || m.first_name !== undefined || m.last_name !== undefined;

export interface CheckedFile {
  /** Rows the import will send, as written, with what each will become. */
  ready: { row: ImportRow; contact: ImportContact }[];
  problems: RejectedRow[];
  /** Dates that only make sense in the other day/month order. */
  otherOrderDates: number;
}

export interface RejectedRow {
  row: number;
  reason: string;
}

export function checkFile(
  file: ParsedFile,
  mapping: ColumnMapping,
  dateOrder: DateOrder,
  today: Date
): CheckedFile {
  const result: CheckedFile = { ready: [], problems: [], otherOrderDates: 0 };
  const columns = Object.entries(mapping) as [ImportField, number][];
  for (const record of file.records) {
    if (record.cells.slice(file.headers.length).some(Boolean)) {
      // An unquoted comma pushed every later value one column along.
      result.problems.push({
        row: record.row,
        reason:
          'This row has more columns than the first row. Put quotes around values with a comma',
      });
      continue;
    }
    const row: ImportRow = { row: record.row };
    for (const [field, column] of columns) {
      const value = record.cells[column];
      if (value) row[field] = value;
    }
    for (const value of [row.birthday, row.closing_date]) {
      const parsed = value ? parseImportDate(value, dateOrder) : null;
      if (parsed && !parsed.ok && parsed.problem === 'other_order') result.otherOrderDates++;
    }
    const checked = checkImportRow(row, { dateOrder, today });
    if (checked.ok) result.ready.push({ row, contact: checked.contact });
    else result.problems.push({ row: record.row, reason: checked.errors.join('; ') });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export interface ImportBatchRequest {
  importId: string;
  relationship: string;
  dateOrder: DateOrder;
  rows: ImportRow[];
}

export type ImportBatchResponse =
  | { status: 'preparing' }
  | {
      status: 'done';
      results: {
        row: number;
        status: 'added' | 'duplicate' | 'over_limit' | 'invalid' | 'failed';
        reason?: string;
      }[];
    };

export interface ImportOutcome {
  added: number;
  /** Already a client, or earlier in the same file. */
  duplicates: number;
  /** Every row that was not added, duplicates included, in file order. */
  notAdded: RejectedRow[];
  /** Did not fit the plan's client limit. */
  overLimit: number;
  /** Set when the import stopped before the end of the file. */
  stopped: 'by_agent' | 'by_error' | null;
}

export const NOT_REACHED =
  'The import stopped before this row. Import the file again to finish; people already added are skipped';

export function batchRows(rows: readonly ImportRow[]): ImportRow[][] {
  const batches: ImportRow[][] = [];
  let current: ImportRow[] = [];
  let chars = 0;
  for (const row of rows) {
    const size = JSON.stringify(row).length;
    if (
      current.length === IMPORT_BATCH_ROWS ||
      (current.length && chars + size > MAX_BATCH_CHARS)
    ) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(row);
    chars += size;
  }
  if (current.length) batches.push(current);
  return batches;
}

/** Calls to fingerprint existing clients before giving up: 80 clients each. */
const MAX_PREPARING = 100;
const MAX_RETRIES = 3;

const REASONS = {
  duplicate: 'Already one of your clients, or listed twice in this file',
  over_limit: "Did not fit your plan's client limit",
  invalid: 'Could not be read',
  failed: 'Could not be saved',
} as const;

function statusOf(error: unknown): { status: number | null; retryAfter?: number } {
  if (!error || typeof error !== 'object') return { status: null };
  const e = error as { status?: unknown; retryAfterSeconds?: unknown };
  return {
    status: typeof e.status === 'number' ? e.status : null,
    retryAfter: typeof e.retryAfterSeconds === 'number' ? e.retryAfterSeconds : undefined,
  };
}

/**
 * Sends the rows batch by batch. Never throws: whatever happens, the outcome
 * says how many were added and why each of the others was not.
 *
 * A request with no answer, a 5xx or a 429 is sent again; the function answers
 * a repeat with the same result, so nobody is added or counted twice.
 */
export async function runContactImport(
  rows: readonly ImportRow[],
  options: Omit<ImportBatchRequest, 'rows'> & {
    send: (request: ImportBatchRequest) => Promise<ImportBatchResponse>;
    onProgress?: (processed: number) => void;
    shouldStop?: () => boolean;
    onError?: (error: unknown) => void;
    sleep?: (ms: number) => Promise<void>;
  }
): Promise<ImportOutcome> {
  const { send, onProgress, shouldStop, onError, importId, relationship, dateOrder } = options;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const outcome: ImportOutcome = {
    added: 0,
    duplicates: 0,
    notAdded: [],
    overLimit: 0,
    stopped: null,
  };

  const sendBatch = async (
    batch: ImportRow[]
  ): Promise<Extract<ImportBatchResponse, { status: 'done' }>['results'] | 'by_agent'> => {
    let preparing = 0;
    let retries = 0;
    for (;;) {
      if (shouldStop?.()) return 'by_agent';
      try {
        const answer = await send({ importId, relationship, dateOrder, rows: batch });
        if (answer.status === 'done') return answer.results;
        retries = 0;
      } catch (error) {
        const { status, retryAfter } = statusOf(error);
        const worthRetrying = status === null || status === 429 || status >= 500;
        if (!worthRetrying || ++retries > MAX_RETRIES) throw error;
        await sleep(status === 429 ? Math.min(retryAfter ?? 30, 60) * 1000 : 1000 * 2 ** retries);
        continue;
      }
      if (++preparing > MAX_PREPARING) throw new Error('Existing clients are still being checked');
    }
  };

  const batches = batchRows(rows);
  let processed = 0;
  for (let i = 0; i < batches.length; i++) {
    let results: Awaited<ReturnType<typeof sendBatch>>;
    try {
      results = await sendBatch(batches[i]);
    } catch (error) {
      onError?.(error);
      results = [];
      outcome.stopped = 'by_error';
    }
    if (results === 'by_agent') outcome.stopped = 'by_agent';
    if (outcome.stopped || results === 'by_agent') {
      for (const row of batches.slice(i).flat()) {
        outcome.notAdded.push({ row: row.row, reason: NOT_REACHED });
      }
      break;
    }
    const byRow = new Map(results.map((r) => [r.row, r]));
    for (const { row } of batches[i]) {
      const result = byRow.get(row);
      if (result?.status === 'added') {
        outcome.added++;
        continue;
      }
      if (result?.status === 'duplicate') outcome.duplicates++;
      if (result?.status === 'over_limit') outcome.overLimit++;
      outcome.notAdded.push({
        row,
        reason: result?.reason ?? REASONS[(result?.status as keyof typeof REASONS) ?? 'failed'],
      });
    }
    processed += batches[i].length;
    onProgress?.(processed);
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// Files the agent downloads
// ---------------------------------------------------------------------------

/**
 * The rows that were not added, with their original columns and a reason, so
 * the agent can fix them in place and import that file.
 */
export function buildRejectsCsv(file: ParsedFile, rejected: readonly RejectedRow[]): string {
  const cells = new Map(file.records.map((r) => [r.row, r.cells]));
  // A file that is itself a corrected rejects file already has the column.
  const old = file.headers.indexOf(REASON_HEADER);
  const keep = (row: string[]) => (old < 0 ? row : row.filter((_, i) => i !== old));
  const width = file.headers.length;
  return toCsv([
    [REASON_HEADER, ...keep(file.headers)],
    ...[...rejected]
      .sort((a, b) => a.row - b.row)
      .map(({ row, reason }) => {
        const source = cells.get(row) ?? [];
        const padded = Array.from(
          { length: Math.max(width, source.length) },
          (_, i) => source[i] ?? ''
        );
        return [reason, ...keep(padded)];
      }),
  ]);
}

/** Also the first columns of the client export (contactExport.ts), so it can be imported back. */
export const TEMPLATE_HEADERS = [
  'First name',
  'Last name',
  'Email',
  'Phone',
  'Birthday',
  'Closing date',
  'Tags',
  'Address',
  'City',
  'State',
  'ZIP',
  'Notes',
];

export const TEMPLATE_CSV = toCsv([
  TEMPLATE_HEADERS,
  [
    'Dana',
    'Example',
    'dana@example.com',
    '512-555-0142',
    '5/14/1980',
    '8/20/2021',
    'buyer; first home',
    '12 Oak St',
    'Austin',
    'TX',
    '78701',
    'Two kids, loves gardening',
  ],
  ['Sam', 'Example', '', '512-555-0143', '11/3', '', 'sphere', '', '', '', '', ''],
]);

export function downloadCsv(name: string, csv: string): void {
  // The byte-order mark makes Excel read the file as UTF-8.
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
