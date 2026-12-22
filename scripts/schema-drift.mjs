#!/usr/bin/env node
/**
 * How does production's schema differ from the migrations? (US-695)
 *
 * Usage:
 *   node scripts/schema-drift.mjs --dump prod-schema.sql \
 *     --server postgresql://postgres:postgres@localhost:5432/postgres [--rehearse] [--out-dir <dir>]
 *
 * --dump      a file from `pg_dump --schema-only --schema=public`, taken by the
 *             owner. See docs/improvement-loops/DEPLOY.md.
 * --server    a throwaway Postgres ON THIS COMPUTER. Two databases are created
 *             on it and dropped at the end. Anything not local is refused, and
 *             so is a server that looks like a Supabase stack.
 * --rehearse  also run the migrations production lacks against the restored
 *             copy, and say which ones fail.
 * --out-dir   where the report goes (default: next to the dump).
 *
 * Writes schema-drift-report.md and schema-drift-report.json. Exit status: 0 no
 * differences, 1 differences, 2 the check could not be made.
 *
 * It never connects to production. The dump is untrusted: see
 * scripts/lib/schema-dump.mjs for how it is read. Its statements run as a
 * role with no superuser, program or file rights, sent hex-encoded through
 * \gexec so that psql never interprets a byte of them. No row is read
 * anywhere: a dump holding data is refused, and only catalogs are queried.
 *
 * Both sides go through the same dump-and-restore, because Postgres prints the
 * same rule slightly differently after a round trip.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DumpRefusedError, classifyStatement, decodeDump, dumpServerMajor, extensionsUsed, keysForToc, splitStatements,
} from './lib/schema-dump.mjs';
import { SchemaHistory, catalogMap, compareSchemas, renderReport } from './lib/schema-compare.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG_SQL = readFileSync(join(ROOT, 'scripts/lib/schema-catalog.sql'), 'utf8');

/** A problem to explain to the person running this, without a stack trace. */
class UsageError extends Error {}

export function parseArgs(argv) {
  const args = { migrations: join(ROOT, 'supabase/migrations'), rehearse: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--rehearse') args.rehearse = true;
    else if (['--dump', '--server', '--out-dir', '--migrations'].includes(flag)) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new UsageError(`${flag} needs a value.`);
      args[flag === '--out-dir' ? 'outDir' : flag.slice(2)] = value;
    } else throw new UsageError(`Unknown option ${flag}.`);
  }
  if (!args.dump || !args.server) {
    throw new UsageError('usage: node scripts/schema-drift.mjs --dump <file> --server <local postgres url> [--rehearse] [--out-dir <dir>]');
  }
  return args;
}

/**
 * The scratch server's address, only if it is on this computer. libpq accepts
 * several ways to name a host (host=, hostaddr=, service=, a list), so every
 * one but the plain form and a socket directory is refused.
 */
export function localServer(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new UsageError('--server must look like postgresql://user:password@localhost:5432/postgres');
  }
  if (!/^postgres(ql)?:$/.test(parsed.protocol)) throw new UsageError('--server must start with postgresql://');
  for (const name of parsed.searchParams.keys()) {
    if (name !== 'host') throw new UsageError(`--server may not set "${name}".`);
  }
  if (parsed.searchParams.getAll('host').length > 1) throw new UsageError('--server names more than one host.');
  const socket = parsed.searchParams.get('host');
  if (socket !== null && (parsed.hostname || !socket.startsWith('/') || socket.includes(','))) {
    throw new UsageError('--server host= may only be a socket directory such as /var/run/postgresql.');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (socket === null && !['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new UsageError(
      '--server must be a throwaway Postgres on this computer (localhost). This script creates and drops databases, and must never reach production.'
    );
  }
  return {
    socket,
    host: host || 'localhost',
    port: parsed.port || null,
    user: decodeURIComponent(parsed.username) || null,
    password: decodeURIComponent(parsed.password) || null,
  };
}

/** libpq settings from the caller's shell must not redirect a connection. */
function cleanEnv(password) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG') && k !== 'PSQLRC'));
  env.PGCLIENTENCODING = 'UTF8';
  env.PGCONNECT_TIMEOUT = '10';
  // A user-level service file or pgpass entry is not wanted either.
  env.PGSERVICEFILE = '/dev/null';
  if (password) env.PGPASSWORD = password;
  return env;
}

function connection(server, database, login) {
  const args = ['-w', '-d', database];
  if (login) args.push('-h', server.host, '-U', login.user);
  else {
    args.push('-h', server.socket ?? server.host);
    if (server.user) args.push('-U', server.user);
  }
  if (server.port) args.push('-p', server.port);
  return { args, env: cleanEnv(login ? login.password : server.password) };
}

function run(tool, server, database, extra, { input, login } = {}) {
  const c = connection(server, database, login);
  const result = spawnSync(tool, [...c.args, ...extra], { input, env: c.env, encoding: 'utf8', maxBuffer: 1 << 30 });
  if (result.error) {
    throw new UsageError(
      result.error.code === 'ENOENT'
        ? `${tool} is not installed. Install the PostgreSQL client tools (postgresql-client).`
        : `${tool} could not run: ${result.error.message}`
    );
  }
  return result;
}

const firstError = (stderr) =>
  (stderr.split('\n').find((l) => /ERROR|FATAL|error:/.test(l)) ?? stderr.trim().split('\n')[0] ?? 'unknown error').replace(/^psql:[^:]*:\d+: /, '').replace(/^.*?(ERROR|FATAL): +/, '');

function admin(server, database, sql) {
  const r = run('psql', server, database, ['-XqtA', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { input: sql });
  if (r.status !== 0) throw new UsageError(`The scratch server refused a step: ${firstError(r.stderr)}`);
  return r.stdout.trim();
}

const ident = (name) => `"${name.replace(/"/g, '""')}"`;

function readCatalog(server, database) {
  const out = admin(server, database, `SET search_path = pg_catalog;\n${CATALOG_SQL}`);
  return catalogMap(out.split('\n').filter(Boolean).map((l) => JSON.parse(l)));
}

/**
 * Runs untrusted statements as the restricted login. Each is hex text to psql,
 * and \gexec hands the decoded text straight to the server. Returns the ones
 * that failed, with the server's message.
 */
function runUntrusted(server, database, login, statements) {
  const lines = [
    "SET search_path = ''; SET check_function_bodies = false; SET client_min_messages = error;",
    "SET statement_timeout = '60s'; SET row_security = off; SET standard_conforming_strings = on;",
    '\\set VERBOSITY verbose',
  ];
  statements.forEach((s, i) => {
    lines.push(`\\warn @@${i}`, `SELECT convert_from(decode('${Buffer.from(s.sql, 'utf8').toString('hex')}', 'hex'), 'UTF8') \\gexec`);
  });
  const r = run('psql', server, database, ['-Xq', '-v', 'ON_ERROR_STOP=0', '-f', '-'], { input: `${lines.join('\n')}\n`, login });
  if (r.status !== 0 && !r.stderr.includes('@@')) {
    throw new UsageError(`The restricted login could not connect to the scratch server: ${firstError(r.stderr)}`);
  }
  const failed = [];
  let current = -1;
  for (const line of r.stderr.split('\n')) {
    const mark = /^@@(\d+)$/.exec(line);
    if (mark) current = Number(mark[1]);
    const error = /(?:ERROR|FATAL): +([0-9A-Z]{5}): (.*)$/.exec(line);
    if (error && current >= 0 && failed.at(-1)?.statement !== statements[current]) {
      failed.push({ statement: statements[current], code: error[1], error: error[2].slice(0, 200) });
    }
  }
  if (r.status !== 0) throw new UsageError(`The scratch server stopped part way through the dump: ${firstError(r.stderr)}`);
  return failed;
}

/** Makes a database shaped like an empty Supabase, for the restricted login to restore into. */
function createRestoreTarget(server, database, login, extensions) {
  admin(server, 'postgres', `CREATE DATABASE ${ident(database)};`);
  admin(server, database, readFileSync(join(ROOT, 'scripts/supabase-prelude.sql'), 'utf8'));
  const role = ident(login.user);
  let sql = `
    ALTER SCHEMA public OWNER TO ${role};
    GRANT USAGE ON SCHEMA extensions TO PUBLIC;
    GRANT USAGE, CREATE ON SCHEMA auth, storage TO ${role};
    GRANT ALL ON ALL TABLES IN SCHEMA auth, storage TO ${role};
  `;
  for (const [extension, schema] of extensions) {
    sql += `
      DO $do$ BEGIN
        CREATE EXTENSION IF NOT EXISTS ${ident(extension)} SCHEMA ${ident(schema)};
        ALTER EXTENSION ${ident(extension)} SET SCHEMA ${ident(schema)};
      EXCEPTION WHEN OTHERS THEN NULL; -- not packaged here: what needs it is reported as unchecked
      END $do$;`;
  }
  admin(server, database, sql);
}

/**
 * Restores statements, creating roles the dump mentions that this server lacks
 * (as NOLOGIN, dropped again at the end) and retrying what failed.
 */
function restore(server, database, login, statements, tempRoles) {
  let failed = runUntrusted(server, database, login, statements);
  for (let pass = 0; pass < 3 && failed.length; pass++) {
    const missingRoles = new Set(
      failed.filter((f) => f.code === '42704').map((f) => /^role "([A-Za-z0-9_]{1,63})" does not exist$/.exec(f.error)?.[1]).filter(Boolean)
    );
    for (const role of missingRoles) {
      if (tempRoles.size >= 30 || tempRoles.has(role) || /^(pg_|public$|none$)/i.test(role)) continue;
      admin(server, 'postgres', `CREATE ROLE ${ident(role)} NOLOGIN;`);
      tempRoles.add(role);
    }
    const before = failed.length;
    failed = runUntrusted(server, database, login, failed.map((f) => f.statement));
    if (failed.length === before && missingRoles.size === 0) break;
  }
  return failed;
}

/** Where the app's code names tables, functions and columns. */
export function scanUsage(root = ROOT) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (e === 'node_modules' || e.startsWith('.')) continue;
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e) && !/\.test\.tsx?$/.test(e) && !/\.d\.ts$/.test(e)) files.push(p);
    }
  };
  for (const dir of ['src', 'supabase/functions', 'functions']) walk(join(root, dir));
  const tables = new Map();
  const rpcs = new Map();
  const words = new Map();
  const push = (map, name, file) => map.set(name, [...new Set([...(map.get(name) ?? []), file])]);
  for (const path of files) {
    const file = relative(root, path).replace(/\\/g, '/');
    // The generated types name everything; that is not a use.
    if (file === 'src/integrations/supabase/types.ts' || file === 'src/types/database.ts') continue;
    const text = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');
    for (const m of text.matchAll(/(storage\s*\.\s*)?\bfrom\(\s*['"`]([a-z0-9_]+)['"`]/g)) if (!m[1]) push(tables, m[2], file);
    for (const m of text.matchAll(/\brpc\(\s*['"`]([a-z0-9_]+)['"`]/g)) push(rpcs, m[1], file);
    words.set(file, new Set(text.match(/[a-z][a-z0-9_]+/g) ?? []));
  }
  return {
    table: (name) => tables.get(name) ?? [],
    rpc: (name) => rpcs.get(name) ?? [],
    // A column counts as used where a file that queries its table also names it.
    column: (table, column) => (tables.get(table) ?? []).filter((f) => words.get(f)?.has(column)),
  };
}

const migrationFiles = (dir) => readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

/** What the migrations make outside `public`, which a public-only dump cannot show. */
function outsidePublic(server, database) {
  const out = admin(server, database, `
    SELECT 'Trigger ' || t.tgname || ' on ' || n.nspname || '.' || c.relname
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname <> 'public'
    UNION ALL
    SELECT 'Policy "' || p.polname || '" on ' || n.nspname || '.' || c.relname
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname <> 'public'
    UNION ALL
    SELECT 'Storage bucket ' || id FROM storage.buckets
    ORDER BY 1;`);
  return out.split('\n').filter(Boolean);
}

/** Runs the migrations production lacks on its restored copy. */
function rehearse(server, database, login, dir, migrations) {
  const role = ident(login.user);
  // As on Supabase, the role that applies migrations is not a superuser but
  // owns the tables outside public that they add triggers and policies to.
  admin(server, database, `
    ALTER TABLE auth.users OWNER TO ${role};
    ALTER TABLE storage.objects OWNER TO ${role};
    ALTER TABLE storage.buckets OWNER TO ${role};
    ALTER DEFAULT PRIVILEGES FOR ROLE ${role} IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE ${role} IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE ${role} IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;`);
  return migrations.map((migration) => {
    const r = run('psql', server, database, ['-Xq', '-1', '-v', 'ON_ERROR_STOP=1', '-f', join(dir, migration)], { login });
    return r.status === 0 ? { migration, ok: true } : { migration, ok: false, error: firstError(r.stderr) };
  });
}

export function runDriftCheck(args, log = () => {}) {
  const server = localServer(args.server);
  // Everything about the file is decided before anything touches a database.
  const text = decodeDump(readFileSync(args.dump));
  const statements = splitStatements(text);
  const wanted = statements.filter((s) => classifyStatement(s) === 'run');
  if (wanted.length === 0) throw new UsageError('The dump defines nothing in the public schema. Was the right database dumped?');

  const facts = admin(server, 'postgres', `
    SELECT current_setting('server_version_num')::int / 10000;
    SELECT current_setting('port');
    SELECT count(*) FROM pg_roles WHERE rolname IN ('supabase_auth_admin', 'supabase_storage_admin');
    SELECT rolsuper FROM pg_roles WHERE rolname = current_user;`).split('\n');
  if (facts[2] !== '0') {
    throw new UsageError('--server is a Supabase database. Use a plain, empty Postgres: this script must never run against a real stack.');
  }
  if (facts[3] !== 't') throw new UsageError('--server needs the superuser of the throwaway Postgres (usually postgres).');
  server.port ??= facts[1];

  const warnings = [];
  const from = dumpServerMajor(text);
  if (from && from > Number(facts[0])) {
    warnings.push(`Production runs PostgreSQL ${from}, but the scratch server is ${facts[0]}. Use ${from} or newer for a reliable answer.`);
  }

  const tag = `${process.pid}_${randomBytes(4).toString('hex')}`;
  const db = { build: `drift_build_${tag}`, expected: `drift_expected_${tag}`, production: `drift_production_${tag}` };
  const login = { user: `drift_restore_${tag}`, password: randomBytes(18).toString('hex') };
  const tempRoles = new Set();
  const drop = () => {
    for (const name of Object.values(db)) {
      try {
        admin(server, 'postgres', `DROP DATABASE IF EXISTS ${ident(name)} WITH (FORCE);`);
      } catch { /* report the original problem, not the cleanup */ }
    }
    for (const role of [login.user, ...tempRoles]) {
      try {
        admin(server, 'postgres', `DROP ROLE IF EXISTS ${ident(role)};`);
      } catch { /* as above */ }
    }
  };
  const onSignal = () => { drop(); process.exit(130); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    log('Building a database from the migrations');
    admin(server, 'postgres', `CREATE DATABASE ${ident(db.build)};`);
    admin(server, db.build, readFileSync(join(ROOT, 'scripts/supabase-prelude.sql'), 'utf8'));
    const history = new SchemaHistory();
    for (const file of migrationFiles(args.migrations)) {
      const r = run('psql', server, db.build, ['-Xq', '-v', 'ON_ERROR_STOP=1', '-f', join(args.migrations, file)]);
      if (r.status !== 0) throw new UsageError(`Migration ${file} does not apply to an empty database: ${firstError(r.stderr)}`);
      history.observe(file, readCatalog(server, db.build));
    }
    const outside = outsidePublic(server, db.build);
    const own = run('pg_dump', server, db.build, ['--schema-only', '--schema=public']);
    if (own.status !== 0) throw new UsageError(`pg_dump could not read the scratch server: ${firstError(own.stderr)}`);
    const ownStatements = splitStatements(decodeDump(Buffer.from(own.stdout))).filter((s) => classifyStatement(s) === 'run');

    admin(server, 'postgres', `
      CREATE ROLE ${ident(login.user)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${login.password}';`);
    createRestoreTarget(server, db.expected, login, extensionsUsed(ownStatements));
    const ownFailed = restore(server, db.expected, login, ownStatements, tempRoles);
    if (ownFailed.length) {
      throw new UsageError(`The migrations' own schema would not restore (${ownFailed.length} statements), first: ${ownFailed[0].error}`);
    }

    log(`Restoring the dump (${wanted.length} statements)`);
    createRestoreTarget(server, db.production, login, extensionsUsed(wanted));
    const failed = restore(server, db.production, login, wanted, tempRoles);

    log('Comparing');
    const expected = readCatalog(server, db.expected);
    const actual = readCatalog(server, db.production);
    const unverified = new Set(failed.flatMap((f) => keysForToc(f.statement.toc)));
    const result = compareSchemas(expected, actual, { unverified, history, usage: scanUsage() });
    const unrestored = failed.map((f) => ({
      line: f.statement.line,
      what: f.statement.toc ? `${f.statement.toc.type.toLowerCase()} ${f.statement.toc.name}` : 'a statement with no heading',
      error: f.error,
    }));

    let rehearsal = null;
    if (args.rehearse) {
      log('Rehearsing the migrations production lacks');
      const pending = result.migrations.filter((m) => m.status !== 'applied').map((m) => m.migration);
      const steps = rehearse(server, db.production, login, args.migrations, pending);
      const after = compareSchemas(expected, readCatalog(server, db.production), { unverified, history });
      rehearsal = {
        steps,
        remaining: after.findings
          .filter((f) => !['renamed', 'extra', 'unchecked'].includes(f.group))
          .map((f) => ({ kind: f.kind, name: f.name })),
      };
    }
    return { ...result, warnings, unrestored, outside, rehearsal };
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    drop();
  }
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = runDriftCheck(args, (m) => console.log(`… ${m}`));
    const dir = resolve(args.outDir ?? dirname(args.dump));
    const report = join(dir, 'schema-drift-report.md');
    writeFileSync(report, renderReport(result));
    writeFileSync(join(dir, 'schema-drift-report.json'), `${JSON.stringify(result, null, 2)}\n`);
    const n = (group) => result.findings.filter((f) => f.group === group).length;
    console.log(`\n${n('needed')} missing and used by the app, ${n('security')} access differences, ${n('missing')} other missing, ` +
      `${n('changed')} changed, ${n('extra')} only in production, ${n('unchecked') + result.unrestored.length} could not be checked.`);
    console.log(`Report: ${report}`);
    process.exit(result.findings.some((f) => f.group !== 'renamed') || result.unrestored.length ? 1 : 0);
  } catch (error) {
    if (error instanceof UsageError || error instanceof DumpRefusedError || error.code === 'ENOENT') console.error(error.message);
    else console.error(error);
    process.exit(2);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
