/**
 * Importing past clients from a spreadsheet (US-700): the shape of a row and
 * the rules it must meet.
 *
 * The browser uses this to preview the file and the import-contacts function
 * uses the same code to decide what is stored, so a row the agent was told is
 * fine is not refused by the server, and a request that skipped the browser is
 * held to the same rules. Both sides take the row as the agent typed it, dates
 * included; the server never trusts a value the browser already converted.
 *
 * Pure: no Deno globals and no I/O, so vitest and the browser bundle can both
 * load it.
 */
import { normalisePhoneForLookup } from './spam-guard.ts';

/** Rows per request. Each request is one database transaction. */
export const IMPORT_BATCH_ROWS = 100;

/** Longest request body import-contacts reads, in characters. */
export const IMPORT_MAX_BODY_CHARS = 2_000_000;

export const IMPORT_FIELDS = [
  'name',
  'first_name',
  'last_name',
  'email',
  'phone',
  'tags',
  'birthday',
  'closing_date',
  'address',
  'city',
  'state',
  'zip_code',
  'notes',
] as const;

export type ImportField = (typeof IMPORT_FIELDS)[number];

/** One person, every value as written in the file. `row` is its line there. */
export type ImportRow = { row: number } & Partial<Record<ImportField, string>>;

/** 'mdy' reads 5/6/1980 as May 6; 'dmy' as 5 June. */
export type DateOrder = 'mdy' | 'dmy';

/** contacts.relationship's CHECK list. */
export const IMPORT_RELATIONSHIPS = [
  'active_buyer',
  'active_seller',
  'past_client',
  'sphere',
  'prospect',
  'referral_partner',
  'vendor',
] as const;

export interface ImportKeyDate {
  kind: 'birthday' | 'home_anniversary' | 'closing';
  label: string;
  /** YYYY-MM-DD; the year is a placeholder when year_known is false. */
  event_date: string;
  year_known: boolean;
  recurs_annually: boolean;
}

export interface ImportContact {
  first_name: string;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  tags: string[];
  address: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
  notes: string | null;
  key_dates: ImportKeyDate[];
}

export type RowCheck = { ok: true; contact: ImportContact } | { ok: false; errors: string[] };

const MAX_LENGTH: Record<'address' | 'city' | 'state' | 'zip_code' | 'notes', number> = {
  address: 500,
  city: 100,
  state: 50,
  zip_code: 20,
  notes: 10000,
};
const FIELD_LABEL: Record<keyof typeof MAX_LENGTH, string> = {
  address: 'Address',
  city: 'City',
  state: 'State',
  zip_code: 'ZIP code',
  notes: 'Notes',
};
const MAX_NAME = 100;
const MAX_EMAIL = 320;
const MAX_PHONE = 40;
const MAX_TAGS = 20;
const MAX_TAG = 50;

/** Postgres text cannot hold NUL, and jsonb refuses half of a surrogate pair. */
function printable(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\p{Surrogate}/gu, '')
    .trim();
}

const oneLine = (value: unknown): string => printable(value).replace(/\s+/g, ' ');

/** What people put in a cell they have no answer for. */
const blankIfPlaceholder = (value: string): string =>
  /^(?:n\/?a|none|null|unknown|-+)$/i.test(value) ? '' : value;

const quoted = (value: string): string =>
  `"${value.length > 40 ? `${value.slice(0, 40)}…` : value}"`;

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

/** Stands in for the year when there is none. A leap year, so Feb 29 is a real date. */
const PLACEHOLDER_YEAR = 2000;

export interface ParsedImportDate {
  /** YYYY-MM-DD */
  date: string;
  year_known: boolean;
}

export type DateResult =
  | { ok: true; value: ParsedImportDate }
  /** `other_order`: it would be a date if day and month were the other way round. */
  | { ok: false; problem: 'unreadable' | 'impossible' | 'other_order' };

function monthFromName(word: string): number | null {
  const w = word.toLowerCase();
  const index = MONTHS.indexOf(w.slice(0, 3));
  if (index < 0) return null;
  // "Sept" and any longer prefix of the real name; not "Marchand".
  return MONTH_NAMES[index].startsWith(w) ? index + 1 : null;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** Excel's rule: 00-29 are this century, 30-99 the last one. */
function fullYear(text: string): number {
  const n = Number(text);
  if (text.length > 2) return n;
  return n < 30 ? 2000 + n : 1900 + n;
}

function build(month: number, day: number, year: number | null): DateResult {
  const y = year ?? PLACEHOLDER_YEAR;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(y, month)) {
    return { ok: false, problem: 'impossible' };
  }
  return {
    ok: true,
    value: { date: `${y}-${pad(month)}-${pad(day)}`, year_known: year !== null },
  };
}

/**
 * Reads one date: 5/14/1980, 5-14-80, 1980-05-14, May 14, 1980, 14-May-80, or
 * without a year 5/14, May 14 and --05-14 (Google Contacts).
 *
 * Numeric dates are read strictly in `order`. 14/05/1980 in a month-first file
 * is refused rather than quietly read the other way: the same file will have a
 * 05/06/1980 that cannot be told apart, so one readable date means the setting
 * is wrong. "May-80" is refused too, since it could be a day or a year.
 */
export function parseImportDate(input: string, order: DateOrder = 'mdy'): DateResult {
  const text = oneLine(input)
    .replace(/[T ]\d{1,2}:\d{2}.*$/, '') // Excel's "5/14/1980 0:00"
    .replace(/^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i, '');

  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (m) {
    // Apple and Outlook write 1604 for a birthday saved without its year.
    const year = m[1] === '1604' ? null : Number(m[1]);
    return build(Number(m[2]), Number(m[3]), year);
  }

  m = /^--(\d{1,2})-(\d{1,2})$/.exec(text);
  if (m) return build(Number(m[1]), Number(m[2]), null);

  m = /^(\d{1,2})([-/.])(\d{1,2})(?:\2(\d{4}|\d{2}))?$/.exec(text);
  if (m) {
    const [first, second] = [Number(m[1]), Number(m[3])];
    const year = m[4] ? fullYear(m[4]) : null;
    const [month, day] = order === 'mdy' ? [first, second] : [second, first];
    const result = build(month, day, year);
    if (!result.ok && month > 12 && build(day, month, year).ok) {
      return { ok: false, problem: 'other_order' };
    }
    return result;
  }

  m = /^([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}|'?\d{2}))?$/i.exec(text);
  const monthFirst = m ? monthFromName(m[1]) : null;
  if (m && monthFirst) {
    return build(monthFirst, Number(m[2]), m[3] ? fullYear(m[3].replace("'", '')) : null);
  }

  m = /^(\d{1,2})(?:st|nd|rd|th)?[- ](?:of )?([a-z]{3,9})\.?(?:,?[- ](\d{4}|'?\d{2}))?$/i.exec(text);
  const monthSecond = m ? monthFromName(m[2]) : null;
  if (m && monthSecond) {
    return build(monthSecond, Number(m[1]), m[3] ? fullYear(m[3].replace("'", '')) : null);
  }

  return { ok: false, problem: 'unreadable' };
}

function dateProblem(
  label: string,
  raw: string,
  problem: 'unreadable' | 'impossible' | 'other_order',
  order: DateOrder
): string {
  if (problem === 'other_order') {
    return order === 'mdy'
      ? `${label} ${quoted(raw)} has the day first. Dates in this file are read month first, like 5/14/1980`
      : `${label} ${quoted(raw)} has the month first. Dates in this file are read day first, like 14/5/1980`;
  }
  if (problem === 'impossible') return `${label} ${quoted(raw)} is not a real date`;
  return `${label} ${quoted(raw)} could not be read. Use a date like ${
    order === 'mdy' ? '5/14/1980 or 5/14' : '14/5/1980 or 14/5'
  }`;
}

const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

function birthday(
  raw: string,
  order: DateOrder,
  today: Date
): { keyDate: ImportKeyDate } | { error: string } {
  const parsed = parseImportDate(raw, order);
  // `=== false`: the functions are not strict TS, where `!` does not narrow.
  if (parsed.ok === false) return { error: dateProblem('Birthday', raw, parsed.problem, order) };
  let { date } = parsed.value;
  const { year_known } = parsed.value;
  if (year_known) {
    const future = date > isoDay(today);
    // A two-digit year that lands in the future was the last century.
    if (future && !/\d{4}/.test(raw)) date = `${Number(date.slice(0, 4)) - 100}${date.slice(4)}`;
    else if (future) return { error: `Birthday ${quoted(raw)} is in the future` };
    if (date < '1900-01-01') return { error: `Birthday ${quoted(raw)} is not a likely year` };
  }
  return {
    keyDate: {
      kind: 'birthday',
      label: 'Birthday',
      event_date: date,
      year_known,
      recurs_annually: true,
    },
  };
}

/**
 * A closing that has happened is stored as a home anniversary, which comes
 * round every year: a one-off "closing" in the past would never remind the
 * agent of anything. One still ahead is a closing.
 */
function closing(
  raw: string,
  order: DateOrder,
  today: Date
): { keyDate: ImportKeyDate } | { error: string } {
  const parsed = parseImportDate(raw, order);
  if (parsed.ok === false) {
    return { error: dateProblem('Closing date', raw, parsed.problem, order) };
  }
  const { date, year_known } = parsed.value;
  if (year_known) {
    const year = Number(date.slice(0, 4));
    if (year < 1900 || year > today.getUTCFullYear() + 10) {
      return { error: `Closing date ${quoted(raw)} is not a likely year` };
    }
    if (date > isoDay(today)) {
      return {
        keyDate: {
          kind: 'closing',
          label: 'Closing date',
          event_date: date,
          year_known: true,
          recurs_annually: false,
        },
      };
    }
  }
  return {
    keyDate: {
      kind: 'home_anniversary',
      label: 'Home anniversary',
      event_date: date,
      year_known,
      recurs_annually: true,
    },
  };
}

// ---------------------------------------------------------------------------
// Names and tags
// ---------------------------------------------------------------------------

/** "Dana Lee", "Lee, Dana" and "Dana Lee, Jr." into first and last. */
export function splitName(full: string): { first: string; last: string } {
  let name = oneLine(full);
  const comma = name.indexOf(',');
  if (comma > 0) {
    const before = name.slice(0, comma).trim();
    const after = name.slice(comma + 1).trim();
    if (/^(?:jr|sr|ii|iii|iv|md|phd|esq|cpa)\.?$/i.test(after)) {
      const base = splitName(before);
      return base.last
        ? { first: base.first, last: `${base.last} ${after}` }
        : { first: base.first, last: after };
    }
    if (after) return { first: after, last: before };
    name = before;
  }
  const space = name.lastIndexOf(' ');
  return space < 0
    ? { first: name, last: '' }
    : { first: name.slice(0, space), last: name.slice(space + 1) };
}

function splitTags(value: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of value.split(/[,;|\n]/)) {
    const tag = oneLine(part);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
  }
  return tags;
}

// ---------------------------------------------------------------------------
// A whole row
// ---------------------------------------------------------------------------

/** Checks one row and converts it to what is stored, or says what is wrong with it. */
export function checkImportRow(
  row: Partial<Record<ImportField, unknown>>,
  options: { dateOrder: DateOrder; today: Date }
): RowCheck {
  const errors: string[] = [];

  let first = oneLine(row.first_name);
  let last = oneLine(row.last_name);
  if (!first && !last) ({ first, last } = splitName(oneLine(row.name)));
  // Only a surname: it is still a name, and first_name is the required column.
  if (!first && last) [first, last] = [last, ''];
  if (!first) errors.push('Name is missing');
  if (first.length > MAX_NAME || last.length > MAX_NAME) {
    errors.push(`Name is longer than ${MAX_NAME} characters`);
  }

  // Lowercased, as the add form does.
  const email = blankIfPlaceholder(oneLine(row.email)).toLowerCase();
  if (email && (email.length > MAX_EMAIL || !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;".]+$/.test(email))) {
    errors.push(`Email ${quoted(email)} is not one email address`);
  }

  const phone = blankIfPlaceholder(oneLine(row.phone));
  if (
    phone &&
    // Excel turns a long number into 5.12555E+09, which has lost digits.
    (/\de\+?\d/i.test(phone) || phone.length > MAX_PHONE || !normalisePhoneForLookup(phone))
  ) {
    errors.push(`Phone ${quoted(phone)} is not one phone number`);
  }

  const tags = splitTags(printable(row.tags));
  if (tags.length > MAX_TAGS) errors.push(`More than ${MAX_TAGS} tags`);
  if (tags.some((tag) => tag.length > MAX_TAG)) {
    errors.push(`A tag is longer than ${MAX_TAG} characters`);
  }

  const text = {
    address: printable(row.address).replace(/\s*\n\s*/g, ', '),
    city: oneLine(row.city),
    state: oneLine(row.state),
    zip_code: oneLine(row.zip_code),
    notes: printable(row.notes),
  };
  for (const key of Object.keys(MAX_LENGTH) as (keyof typeof MAX_LENGTH)[]) {
    if (text[key].length > MAX_LENGTH[key]) {
      errors.push(`${FIELD_LABEL[key]} is longer than ${MAX_LENGTH[key]} characters`);
    }
  }

  const keyDates: ImportKeyDate[] = [];
  const rawBirthday = blankIfPlaceholder(oneLine(row.birthday));
  const rawClosing = blankIfPlaceholder(oneLine(row.closing_date));
  for (const result of [
    rawBirthday ? birthday(rawBirthday, options.dateOrder, options.today) : null,
    rawClosing ? closing(rawClosing, options.dateOrder, options.today) : null,
  ]) {
    if (!result) continue;
    if ('error' in result) errors.push(result.error);
    else keyDates.push(result.keyDate);
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    contact: {
      first_name: first,
      last_name: last || null,
      email: email || null,
      phone: phone || null,
      tags,
      address: text.address || null,
      city: text.city || null,
      state: text.state || null,
      zip_code: text.zip_code || null,
      notes: text.notes || null,
      key_dates: keyDates,
    },
  };
}
