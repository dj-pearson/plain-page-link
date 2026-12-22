/**
 * Reading a `pg_dump --schema-only` file that somebody handed over (US-695).
 *
 * The file is untrusted input. psql runs backslash commands wherever they
 * appear outside quotes, not only at the start of a line (`SELECT 1 \! rm x`
 * runs a shell), so the dump is never given to psql as a script. It is split
 * into statements here, anything a schema-only pg_dump would not write is
 * refused, and schema-drift.mjs sends each statement to the server hex-encoded,
 * as a role that cannot run programs or read files.
 *
 * No I/O and no dependencies, so vitest covers it directly.
 */

/** The dump cannot be used. The message is written for the person who took it. */
export class DumpRefusedError extends Error {}

const RETAKE =
  'Take it again with: pg_dump --schema-only --schema=public (plain text, not -Fc).';

/** Bytes to text. PowerShell's `>` writes UTF-16, so both byte-order marks are understood. */
export function decodeDump(buffer) {
  if (buffer.subarray(0, 5).toString('latin1') === 'PGDMP') {
    throw new DumpRefusedError(`This is a custom-format dump. ${RETAKE}`);
  }
  let text;
  if (buffer[0] === 0xff && buffer[1] === 0xfe) text = buffer.subarray(2).toString('utf16le');
  else if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) text = buffer.subarray(3).toString('utf8');
  else text = buffer.toString('utf8');
  if (text.includes('\0')) throw new DumpRefusedError(`This is not a plain-text SQL dump. ${RETAKE}`);
  return text.replace(/\r\n/g, '\n');
}

const TOC = /^-- (?:Data for )?Name: (.*); Type: ([A-Z ]+); Schema: (.*?); Owner:/;
const IDENT = /[A-Za-z0-9_$\u0080-\uffff]/;

/**
 * Splits a dump into statements. Each carries the `-- Name: …; Type: …`
 * heading pg_dump wrote above it, which names the object even when the
 * statement later fails to restore.
 *
 * Throws DumpRefusedError on any backslash command other than the
 * \restrict / \unrestrict pair recent pg_dump versions write.
 */
export function splitStatements(text) {
  const statements = [];
  let toc = null;
  let start = 0;
  let words = [];
  let atomicDepth = 0;
  let i = 0;
  const n = text.length;
  let counted = 0;
  let lines = 1;
  /** Line number of a position; positions only move forward. */
  const lineOf = (pos) => {
    for (; counted < pos; counted++) if (text.charCodeAt(counted) === 10) lines++;
    return lines;
  };
  const unterminated = (what, pos) =>
    new DumpRefusedError(`The dump ends inside ${what} that starts on line ${lineOf(pos)}. The file is cut short. ${RETAKE}`);

  while (i < n) {
    const c = text[i];
    const next = text[i + 1];

    if (c === '-' && next === '-') {
      let end = text.indexOf('\n', i);
      if (end === -1) end = n;
      if (words.length === 0) {
        const m = TOC.exec(text.slice(i, end));
        if (m) toc = { name: m[1], type: m[2], schema: m[3] };
        start = end;
      }
      i = end;
      continue;
    }
    if (c === '/' && next === '*') {
      const from = i;
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (text[i] === '/' && text[i + 1] === '*') { depth++; i += 2; }
        else if (text[i] === '*' && text[i + 1] === '/') { depth--; i += 2; }
        else i++;
      }
      if (depth > 0) throw unterminated('a comment', from);
      continue;
    }
    if (c === "'") {
      const from = i;
      const before = text[i - 1];
      const escapes = (before === 'E' || before === 'e') && !(i > 1 && IDENT.test(text[i - 2]));
      i++;
      for (;;) {
        if (i >= n) throw unterminated('a quoted value', from);
        if (escapes && text[i] === '\\') { i += 2; continue; }
        if (text[i] === "'") {
          if (text[i + 1] === "'") { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      words.push("''");
      continue;
    }
    if (c === '"') {
      const from = i;
      i++;
      for (;;) {
        if (i >= n) throw unterminated('a quoted name', from);
        if (text[i] === '"') {
          if (text[i + 1] === '"') { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      words.push('""');
      continue;
    }
    if (c === '$' && !(i > 0 && IDENT.test(text[i - 1]))) {
      const tag = /^\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/.exec(text.slice(i, i + 80));
      if (tag) {
        const close = text.indexOf(tag[0], i + tag[0].length);
        if (close === -1) throw unterminated('a function body', i);
        i = close + tag[0].length;
        words.push('$$');
        continue;
      }
    }
    if (c === '\\') {
      const lineStart = text.lastIndexOf('\n', i) + 1;
      let end = text.indexOf('\n', i);
      if (end === -1) end = n;
      if (i === lineStart && words.length === 0 && /^\\(un)?restrict [A-Za-z0-9]+\s*$/.test(text.slice(i, end))) {
        i = end;
        start = end;
        continue;
      }
      throw new DumpRefusedError(
        `Line ${lineOf(i)} holds a psql backslash command, which can run programs on the computer that loads the file. ` +
          `pg_dump does not write these, so the file was changed or is something else. Nothing was run. ${RETAKE}`
      );
    }
    if (c === ';') {
      if (atomicDepth > 0) { i++; continue; }
      const sql = text.slice(start, i).trim();
      if (sql && words.length) statements.push({ sql, toc, line: lineOf(i) });
      i++;
      start = i;
      words = [];
      continue;
    }
    if (/[A-Za-z_\u0080-\uffff]/.test(c)) {
      let j = i + 1;
      while (j < n && IDENT.test(text[j])) j++;
      const word = text.slice(i, j).toUpperCase();
      // A quote directly after E belongs to the string that follows.
      words.push(word);
      // CREATE FUNCTION … BEGIN ATOMIC …; …; END: its semicolons are inside.
      if (words[0] === 'CREATE' && (words.includes('FUNCTION') || words.includes('PROCEDURE'))) {
        if (word === 'BEGIN' || (word === 'CASE' && atomicDepth > 0)) atomicDepth++;
        else if (word === 'END' && atomicDepth > 0) atomicDepth--;
      }
      i = j;
      continue;
    }
    if (!/\s/.test(c)) words.push(c);
    i++;
  }
  if (words.length) throw unterminated('a statement', start);
  return statements;
}

const CREATABLE =
  /^CREATE (?:OR REPLACE )?(?:UNLOGGED |UNIQUE |CONSTRAINT |MATERIALIZED |RECURSIVE )*(?:TABLE|VIEW|FUNCTION|PROCEDURE|AGGREGATE|TYPE|DOMAIN|SEQUENCE|INDEX|TRIGGER|POLICY|RULE|OPERATOR|CAST|COLLATION|STATISTICS)\b/;
const ALTERABLE =
  /^ALTER (?:MATERIALIZED )?(?:TABLE|VIEW|FUNCTION|PROCEDURE|AGGREGATE|TYPE|DOMAIN|SEQUENCE|INDEX|TRIGGER|POLICY|OPERATOR|COLLATION|STATISTICS)\b/;
const IGNORED =
  /^(?:SET |RESET |COMMENT ON |CREATE SCHEMA |ALTER SCHEMA |CREATE EXTENSION |ALTER DEFAULT PRIVILEGES |CREATE PUBLICATION |ALTER PUBLICATION |CREATE EVENT TRIGGER |ALTER EVENT TRIGGER |SECURITY LABEL |SELECT PG_CATALOG\.SET_CONFIG\()/;

/**
 * 'run' for a statement that defines something this comparison looks at,
 * 'ignore' for one that does not. Throws for row data, and for anything a
 * schema-only dump never contains.
 */
export function classifyStatement(statement) {
  // Leading comments may sit inside the slice; only the first words matter.
  const head = statement.sql
    .replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, '')
    .slice(0, 200)
    .replace(/\s+/g, ' ')
    .toUpperCase();
  if (/^(?:COPY|INSERT|UPDATE|DELETE|MERGE)\b/.test(head) || /^SELECT PG_CATALOG\.(?:SETVAL|LO_)/.test(head)) {
    throw new DumpRefusedError(
      `Line ${statement.line} holds table data. This check only wants the shape of the database, and real people's ` +
        `details should not be copied around. Delete this file. ${RETAKE}`
    );
  }
  if (/^SET STANDARD_CONFORMING_STRINGS\b(?!.*\bON\b)/.test(head)) {
    throw new DumpRefusedError(`The dump uses the old backslash quoting style, which cannot be read safely. ${RETAKE}`);
  }
  if (IGNORED.test(head)) return 'ignore';
  if (/^ALTER /.test(head) && /\sOWNER TO (?:"(?:[^"]|"")+"|[\w$]+)\s*$/i.test(statement.sql)) return 'ignore';
  if (/^GRANT |^REVOKE /.test(head)) {
    // Role membership (no ON) is not part of the schema, and is never applied here.
    // Read in full: a list of columns can push ON past the slice above.
    return !/\sON\s/i.test(statement.sql) || /\sON SCHEMA\s/i.test(statement.sql) ? 'ignore' : 'run';
  }
  if (CREATABLE.test(head) || ALTERABLE.test(head)) return 'run';
  throw new DumpRefusedError(
    `Line ${statement.line} starts with "${head.split(' ').slice(0, 2).join(' ').replace(/[^A-Z_. ]/g, '?')}", ` +
      `which a schema-only dump never contains. Nothing was run. ${RETAKE}`
  );
}

/** Major version of the server the dump came from, or null. */
export function dumpServerMajor(text) {
  const m = /^-- Dumped from database version (\d+)/m.exec(text.slice(0, 4000));
  return m ? Number(m[1]) : null;
}

/** Functions and operator classes that give away an extension, and which one. */
const EXTENSION_MARKS = [
  ['pg_trgm', 'gin_trgm_ops|gist_trgm_ops|similarity'],
  ['uuid-ossp', 'uuid_generate_v[1345]'],
  ['pgcrypto', 'pgp_sym_encrypt|pgp_sym_decrypt|gen_random_bytes|crypt|digest|hmac'],
  ['citext', 'citext'],
  ['vector', 'vector|vector_cosine_ops|vector_l2_ops|vector_ip_ops'],
  ['btree_gin', 'int4_ops|text_ops|uuid_ops'],
  ['unaccent', 'unaccent'],
  ['hstore', 'hstore'],
  ['fuzzystrmatch', 'levenshtein|soundex|metaphone'],
];

/**
 * Extensions the dump leans on and the schema it expects them in. `--schema`
 * dumps never create extensions, so an index using public.gin_trgm_ops would
 * otherwise fail to restore.
 */
export function extensionsUsed(statements) {
  const out = new Map();
  const outside = statements
    // Function bodies are not resolved at restore time; quoted text is not a name.
    .map((s) => s.sql.replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, '').replace(/'(?:[^']|'')*'/g, ''))
    .join('\n');
  for (const [extension, names] of EXTENSION_MARKS) {
    const m = new RegExp(`\\b(public|extensions)\\.(?:${names})\\b`).exec(outside);
    // A function the app itself defines under that name is not the extension's.
    if (m && !new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.(?:${names})\\b`).test(outside)) {
      out.set(extension, m[1]);
    }
  }
  return out;
}

/** `lead_stats(integer, "char")` and the like, spaced as the catalog query spaces it. */
const signature = (name) => name.replace(/\s*,\s*/g, ', ').replace(/^"([^"]+)"/, '$1');

/**
 * The catalog keys a dump heading stands for, so a statement that would not
 * restore is reported as "could not be checked" rather than "missing".
 * Constraint, trigger and policy headings read `table name`.
 */
export function keysForToc(toc) {
  if (!toc) return [];
  const { type, name } = toc;
  const space = name.indexOf(' ');
  const pair = space === -1 ? name : `${name.slice(0, space)}: ${name.slice(space + 1)}`;
  switch (type) {
    case 'TABLE':
      return [`table|${name}`];
    case 'VIEW':
    case 'MATERIALIZED VIEW':
      return [`view|${name}`];
    case 'TYPE':
      return [`enum|${name}`];
    case 'FUNCTION':
    case 'PROCEDURE':
      return [`function|${signature(name)}`];
    case 'DEFAULT':
      return [`column|${name.replace(' ', '.')}`];
    case 'INDEX':
      return [`index|${name}`];
    case 'POLICY':
      return [`policy|${pair}`];
    case 'TRIGGER':
      return [`trigger|${pair}`];
    case 'ROW SECURITY':
      return [`rls|${name}`];
    case 'CONSTRAINT':
    case 'FK CONSTRAINT':
    case 'CHECK CONSTRAINT':
      return [`constraint|${pair}`];
    case 'ACL': {
      const m = /^(TABLE|FUNCTION|PROCEDURE|COLUMN|VIEW) (.*)$/.exec(name);
      if (!m) return [];
      const object =
        m[1] === 'COLUMN' ? `table ${m[2].split('.')[0]}` : m[1] === 'TABLE' || m[1] === 'VIEW' ? `table ${m[2]}` : `function ${signature(m[2])}`;
      return ['anon', 'authenticated', 'service_role'].map((role) => `grant|${object} to ${role}`);
    }
    default:
      return [];
  }
}
