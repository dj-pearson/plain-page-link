/**
 * Comparing two schema catalogs and saying what to do about it (US-695).
 *
 * "Expected" is the database the migrations build; "actual" is production,
 * restored from its dump. Both are Maps from `kind|name` to the rows
 * schema-catalog.sql returns. No I/O, so vitest covers it directly.
 */

export const keyOf = (item) => `${item.kind}|${item.name}`;

export function catalogMap(rows) {
  return new Map(rows.map((row) => [keyOf(row), row]));
}

const stable = (value) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? `{${Object.keys(value).sort().map((k) => `${k}:${stable(value[k])}`).join(',')}}`
    : JSON.stringify(value);

const fingerprint = (item) => (item ? stable(item.def) : null);

/**
 * Which migration last touched each object, learnt by looking at the database
 * after every file rather than by reading SQL text, so objects made inside a
 * DO block or renamed on the way are attributed correctly too.
 */
export class SchemaHistory {
  constructor() {
    /** key -> [{ migration, print }], print null where the migration removed it. */
    this.steps = new Map();
    this.migrations = [];
    this.previous = new Map();
  }

  observe(migration, catalog) {
    this.migrations.push(migration);
    for (const [key, item] of catalog) {
      const print = fingerprint(item);
      if (fingerprint(this.previous.get(key)) !== print) this.#add(key, migration, print);
    }
    for (const key of this.previous.keys()) if (!catalog.has(key)) this.#add(key, migration, null);
    this.previous = catalog;
  }

  #add(key, migration, print) {
    const steps = this.steps.get(key);
    if (steps) steps.push({ migration, print });
    else this.steps.set(key, [{ migration, print }]);
  }

  /** The first migration after which the object existed. */
  createdBy(key) {
    return this.steps.get(key)?.find((s) => s.print !== null)?.migration ?? null;
  }

  /** The migration that removed it for good, or null if none did. */
  removedBy(key) {
    const last = this.steps.get(key)?.at(-1);
    return last && last.print === null ? last.migration : null;
  }

  /** The last migration that created, changed or removed it. */
  lastTouched(key) {
    return this.steps.get(key)?.at(-1)?.migration ?? null;
  }

  /** The migration that replaced this exact version, when production still has an older one. */
  replacedBy(key, item) {
    const steps = this.steps.get(key) ?? [];
    const print = fingerprint(item);
    for (let i = steps.length - 2; i >= 0; i--) if (steps[i].print === print) return steps[i + 1].migration;
    return null;
  }
}

const minus = (a, b) => a.filter((x) => !b.includes(x));

/**
 * What a role can do in production that the migrations do not give it (more),
 * and the other way round (less). A column that one side does not have is not
 * a difference in rights; the missing column is reported on its own.
 */
export function grantDifference(expected, actual, hasColumn) {
  const table = expected.name.startsWith('table ') ? expected.parent : null;
  const shared = (cols) => (table ? cols.filter((c) => hasColumn(table, c)) : cols);
  const more = [];
  const less = [];
  const rights = new Set([
    ...expected.def.can, ...actual.def.can,
    ...Object.keys(expected.def.columns), ...Object.keys(actual.def.columns),
  ]);
  for (const right of [...rights].sort()) {
    const wantAll = expected.def.can.includes(right);
    const haveAll = actual.def.can.includes(right);
    if (wantAll && haveAll) continue;
    const want = shared(expected.def.columns[right] ?? []);
    const have = shared(actual.def.columns[right] ?? []);
    if (haveAll) {
      more.push(want.length ? `${right} on every column instead of ${want.length}` : right);
    } else if (wantAll) {
      less.push(have.length ? `${right} on ${have.length} columns instead of all` : right);
    } else {
      const extra = minus(have, want);
      const gone = minus(want, have);
      if (extra.length) more.push(`${right} on ${extra.join(', ')}`);
      if (gone.length) less.push(`${right} on ${gone.join(', ')}`);
    }
  }
  return { more, less };
}

const WORDS = {
  type: 'type', required: 'required', default: 'default value', generated: 'computed column', identity: 'auto-number',
  enabled: 'on/off', definition: 'definition', query: 'query', options: 'options', arguments: 'arguments', returns: 'return type',
  language: 'language', security_definer: 'runs with owner rights', volatility: 'volatility', strict: 'null handling',
  settings: 'settings (search_path)', body: 'code', command: 'command', permissive: 'permissive', roles: 'roles',
  using: 'read condition', check: 'write condition', values: 'values',
};

function changedParts(expected, actual) {
  return Object.keys(expected.def)
    .filter((k) => stable(expected.def[k]) !== stable(actual.def[k]))
    .map((k) => WORDS[k] ?? k);
}

/** The definition without the object's own name, to spot the same rule under another name. */
function anonymous(item) {
  if (item.kind === 'index') return item.def.definition.replace(/^(CREATE (?:UNIQUE )?INDEX )(?:"(?:[^"]|"")+"|\S+) /, '$1');
  if (item.kind === 'constraint') return item.def.definition;
  return null;
}

/** Things that belong to something else and are not worth listing when that is missing. */
const CHILD_KINDS = new Set(['rls', 'column', 'policy', 'trigger', 'index', 'constraint', 'grant']);

/**
 * @param expected Map from the migrations
 * @param actual   Map from production's dump
 * @param options.unverified keys whose statements would not restore
 * @param options.history    SchemaHistory
 * @param options.usage      { table(name), rpc(name), column(table, name) } -> file list
 */
export function compareSchemas(expected, actual, { unverified = new Set(), history = new SchemaHistory(), usage } = {}) {
  const used = usage ?? { table: () => [], rpc: () => [], column: () => [] };
  const findings = [];
  const add = (finding) => findings.push(finding);
  const parentKey = (item) => {
    if (item.kind === 'grant' && item.name.startsWith('function ')) return `function|${item.parent}`;
    return expected.has(`view|${item.parent}`) || actual.has(`view|${item.parent}`) ? `view|${item.parent}` : `table|${item.parent}`;
  };
  const hasColumn = (table, column) => expected.has(`column|${table}.${column}`) && actual.has(`column|${table}.${column}`);
  const isUnverified = (item) => unverified.has(keyOf(item)) || (CHILD_KINDS.has(item.kind) && unverified.has(parentKey(item)));

  // The same index or constraint under another name is not missing.
  const renamed = new Map();
  const spare = new Map();
  for (const [key, item] of actual) {
    const def = anonymous(item);
    if (def && !expected.has(key)) spare.set(`${item.kind}|${item.parent}|${def}`, item);
  }
  for (const [key, item] of expected) {
    const def = anonymous(item);
    if (!def || actual.has(key)) continue;
    const id = `${item.kind}|${item.parent}|${def}`;
    if (spare.has(id)) {
      renamed.set(key, spare.get(id));
      renamed.set(keyOf(spare.get(id)), item);
      spare.delete(id);
    }
  }

  /** True when production has the object exactly as the migrations leave it. */
  const matches = (key) => {
    const want = expected.get(key);
    const have = actual.get(key);
    if (!want) return !have;
    if (renamed.has(key)) return true;
    if (!have) return false;
    if (want.kind === 'grant') {
      const { more, less } = grantDifference(want, have, hasColumn);
      return more.length === 0 && less.length === 0;
    }
    return stable(want.def) === stable(have.def);
  };

  for (const [key, item] of expected) {
    const base = { kind: item.kind, name: item.name, parent: item.parent, migration: history.createdBy(key), usedIn: [] };
    if (!actual.has(key)) {
      if (renamed.has(key)) {
        add({ ...base, group: 'renamed', note: `production calls it ${renamed.get(key).name.split(': ').pop()}` });
        continue;
      }
      if (CHILD_KINDS.has(item.kind) && !actual.has(parentKey(item))) continue;
      if (isUnverified(item)) {
        add({ ...base, group: 'unchecked', note: 'it is in the dump but would not restore here' });
        continue;
      }
      if (item.kind === 'table' || item.kind === 'view') base.usedIn = used.table(item.name);
      else if (item.kind === 'function') base.usedIn = used.rpc(item.name.split('(')[0]);
      else if (item.kind === 'column') base.usedIn = used.column(item.parent, item.name.slice(item.parent.length + 1));
      const group = item.kind === 'policy' || item.kind === 'rls' ? 'security' : base.usedIn.length ? 'needed' : 'missing';
      add({ ...base, group, status: 'missing' });
      continue;
    }
    if (matches(key)) continue;
    if (isUnverified(item)) {
      add({ ...base, group: 'unchecked', note: 'part of it would not restore here' });
      continue;
    }
    const have = actual.get(key);
    const touched = history.replacedBy(key, have);
    base.migration = touched ?? history.lastTouched(key);
    if (item.kind === 'grant') {
      const { more, less } = grantDifference(item, have, hasColumn);
      add({ ...base, group: 'security', status: 'different', more, less });
      continue;
    }
    if (item.kind === 'enum') {
      const gone = minus(item.def.values ?? [], have.def.values ?? []);
      if (gone.length) {
        add({ ...base, group: 'needed', status: 'missing', note: `production lacks the value ${gone.join(', ')}` });
        continue;
      }
    }
    const parts = changedParts(item, have);
    let note = `differs in: ${parts.join(', ')}`;
    if (item.kind === 'rls') note = have.def.enabled ? 'row security is on in production only' : 'row security is OFF in production';
    else if (item.kind === 'column' && parts.includes('type')) note += ` (production ${have.def.type}, migrations ${item.def.type})`;
    if (touched) note += `; production has the version from before this migration`;
    const security =
      item.kind === 'policy' || item.kind === 'rls' ||
      (item.kind === 'function' && (parts.includes(WORDS.security_definer) || parts.includes(WORDS.settings)));
    add({ ...base, group: security ? 'security' : 'changed', status: 'different', note });
  }

  for (const [key, item] of actual) {
    if (expected.has(key) || renamed.has(key) || item.kind === 'rls') continue;
    if (CHILD_KINDS.has(item.kind) && !expected.has(parentKey(item))) continue;
    if (item.kind === 'grant') continue;
    const removed = history.removedBy(key);
    add({
      kind: item.kind,
      name: item.name,
      parent: item.parent,
      usedIn: [],
      migration: removed,
      status: 'extra',
      // A policy the migrations do not have lets somebody do something the
      // code no longer expects.
      group: item.kind === 'policy' ? 'security' : 'extra',
      note: removed ? 'a migration removes it' : 'no migration ever created it',
    });
  }

  const migrations = history.migrations.map((migration) => ({ migration, present: 0, absent: 0, status: 'no-trace' }));
  const byName = new Map(migrations.map((m) => [m.migration, m]));
  for (const key of history.steps.keys()) {
    const row = byName.get(history.lastTouched(key));
    const item = expected.get(key) ?? actual.get(key);
    if (item && isUnverified(item)) continue;
    if (matches(key)) row.present++;
    else row.absent++;
  }
  for (const m of migrations) {
    if (m.present && m.absent) m.status = 'partly';
    else if (m.absent) m.status = 'missing';
    else if (m.present) m.status = 'applied';
  }

  const kindRank = ['table', 'column', 'enum', 'function', 'view', 'rls', 'policy', 'grant', 'trigger', 'constraint', 'index'];
  findings.sort(
    (a, b) =>
      GROUPS.findIndex((g) => g.id === a.group) - GROUPS.findIndex((g) => g.id === b.group) ||
      kindRank.indexOf(a.kind) - kindRank.indexOf(b.kind) ||
      b.usedIn.length - a.usedIn.length ||
      a.name.localeCompare(b.name)
  );
  return { findings, migrations };
}

export const GROUPS = [
  {
    id: 'needed',
    title: 'Missing, and the app uses it',
    help: 'Screens or functions that name these fail or quietly lose data until they exist.',
  },
  {
    id: 'security',
    title: 'Who can read or change what',
    help: 'Rules that differ from what the code was written for. "Allows more" is a hole; "allows less" breaks a feature.',
  },
  {
    id: 'missing',
    title: 'Missing, with no direct mention in the app code',
    help: 'Triggers, indexes, constraints and helpers the app relies on without naming them. Still needed.',
  },
  { id: 'changed', title: 'Present, but not the same', help: 'Usually an older version of the same thing.' },
  {
    id: 'extra',
    title: 'Only in production',
    help: 'Do not delete these because they are on this list. They may hold real data or have been added by hand.',
  },
  { id: 'renamed', title: 'The same rule under another name', help: 'Harmless. Nothing to do.' },
  {
    id: 'unchecked',
    title: 'Could not be checked',
    help: 'The dump mentions these, but they would not restore on the scratch server. They are not known to be missing.',
  },
];

const KIND_TITLES = {
  table: 'Tables', column: 'Columns', enum: 'Lists of allowed values', function: 'Functions', view: 'Views', rls: 'Row security switches',
  policy: 'Policies', grant: 'Rights of the public, signed-in and server roles', trigger: 'Triggers', constraint: 'Constraints', index: 'Indexes',
};

/** Names come from an untrusted file: no control characters, no markdown breakouts. */
// eslint-disable-next-line no-control-regex
const clean = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069`]/g, ' ').slice(0, 300);
const code = (text) => `\`${clean(text)}\``;

function findingLine(f) {
  const parts = [`- ${code(f.name)}`];
  if (f.status === 'missing' && !f.note) parts.push(f.kind === 'policy' ? 'missing in production' : 'missing');
  if (f.status === 'extra' && f.group === 'security') parts.push('only in production');
  if (f.note) parts.push(clean(f.note));
  if (f.more?.length) parts.push(`**allows more:** ${clean(f.more.join('; '))}`);
  if (f.less?.length) parts.push(`allows less: ${clean(f.less.join('; '))}`);
  if (f.migration) parts.push(code(f.migration));
  if (f.usedIn.length) parts.push(`used in ${f.usedIn.length} file${f.usedIn.length === 1 ? '' : 's'}, e.g. ${f.usedIn[0]}`);
  return parts.join(' — ');
}

/**
 * Rights, one line per distinct difference: the same right on the same object
 * for several roles is one fact, and so is one migration that closed a hundred
 * functions at once.
 */
function grantLines(rows) {
  const objects = new Map();
  for (const f of rows) {
    const cut = f.name.lastIndexOf(' to ');
    const object = f.name.slice(0, cut);
    const id = JSON.stringify([object, f.more, f.less, f.migration]);
    const entry = objects.get(id) ?? { object, more: f.more, less: f.less, migration: f.migration, roles: [] };
    entry.roles.push(f.name.slice(cut + 4));
    objects.set(id, entry);
  }
  const lines = [];
  const functions = new Map();
  for (const o of objects.values()) {
    const roles = clean(o.roles.join(', '));
    if (o.object.startsWith('function ')) {
      const id = `${o.more.length ? '**allows more:**' : 'allows less:'} ${roles} ${o.more.length ? 'can' : 'cannot'} call — ${o.migration ? code(o.migration) : 'no migration'}`;
      functions.set(id, [...(functions.get(id) ?? []), o.object.slice('function '.length)]);
      continue;
    }
    const parts = [`- ${code(o.object)} for ${roles}`];
    if (o.more.length) parts.push(`**allows more:** ${clean(o.more.join('; '))}`);
    if (o.less.length) parts.push(`allows less: ${clean(o.less.join('; '))}`);
    if (o.migration) parts.push(code(o.migration));
    lines.push(parts.join(' — '));
  }
  for (const [title, names] of functions) lines.push(`- ${title} — ${names.length}: ${names.map(code).join(', ')}`);
  return lines;
}

const STATUS_TITLES = {
  missing: 'Not applied', partly: 'Partly applied', applied: 'Applied', 'no-trace': 'Leaves no trace to check',
};

/** The report as markdown. */
export function renderReport({ findings, migrations, warnings = [], unrestored = [], outside = [], rehearsal = null }) {
  const out = ['# How production differs from the migrations', ''];
  const count = (id) => findings.filter((f) => f.group === id).length;
  if (findings.length === 0) out.push('**No differences were found in the public schema.**', '');
  else {
    out.push('| | |', '| --- | ---: |');
    for (const g of GROUPS) if (count(g.id)) out.push(`| ${g.title} | ${count(g.id)} |`);
    out.push('');
  }
  for (const w of warnings) out.push(`> ${clean(w)}`, '');
  out.push(
    'This compares structure only. It read no rows and did not connect to production. The migration named beside a missing item ' +
      'is the first one that creates it; beside a different item, the one that last changed it.',
    ''
  );

  for (const group of GROUPS) {
    const mine = findings.filter((f) => f.group === group.id);
    if (!mine.length) continue;
    out.push(`## ${group.title}`, '', group.help, '');
    for (const kind of new Set(mine.map((f) => f.kind))) {
      const rows = mine.filter((f) => f.kind === kind);
      out.push(`### ${KIND_TITLES[kind] ?? kind} (${rows.length})`, '', ...(kind === 'grant' ? grantLines(rows) : rows.map(findingLine)), '');
    }
  }

  if (migrations.length) {
    out.push('## Migration by migration', '');
    out.push(
      '"Partly applied" usually means it was run and something later changed by hand, or that a newer file it depends on is missing. ' +
        '"Leaves no trace" means it only moves data, storage rules or sign-up triggers, or a later file replaced everything it made.',
      ''
    );
    out.push('| Migration | State | Matches | Does not |', '| --- | --- | ---: | ---: |');
    for (const m of migrations) out.push(`| ${code(m.migration)} | ${STATUS_TITLES[m.status]} | ${m.present} | ${m.absent} |`);
    out.push('');
  }

  if (rehearsal) {
    out.push('## Rehearsal', '');
    out.push(
      'Every migration not already applied was run, in order, on a throwaway copy of production\'s empty tables. ' +
        'A failure here would have stopped you half way through in production. A pass is not a promise: rows in production can still break a rule that empty tables accept.',
      ''
    );
    for (const r of rehearsal.steps) out.push(`- ${code(r.migration)} — ${r.ok ? 'ran' : `**failed:** ${clean(r.error)}`}`);
    out.push('');
    if (rehearsal.steps.some((r) => !r.ok && r.migration.includes('baseline'))) {
      out.push(
        'The baseline creates everything once and cannot be run again on a database that already has some of it. ' +
          'What production lacks from it needs a catch-up script of its own, run first.',
        ''
      );
    }
    out.push(`Still different afterwards (${rehearsal.remaining.length}):`, '', ...rehearsal.remaining.map((r) => `- ${clean(r.kind)} ${code(r.name)}`), '');
  }

  if (unrestored.length) {
    out.push('## Parts of the dump that would not restore', '');
    for (const u of unrestored) out.push(`- line ${u.line}, ${clean(u.what)} — ${clean(u.error)}`);
    out.push('');
  }
  if (outside.length) {
    out.push('## Not covered by this dump', '');
    out.push('These live outside the public schema, so this report cannot say whether production has them:', '');
    for (const o of outside) out.push(`- ${clean(o)}`);
    out.push('');
  }
  return `${out.join('\n').trim()}\n`;
}
