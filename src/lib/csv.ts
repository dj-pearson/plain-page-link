/**
 * Reading and writing CSV text, shared by the listing and client importers and
 * the exports. Apart from both importers so neither pulls the other's code in.
 */

/**
 * RFC 4180 records: quoted fields may hold commas, doubled quotes and line
 * breaks. A quote inside an unquoted field is kept as a literal character. A
 * leading byte-order mark is dropped, and a record whose every field is blank
 * (a trailing newline, a spacer row) is skipped.
 */
export function parseCsvRecords(text: string): string[][] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let inQuotes = false;

  const endRecord = () => {
    record.push(field);
    field = '';
    if (record.some((value) => value.trim() !== '')) records.push(record);
    record = [];
  };

  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (inQuotes) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      // Only a quote that opens the field starts quote mode. A stray one
      // inside an unquoted field (12" tiles) is a literal; treating it as an
      // opener would swallow every following row into this field.
      inQuotes = true;
    } else if (char === ',') {
      record.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++;
      endRecord();
    } else {
      field += char;
    }
  }
  if (field !== '' || record.length > 0) endRecord();
  return records;
}

/** Text a spreadsheet would run as a formula if it opened a cell with it. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One CSV cell: quoted when it holds a comma, quote or newline, and prefixed
 * with an apostrophe when it starts like a formula — text other people typed,
 * opened in a spreadsheet, must not execute. A number is a number: -5 stays -5.
 */
export function csvCell(value: string | number): string {
  if (typeof value === 'number') return String(value);
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Undoes csvCell's apostrophe, so a file we wrote can be read back ("'+1 512…"). */
export function stripFormulaGuard(value: string): string {
  return value.startsWith("'") && FORMULA_START.test(value.slice(1)) ? value.slice(1) : value;
}

/** Rows as a CSV file's text, CRLF-terminated as spreadsheets expect. */
export function toCsv(rows: readonly (readonly (string | number)[])[]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
