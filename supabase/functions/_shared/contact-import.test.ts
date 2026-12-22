import { describe, it, expect } from 'vitest';
import {
  checkImportRow,
  parseImportDate,
  splitName,
  type DateOrder,
  type ImportField,
} from './contact-import';

const TODAY = new Date('2026-12-21T12:00:00Z');
const check = (row: Partial<Record<ImportField, unknown>>, dateOrder: DateOrder = 'mdy') =>
  checkImportRow(row, { dateOrder, today: TODAY });
const errorsOf = (row: Partial<Record<ImportField, unknown>>, order?: DateOrder) => {
  const result = check(row, order);
  return result.ok ? [] : result.errors;
};
const contactOf = (row: Partial<Record<ImportField, unknown>>, order?: DateOrder) => {
  const result = check(row, order);
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.contact;
};

describe('parseImportDate', () => {
  it.each([
    ['5/14/1980', '1980-05-14'],
    ['05-14-1980', '1980-05-14'],
    ['5.14.80', '1980-05-14'],
    ['5/14/12', '2012-05-14'],
    ['1980-05-14', '1980-05-14'],
    ['1980-05-14T00:00:00.000Z', '1980-05-14'],
    ['5/14/1980 0:00', '1980-05-14'],
    ['May 14, 1980', '1980-05-14'],
    ['Wednesday, May 14, 1980', '1980-05-14'],
    ['Sept. 3rd, 1980', '1980-09-03'],
    ['14 May 1980', '1980-05-14'],
    ['14-May-80', '1980-05-14'],
    ['2/29/1984', '1984-02-29'],
  ])('reads %s', (input, date) => {
    expect(parseImportDate(input)).toEqual({ ok: true, value: { date, year_known: true } });
  });

  it.each([
    ['5/14', '2000-05-14'],
    ['May 14', '2000-05-14'],
    ['14-May', '2000-05-14'],
    ['--05-14', '2000-05-14'],
    ['1604-05-14', '2000-05-14'],
    ['2/29', '2000-02-29'],
  ])('reads %s without a year', (input, date) => {
    expect(parseImportDate(input)).toEqual({ ok: true, value: { date, year_known: false } });
  });

  it.each(['2/30/1980', '2/29/1981', '13/32/1980', '0/5/1980', '1900-01-00', '4/31'])(
    'refuses the impossible %s',
    (input) => {
      expect(parseImportDate(input)).toEqual({ ok: false, problem: 'impossible' });
    }
  );

  // May-80 could be a month and a day or a month and a year; 29355 is Excel's day count.
  it.each(['soon', '29355', 'May-80', 'May 1980', '5/14/198', '5/14-1980', 'Marchand 3', '1/2/3/4'])(
    'refuses the unreadable %s',
    (input) => {
      expect(parseImportDate(input)).toEqual({ ok: false, problem: 'unreadable' });
    }
  );

  it('reads an ambiguous date only in the order it is told', () => {
    expect(parseImportDate('5/6/1980', 'mdy')).toMatchObject({ value: { date: '1980-05-06' } });
    expect(parseImportDate('5/6/1980', 'dmy')).toMatchObject({ value: { date: '1980-06-05' } });
  });

  it('refuses a date in the other order instead of switching silently', () => {
    expect(parseImportDate('14/05/1980', 'mdy')).toEqual({ ok: false, problem: 'other_order' });
    expect(parseImportDate('05/14/1980', 'dmy')).toEqual({ ok: false, problem: 'other_order' });
  });
});

describe('splitName', () => {
  it.each([
    ['Dana Lee', 'Dana', 'Lee'],
    ['Lee, Dana', 'Dana', 'Lee'],
    ['Dana & Sam Lee', 'Dana & Sam', 'Lee'],
    ['Dana Lee, Jr.', 'Dana', 'Lee Jr.'],
    ['Cher', 'Cher', ''],
  ])('splits %s', (full, first, last) => {
    expect(splitName(full)).toEqual({ first, last });
  });
});

describe('checkImportRow', () => {
  it('converts a whole row', () => {
    expect(
      contactOf({
        name: ' Dana  Lee ',
        email: 'Dana@Example.com',
        phone: '(512) 555-0142',
        tags: 'buyer; Buyer, VIP',
        birthday: '5/14',
        closing_date: '8/20/2021',
        address: '12 Oak St\nUnit 3',
        notes: 'Two kids.\r\nLoves dogs.',
      })
    ).toEqual({
      first_name: 'Dana',
      last_name: 'Lee',
      email: 'dana@example.com',
      phone: '(512) 555-0142',
      tags: ['buyer', 'VIP'],
      address: '12 Oak St, Unit 3',
      city: null,
      state: null,
      zip_code: null,
      notes: 'Two kids.\nLoves dogs.',
      key_dates: [
        {
          kind: 'birthday',
          label: 'Birthday',
          event_date: '2000-05-14',
          year_known: false,
          recurs_annually: true,
        },
        {
          kind: 'home_anniversary',
          label: 'Home anniversary',
          event_date: '2021-08-20',
          year_known: true,
          recurs_annually: true,
        },
      ],
    });
  });

  it('keeps a closing still ahead as a one-off closing', () => {
    expect(contactOf({ name: 'A', closing_date: '1/15/2027' }).key_dates).toEqual([
      expect.objectContaining({ kind: 'closing', recurs_annually: false }),
    ]);
  });

  it('puts a two-digit birthday that would be in the future in the last century', () => {
    expect(contactOf({ name: 'A', birthday: '5/14/28' }).key_dates[0].event_date).toBe('1928-05-14');
    expect(errorsOf({ name: 'A', birthday: '5/14/2028' })[0]).toContain('in the future');
  });

  it('treats N/A and a dash as nothing', () => {
    expect(contactOf({ name: 'A', email: 'N/A', phone: '-', birthday: 'none' })).toMatchObject({
      email: null,
      phone: null,
      key_dates: [],
    });
  });

  it('uses the surname when there is no first name, and refuses no name at all', () => {
    expect(contactOf({ last_name: 'Lee' })).toMatchObject({ first_name: 'Lee', last_name: null });
    expect(errorsOf({ email: 'a@b.co' })).toEqual(['Name is missing']);
  });

  it.each([
    [{ email: 'a@b.co; c@d.co' }, /not one email address/],
    [{ email: 'nobody' }, /not one email address/],
    [{ phone: '512-555-0142 / 512-555-0199' }, /not one phone number/],
    [{ phone: '5.12555E+09' }, /not one phone number/],
    [{ phone: '123' }, /not one phone number/],
    [{ phone: `enc:v1:${'A'.repeat(60)}` }, /not one phone number/],
    [{ notes: 'x'.repeat(10001) }, /Notes is longer/],
    [{ tags: 'y'.repeat(51) }, /tag is longer/],
    [{ birthday: '14/05/1980' }, /day first/],
    [{ birthday: '2/30/1980' }, /not a real date/],
  ])('refuses %j', (row, message) => {
    expect(errorsOf({ name: 'A', ...row }).join()).toMatch(message);
  });

  it('removes what Postgres cannot store and ignores values that are not text', () => {
    expect(contactOf({ name: 'Da\u0000na\ud800', notes: 7 })).toMatchObject({
      first_name: 'Dana',
      notes: null,
    });
  });
});
