/**
 * US-695: what production lacks, from a dump nobody has to trust.
 *
 * The first half needs nothing. The second runs the real script against a
 * scratch Postgres with a deliberately drifted schema; it uses
 * SCHEMA_DRIFT_TEST_SERVER, or a local server on the default socket, and says
 * so when there is neither.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DumpRefusedError,
  classifyStatement,
  decodeDump,
  extensionsUsed,
  keysForToc,
  splitStatements,
} from './schema-dump.mjs';
import { SchemaHistory, catalogMap, compareSchemas, renderReport } from './schema-compare.mjs';
import { localServer } from '../schema-drift.mjs';

type Row = { kind: string; name: string; parent: string | null; def: Record<string, unknown> };
type Finding = {
  group: string;
  kind: string;
  name: string;
  note?: string;
  migration: string | null;
  more?: string[];
  less?: string[];
};

const split = (sql: string) => splitStatements(sql).map((s) => s.sql);
const read = (sql: string) => splitStatements(sql).map((s) => classifyStatement(s));

describe('reading a dump', () => {
  it('splits on real statement ends only', () => {
    expect(
      split(`
        CREATE TABLE a (x text DEFAULT 'it''s; fine', "odd;name" int); -- a comment; with one
        CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $_$ SELECT 1; SELECT 2; $_$;
        CREATE FUNCTION g() RETURNS int BEGIN ATOMIC SELECT CASE WHEN true THEN 1 END; SELECT 2; END;
        /* outer /* inner; */ still; */ ALTER TABLE a ALTER x SET DEFAULT E'a\\';b';
      `)
    ).toHaveLength(4);
  });

  it('keeps the heading that names the object', () => {
    const [s] = splitStatements(
      '--\n-- Name: leads Agents; see own; Type: POLICY; Schema: public; Owner: -\n--\n\nCREATE POLICY p ON public.leads;'
    );
    expect(s.toc).toEqual({ name: 'leads Agents; see own', type: 'POLICY', schema: 'public' });
    expect(s.sql).toBe('CREATE POLICY p ON public.leads');
    expect(keysForToc(s.toc)).toEqual(['policy|leads: Agents; see own']);
  });

  it('accepts the restrict pair recent pg_dump versions write', () => {
    expect(split('\\restrict abc123\n\nSET a = 1;\n\\unrestrict abc123\n')).toEqual(['SET a = 1']);
  });

  it.each([
    ['at the start of a line', '\\! touch /tmp/x\n'],
    ['in the middle of a statement', 'CREATE TABLE a (x int) \\! touch /tmp/x\n;'],
    ['after a quoted value', "CREATE TABLE a (x text DEFAULT 'q') \\copy a from program 'id'\n;"],
    ['dressed as restrict', '\\restrict a \\! touch /tmp/x\n'],
    ['restrict inside a statement', 'CREATE TABLE a\n\\restrict abc\n(x int);'],
    ['another command', '\\connect postgres\n'],
    ['an include', '\\i /etc/passwd\n'],
  ])('refuses a psql command %s', (_name, sql) => {
    expect(() => splitStatements(sql)).toThrow(DumpRefusedError);
  });

  it('leaves a backslash inside quotes and bodies alone', () => {
    expect(
      split("ALTER TABLE a ADD CHECK (x ~ '^\\d+$'); CREATE FUNCTION f() AS $$ '\\!' $$;")
    ).toHaveLength(2);
  });

  it('refuses table data without repeating it', () => {
    for (const sql of [
      "INSERT INTO public.leads VALUES ('Jane Doe');",
      'COPY public.leads (name) FROM stdin;',
      "SELECT pg_catalog.setval('public.a_seq', 42, true);",
    ]) {
      expect(() => read(sql)).toThrow(/table data/);
      expect(() => read(sql)).not.toThrow(/Jane/);
    }
  });

  it('refuses statements a schema-only dump never holds', () => {
    for (const sql of [
      'DO $$ BEGIN END $$;',
      'DROP TABLE a;',
      'ALTER SYSTEM SET a = 1;',
      'CREATE ROLE x SUPERUSER;',
      'SELECT pg_read_file(1);',
      'ALTER ROLE x SUPERUSER;',
    ]) {
      expect(() => read(sql), sql).toThrow(/never contains/);
    }
    expect(() => read('SET standard_conforming_strings = off;')).toThrow(DumpRefusedError);
  });

  it('skips owners, comments and other schemas', () => {
    expect(
      new Set(
        read(`SET x = 1; CREATE SCHEMA public; ALTER TABLE public.a OWNER TO "sb admin"; COMMENT ON TABLE a IS 'x';
        ALTER DEFAULT PRIVILEGES FOR ROLE y GRANT ALL ON TABLES TO anon; GRANT USAGE ON SCHEMA public TO anon;`)
      )
    ).toEqual(new Set(['ignore']));
    expect(
      read(
        'GRANT ALL ON TABLE public.a TO anon; ALTER TABLE ONLY public.a ENABLE ROW LEVEL SECURITY;'
      )
    ).toEqual(['run', 'run']);
  });

  it('reads what a Windows PowerShell redirect writes, and refuses a cut-off or binary file', () => {
    const sql = 'SET a = 1;\r\n';
    expect(
      decodeDump(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(sql, 'utf16le')]))
    ).toBe('SET a = 1;\n');
    expect(() => decodeDump(Buffer.from('PGDMP\x01\x0e'))).toThrow(/custom-format/);
    expect(() => splitStatements('CREATE TABLE a (x int')).toThrow(/cut short/);
    expect(() => splitStatements("CREATE TABLE a (x text DEFAULT 'abc")).toThrow(/cut short/);
  });

  it('spots the extensions a public-only dump leaves out', () => {
    const found = extensionsUsed(
      splitStatements(`
      CREATE INDEX i ON public.a USING gin (n public.gin_trgm_ops);
      CREATE TABLE b (id uuid DEFAULT extensions.uuid_generate_v4());
      CREATE FUNCTION f() AS $$ SELECT public.citext $$;`)
    );
    expect([...found]).toEqual([
      ['pg_trgm', 'public'],
      ['uuid-ossp', 'extensions'],
    ]);
  });
});

describe('the scratch server', () => {
  it('must be on this computer', () => {
    expect(localServer('postgresql://postgres:x@localhost:5433/postgres')).toMatchObject({
      host: 'localhost',
      port: '5433',
    });
    expect(localServer('postgresql:///postgres?host=/var/run/postgresql')).toMatchObject({
      socket: '/var/run/postgresql',
    });
  });

  it.each([
    'postgresql://postgres:x@db.example.com/postgres',
    'postgresql://postgres:x@10.0.0.4:5432/postgres',
    'postgresql://localhost/postgres?host=db.example.com',
    'postgresql://localhost/postgres?hostaddr=10.0.0.4',
    'postgresql:///postgres?host=/tmp,db.example.com',
    'postgresql:///postgres?host=/tmp&host=db.example.com',
    'postgresql:///postgres?service=prod',
    'postgresql:///postgres',
    'host=db.example.com',
  ])('refuses %s', (url) => {
    expect(() => localServer(url)).toThrow();
  });
});

describe('comparing', () => {
  const grant = (
    table: string,
    role: string,
    can: string[],
    columns: Record<string, string[]> = {}
  ): Row => ({
    kind: 'grant',
    name: `table ${table} to ${role}`,
    parent: table,
    def: { can, columns },
  });
  const column = (table: string, name: string, type = 'text'): Row => ({
    kind: 'column',
    name: `${table}.${name}`,
    parent: table,
    def: { type },
  });
  const table = (name: string): Row => ({ kind: 'table', name, parent: null, def: {} });
  const compare = (want: Row[], have: Row[], options = {}) =>
    compareSchemas(catalogMap(want), catalogMap(have), options).findings as Finding[];

  it('folds everything that belongs to a missing table into the table', () => {
    const found = compare(
      [table('teams'), column('teams', 'id'), grant('teams', 'anon', ['SELECT'])],
      []
    );
    expect(found.map((f) => f.name)).toEqual(['teams']);
  });

  it('puts what the app uses first', () => {
    const usage = {
      table: (n: string) => (n === 'zebra' ? ['src/z.ts'] : []),
      rpc: () => [],
      column: () => [],
    };
    const found = compare([table('apple'), table('zebra')], [], { usage });
    expect(found.map((f) => [f.group, f.name])).toEqual([
      ['needed', 'zebra'],
      ['missing', 'apple'],
    ]);
  });

  it('calls wider rights "more", and does not blame rights for a missing column', () => {
    const base = [table('leads'), column('leads', 'id'), column('leads', 'secret')];
    const [wide] = compare(
      [...base, grant('leads', 'authenticated', [], { SELECT: ['id'] })],
      [...base, grant('leads', 'authenticated', ['SELECT'])]
    );
    expect(wide).toMatchObject({
      group: 'security',
      more: ['SELECT on every column instead of 1'],
      less: [],
    });

    const newer = column('leads', 'visitor_id');
    const found = compare(
      [...base, newer, grant('leads', 'authenticated', [], { SELECT: ['id', 'visitor_id'] })],
      [...base, grant('leads', 'authenticated', [], { SELECT: ['id'] })]
    );
    expect(found.map((f) => f.name)).toEqual(['leads.visitor_id']);
  });

  it('says "could not be checked", never "missing", for what would not restore', () => {
    const found = compare([table('docs'), column('docs', 'id')], [], {
      unverified: new Set(['table|docs']),
    });
    expect(found).toMatchObject([{ group: 'unchecked', name: 'docs' }]);
  });

  it('names the migration that creates, replaces or removes a thing', () => {
    const fn = (body: string): Row => ({
      kind: 'function',
      name: 'f()',
      parent: null,
      def: { body },
    });
    const history = new SchemaHistory();
    history.observe('1.sql', catalogMap([table('a'), column('a', 'old'), fn('v1')]));
    history.observe('2.sql', catalogMap([table('a'), fn('v2')]));
    history.observe('3.sql', catalogMap([table('a'), table('b'), fn('v3')]));
    const want = catalogMap([table('a'), table('b'), fn('v3')]);
    const have = catalogMap([table('a'), column('a', 'old'), fn('v2')]);
    const { findings, migrations } = compareSchemas(want, have, { history });
    const by = Object.fromEntries((findings as Finding[]).map((f) => [f.name, f]));
    expect(by.b.migration).toBe('3.sql');
    expect(by['f()']).toMatchObject({
      migration: '3.sql',
      note: expect.stringContaining('from before this migration'),
    });
    expect(by['a.old']).toMatchObject({
      group: 'extra',
      migration: '2.sql',
      note: 'a migration removes it',
    });
    expect(migrations.map((m: { status: string }) => m.status)).toEqual([
      'applied',
      'missing',
      'missing',
    ]);
  });

  it('prints names from the file harmlessly', () => {
    const report = renderReport({
      findings: compare([], [table('x`\n# Owned\u001b[2J')]),
      migrations: [],
    });
    expect(report).not.toMatch(/\n# Owned/);
    expect(report).not.toContain('\u001b');
  });
});

const SERVER =
  process.env.SCHEMA_DRIFT_TEST_SERVER ?? 'postgresql:///postgres?host=/var/run/postgresql';
const psql = (args: string[], input?: string) =>
  spawnSync('psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', ...args], { input, encoding: 'utf8' });
const reachable =
  psql(['-d', SERVER, '-tAc', 'SELECT 1']).stdout?.trim() === '1' &&
  spawnSync('pg_dump', ['--version']).status === 0;
if (!reachable && process.env.SCHEMA_DRIFT_TEST_SERVER) {
  throw new Error('SCHEMA_DRIFT_TEST_SERVER is set, but it did not answer or pg_dump is missing.');
}
if (!reachable)
  console.warn(
    'schema-drift.test: no scratch Postgres; set SCHEMA_DRIFT_TEST_SERVER to run the end-to-end half.'
  );

describe.skipIf(!reachable)('against a drifted database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'schema-drift-'));
  const migrations = join(dir, 'migrations');
  const name = `drift_fixture_${process.pid}`;
  const url = SERVER.replace(/\/postgres(?=$|\?)/, `/${name}`);
  const role = `legacy_reader_${process.pid}`;
  const dump = join(dir, 'prod.sql');

  const FILES: Record<string, string> = {
    '1_base.sql': `
      CREATE TABLE public.leads (id uuid PRIMARY KEY, name text NOT NULL, email text, status text DEFAULT 'new');
      ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Own leads" ON public.leads FOR SELECT TO authenticated USING (id = auth.uid());
      CREATE INDEX leads_status_idx ON public.leads (status);
      CREATE FUNCTION public.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;`,
    '2_drop_email.sql': 'ALTER TABLE public.leads DROP COLUMN email;',
    '3_teams.sql': `
      CREATE TABLE public.teams (id uuid PRIMARY KEY, name text);
      ALTER TABLE public.leads ADD COLUMN email_hash text;
      CREATE TRIGGER leads_touch BEFORE UPDATE ON public.leads FOR EACH ROW EXECUTE FUNCTION public.touch();
      CREATE INDEX leads_email_hash_idx ON public.leads (email_hash);
      DO $$ BEGIN EXECUTE 'CREATE FUNCTION public.lead_stats(p_days int) RETURNS int LANGUAGE sql AS ''SELECT 1'''; END $$;
      REVOKE EXECUTE ON FUNCTION public.lead_stats(int) FROM PUBLIC, anon;`,
    '4_digest.sql': `
      CREATE TABLE public.digest_log (user_id uuid, day date, PRIMARY KEY (user_id, day));
      ALTER TABLE public.digest_log ENABLE ROW LEVEL SECURITY;`,
  };

  const drift = (file: string, ...extra: string[]) =>
    spawnSync(
      'node',
      [
        'scripts/schema-drift.mjs',
        '--dump',
        file,
        '--server',
        SERVER,
        '--migrations',
        migrations,
        '--out-dir',
        dir,
        ...extra,
      ],
      {
        encoding: 'utf8',
        // A shell set up for production must not be able to redirect the check.
        env: { ...process.env, PGHOST: 'db.invalid', PGSERVICE: 'prod', PGDATABASE: 'prod' },
      }
    );
  const result = () => JSON.parse(readFileSync(join(dir, 'schema-drift-report.json'), 'utf8'));
  const leftovers = () =>
    psql([
      '-d',
      SERVER,
      '-tAc',
      "SELECT datname FROM pg_database WHERE datname LIKE 'drift\\_%' AND datname NOT LIKE 'drift\\_fixture%' UNION ALL SELECT rolname FROM pg_roles WHERE rolname LIKE 'drift\\_restore%'",
    ]).stdout.trim();

  beforeAll(() => {
    mkdirSync(migrations);
    for (const [file, sql] of Object.entries(FILES)) writeFileSync(join(migrations, file), sql);
    psql(['-d', SERVER], `CREATE DATABASE ${name}; CREATE ROLE ${role} NOLOGIN;`);
    psql(['-d', url, '-f', 'scripts/supabase-prelude.sql']);
    psql(['-d', url, '-f', join(migrations, '1_base.sql')]);
    // 2 and 3 never ran; 4 was applied by hand; the rest was done in a console.
    psql(['-d', url, '-f', join(migrations, '4_digest.sql')]);
    const seeded = psql(
      ['-d', url],
      `
      INSERT INTO public.leads VALUES ('00000000-0000-0000-0000-000000000001', 'Jane Private', 'jane@private.test', 'new');
      ALTER TABLE public.digest_log DISABLE ROW LEVEL SECURITY;
      CREATE POLICY "Everyone" ON public.leads FOR SELECT USING (true);
      CREATE POLICY "Legacy" ON public.leads FOR SELECT TO ${role} USING (true);
      ALTER INDEX public.leads_status_idx RENAME TO hand_made_idx;
      CREATE TABLE public.old_bookings (id int PRIMARY KEY);`
    );
    expect(seeded.stderr).toBe('');
    const out = spawnSync('pg_dump', ['--schema-only', '--schema=public', '-d', url], {
      encoding: 'utf8',
    });
    // As a pg_dump on Windows would hand it over.
    writeFileSync(dump, out.stdout.replace(/\n/g, '\r\n'));
    // The production role does not exist where the check runs.
    psql(['-d', SERVER], `DROP DATABASE ${name};`);
    psql(['-d', SERVER], `DROP ROLE ${role};`);
  }, 60_000);

  afterAll(() => {
    psql(['-d', SERVER, '-c', `DROP DATABASE IF EXISTS ${name}`]);
    psql(['-d', SERVER, '-c', `DROP ROLE IF EXISTS ${role}`]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds every kind of drift, and nothing that is not there', () => {
    const run = drift(dump, '--rehearse');
    expect(run.stderr).toBe('');
    expect(run.status).toBe(1);
    const { findings, migrations: files, rehearsal, unrestored } = result();
    const seen = (findings as Finding[]).map((f) => `${f.group} ${f.kind} ${f.name}`).sort();
    expect(seen).toEqual(
      [
        'extra column leads.email',
        'extra table old_bookings',
        'missing index leads_email_hash_idx',
        'missing trigger leads: leads_touch',
        // The real app names these, so they come first in the report.
        'needed column leads.email_hash',
        'needed function lead_stats(integer)',
        'needed table teams',
        'renamed index leads_status_idx',
        'security policy leads: Everyone',
        'security policy leads: Legacy',
        'security rls digest_log',
      ].sort()
    );
    const by = Object.fromEntries((findings as Finding[]).map((f) => [f.name, f.migration]));
    expect(by['lead_stats(integer)']).toBe('3_teams.sql');
    expect(by['leads.email']).toBe('2_drop_email.sql');
    expect(files.map((m: { status: string }) => m.status)).toEqual([
      'applied',
      'missing',
      'missing',
      'partly',
    ]);
    expect(unrestored).toEqual([]);
    // The hand-applied file is not safe to run twice, and the rehearsal says so.
    expect(rehearsal.steps.map((s: { ok: boolean }) => s.ok)).toEqual([true, true, false]);

    const report = readFileSync(join(dir, 'schema-drift-report.md'), 'utf8');
    expect(report.indexOf('`teams`')).toBeLessThan(report.indexOf('`old_bookings`'));
    expect(`${report}${run.stdout}${JSON.stringify(result())}`).not.toMatch(/Jane|private\.test/);
    expect(leftovers()).toBe('');
  }, 60_000);

  it('finds no drift in a dump of the migrations themselves', () => {
    psql(['-d', SERVER, '-c', `CREATE DATABASE ${name}`]);
    psql(['-d', url, '-f', 'scripts/supabase-prelude.sql']);
    for (const file of Object.keys(FILES)) psql(['-d', url, '-f', join(migrations, file)]);
    const clean = join(dir, 'clean.sql');
    writeFileSync(
      clean,
      spawnSync('pg_dump', ['--schema-only', '--schema=public', '-d', url], { encoding: 'utf8' })
        .stdout
    );
    psql(['-d', SERVER, '-c', `DROP DATABASE ${name}`]);
    const run = drift(clean);
    expect(result().findings).toEqual([]);
    expect(run.status).toBe(0);
  }, 60_000);

  it('gives a hostile dump no way to run a program or read a file', () => {
    const marker = join(dir, 'owned');
    const hostile = join(dir, 'hostile.sql');
    // Refused before any database is touched.
    writeFileSync(hostile, `CREATE TABLE public.a (id int);\n\\! touch ${marker}\n`);
    let run = drift(hostile);
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/backslash command/);

    // Shaped like dump statements, so these reach the server, as a role that may do none of it.
    writeFileSync(
      hostile,
      `
      CREATE TABLE public.fine (id int);
      CREATE TABLE public.passwd AS SELECT pg_catalog.pg_read_file('/etc/passwd') AS x;
      CREATE FUNCTION public.boom() RETURNS int LANGUAGE plpgsql AS $f$ BEGIN
        EXECUTE $q$COPY (SELECT 1) TO PROGRAM 'touch ${marker}'$q$; RETURN 1; END $f$;
      ALTER TABLE public.fine ADD COLUMN y int DEFAULT public.boom();
      CREATE TABLE public.go AS SELECT public.boom();
      CREATE FUNCTION public.c() RETURNS int LANGUAGE c AS '/lib/x86_64-linux-gnu/libc.so.6', 'system';
      GRANT pg_execute_server_program TO PUBLIC;
    `
    );
    run = drift(hostile);
    expect(run.status).toBe(1);
    expect(existsSync(marker)).toBe(false);
    const refusals = result()
      .unrestored.map((u: { error: string }) => u.error)
      .join('\n');
    expect(refusals).toMatch(/permission denied to COPY to or from an external program/);
    expect(refusals).toMatch(/permission denied for function pg_read_file/);
    const names = (result().findings as Finding[]).map((f) => f.name);
    expect(names).toContain('fine');
    expect(names).not.toContain('passwd');
    expect(names).not.toContain('go');
    expect(leftovers()).toBe('');
  }, 60_000);
});
