#!/usr/bin/env node
/**
 * Verifies the applied database schema against the code that uses it.
 *
 * scripts/validate-migrations.mjs only lints migration files as text; it never
 * executes them. That gap let a family of defects reach production unnoticed —
 * a trigger referencing a column that does not exist, tables the app queries
 * that no migration creates, an RPC called with the wrong parameter names.
 * Every one of those is invisible to tsc, to the unit tests, and to a structural
 * lint, but obvious the moment the migrations are applied to a real Postgres and
 * questioned.
 *
 * Usage:
 *   node scripts/verify-schema.mjs --db-url postgresql://postgres@localhost:5432/agentbio
 *
 * Expects a database with scripts/supabase-prelude.sql and every migration in
 * supabase/migrations/ already applied. See scripts/README-types-generation.md.
 *
 * Exits non-zero if any check fails.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const dbUrlIdx = process.argv.indexOf('--db-url');
if (dbUrlIdx === -1) {
  console.error('usage: node scripts/verify-schema.mjs --db-url <postgres url>');
  process.exit(2);
}
const DB_URL = process.argv[dbUrlIdx + 1];

function q(sql) {
  return execFileSync('psql', [DB_URL, '-tAq', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * Strips block and line comments so that prose mentioning a table or RPC name —
 * including comments explaining a past bug — is not mistaken for a call site.
 */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');
}

/** Every .ts/.tsx file under the given roots. */
function sourceFiles(roots) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (e === 'node_modules' || e === 'dist' || e.startsWith('.')) continue;
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(p)) out.push(p);
    }
  };
  for (const r of roots) walk(join(ROOT, r));
  return out;
}

// Names addressed through supabase.storage.from(), which are buckets rather than
// tables. `.from()` alone cannot distinguish them, so they are listed here.
// US-075 reconciled three names for listing photos ('listings',
// 'listing-images', 'listing-photos') onto the one the migration creates.
// Check 13 now verifies every referenced bucket exists, so a stale name here
// would let check 4 mistake it for a table.
const STORAGE_BUCKETS = new Set(['avatars', 'listing-photos', 'brokerage-logos']);

// Tables the code references that no migration creates. Empty since US-059:
// each of the five former entries was an unfinished feature whose caller was
// unreachable from src/, and all five callers were deleted rather than having
// tables invented for them. Adding an entry here needs a story against it.
const KNOWN_UNDEFINED_TABLES = new Set([]);

// Policies that reach anon/authenticated with an unconditional predicate and are
// meant to. Keyed `table:CMD`. Everything not listed here (and not in
// KNOWN_OVERPERMISSIVE below) fails check 3.
//
// The bar for this list: the data is already public, or the command is an
// append-only submission from a page that has no session to authenticate with.
const PUBLIC_BY_DESIGN = new Map([
  // leads:INSERT was here, described as "public lead-capture forms on every
  // profile — the core product". No public form had used it since US-069:
  // leadSubmission.ts and ContactBlock.tsx both go through the submit-lead
  // edge function, which runs with the service role and is exempt from RLS.
  // The policy it excused let anyone holding the anon key — which ships in the
  // bundle — insert contact-less leads into any agent's CRM, firing nine
  // triggers each. Dropped in 20260902000001 (US-097). Do not re-add it: an
  // agent inserting into their own CRM is covered by "Users can insert their
  // own leads", and the public path needs no policy at all.
  ['analytics_views:INSERT', 'profile view counter, fired by anonymous visitors'],
  ['mortgage_calculations:INSERT', 'anonymous mortgage calculator on public profiles'],
  ['feature_catalog:SELECT', 'plan/pricing catalog, rendered on the public pricing page'],
  ['seo_settings:SELECT', 'site-wide SEO config that is emitted into every page head'],
  // The free lead-gen tools under /tools/* are used by visitors with no account,
  // so the submission itself has to be open. Reading them back is not — see
  // KNOWN_OVERPERMISSIVE.
  ['instagram_bio_analyses:INSERT', 'anonymous submission from the Instagram bio tool'],
  ['instagram_bio_analytics:INSERT', 'anonymous usage event from the Instagram bio tool'],
  ['instagram_bio_email_captures:INSERT', 'anonymous email capture from the Instagram bio tool'],
  ['listing_descriptions:INSERT', 'anonymous submission from the listing description tool'],
  ['listing_generator_analytics:INSERT', 'anonymous usage event from the listing tool'],
  ['listing_email_captures:INSERT', 'anonymous email capture from the listing tool'],
]);

// Pre-existing over-permissive policies, recorded so this check can be blocking
// today rather than someday. These are defects, not decisions -- each one needs a
// real exposure with a story against it. Take an entry off the list as it is
// fixed; do not add to it without one.
//
// Empty since US-067 closed the last twelve (the /tools/* lead-gen tables,
// content_suggestions and seo_alert_rules) in migration 20260806000004.
const KNOWN_OVERPERMISSIVE = new Map([]);

const failures = [];
const notes = [];

function check(name, fn) {
  const found = fn();
  if (found.length) {
    failures.push({ name, found });
    console.log(`FAIL  ${name}  (${found.length})`);
    for (const f of found.slice(0, 25)) console.log(`        ${f}`);
    if (found.length > 25) console.log(`        ... and ${found.length - 25} more`);
  } else {
    console.log(`ok    ${name}`);
  }
}

// ---------------------------------------------------------------------------
// 1. Trigger functions must only reference columns that exist on their table.
//    This is the class of bug that broke every INSERT into leads (NEW.type) and
//    every UPDATE to seo_monitoring_schedules (NEW.updated_at). PL/pgSQL
//    resolves record fields at run time, so nothing catches it until it fires.
// ---------------------------------------------------------------------------
check('trigger functions reference only real columns', () =>
  q(`
    WITH trig AS (
      SELECT c.relname AS tbl, p.proname AS fn, p.prosrc AS src
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE NOT t.tgisinternal AND n.nspname = 'public'
    ), refs AS (
      SELECT DISTINCT tbl, fn,
             lower(regexp_replace(m[1], '^(NEW|OLD)\\.', '', 'i')) AS col
      FROM trig, regexp_matches(src, '\\y(?:NEW|OLD)\\.([a-zA-Z_][a-zA-Z0-9_]*)', 'gi') AS m
    )
    SELECT r.fn || ' on ' || r.tbl || ' references missing column: ' || r.col
    FROM refs r
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = r.tbl AND c.column_name = r.col
    )
    ORDER BY 1;
  `)
);

// ---------------------------------------------------------------------------
// 2. Row level security must be enabled on every table. Supabase grants ALL on
//    public tables to anon and authenticated, and the anon key ships in the
//    frontend bundle, so a table without RLS is world-readable and -writable.
// ---------------------------------------------------------------------------
check('row level security enabled on every table', () =>
  q(`
    SELECT c.relname || ' has RLS disabled'
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
    ORDER BY 1;
  `)
);

// ---------------------------------------------------------------------------
// 3. RLS being *enabled* says nothing about what the policies *grant*. Check 2
//    passed on every table involved in the two worst defects this repo has had:
//
//      CREATE POLICY "Service role can manage audit logs"
//        ON audit_logs FOR ALL USING (true);
//
//    Postgres defaults an omitted TO clause to TO PUBLIC, and Supabase grants
//    ALL on public tables to anon — whose key ships in the frontend bundle — so
//    that policy let any visitor read and delete the compliance audit trail.
//    The same shape on `links` let any visitor repoint any profile's links.
//    Both were invisible to every gate in the repo. (US-063, US-064.)
//
//    So: a permissive policy that reaches anon/authenticated with an
//    unconditional predicate must be declared, either as intentional
//    (PUBLIC_BY_DESIGN) or as a known defect with a story (KNOWN_OVERPERMISSIVE).
//    Anything else fails. `TO service_role` is always fine — service_role is
//    BYPASSRLS anyway and never reachable with a publishable key.
// ---------------------------------------------------------------------------
check('no undeclared over-permissive RLS policy', () => {
  const rows = q(`
    SELECT tablename || ':' || cmd || '\t' || policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND permissive = 'PERMISSIVE'
      AND (roles::text = '{public}' OR roles::text ~ '\\manon\\M|\\mauthenticated\\M')
      AND ( (cmd <> 'INSERT' AND qual = 'true')
         OR (cmd = 'INSERT'  AND with_check = 'true') )
    ORDER BY 1;
  `);
  const out = [];
  for (const row of rows) {
    const [key, policyname] = row.split('\t');
    if (PUBLIC_BY_DESIGN.has(key)) continue;
    if (KNOWN_OVERPERMISSIVE.has(key)) continue;
    out.push(
      `${key} "${policyname}" is unconditional and reaches anon/authenticated. ` +
        `Scope it (TO service_role, or a real USING predicate), or declare it in ` +
        `PUBLIC_BY_DESIGN with a reason.`
    );
  }
  return out;
});

// Stale allowlist entries are their own kind of rot: they read as "still broken"
// long after the fix landed, and they hide the next regression on that table.
for (const [key, story] of KNOWN_OVERPERMISSIVE) {
  const [table, cmd] = key.split(':');
  const still = q(`
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = '${table}' AND cmd = '${cmd}'
      AND permissive = 'PERMISSIVE'
      AND (roles::text = '{public}' OR roles::text ~ '\\manon\\M|\\mauthenticated\\M')
      AND ( (cmd <> 'INSERT' AND qual = 'true') OR (cmd = 'INSERT' AND with_check = 'true') )
    LIMIT 1;
  `);
  if (!still.length) {
    notes.push(`KNOWN_OVERPERMISSIVE entry ${key} (${story}) is fixed — remove it from the list`);
  }
}

// ---------------------------------------------------------------------------
// 4. Every table the code queries must exist.
// ---------------------------------------------------------------------------
const relations = new Set(
  q(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public';`)
);

check('every table referenced in code exists', () => {
  const out = [];
  for (const file of sourceFiles(['src', 'supabase/functions'])) {
    // Drop storage.from(...) so buckets are not mistaken for tables, and
    // Buffer/Array/Uint8Array.from(...), which take data, not a table name
    // (resend-webhook.test.ts builds its signing secret with Buffer.from).
    const text = stripComments(readFileSync(file, 'utf8'))
      .replace(/storage\s*\.\s*from\([^)]*\)/g, '')
      .replace(/\b(?:Buffer|Array|Uint8Array)\s*\.\s*from\([^)]*\)/g, '');
    for (const m of text.matchAll(/\.from\(\s*['"]([a-z0-9_]+)['"]/g)) {
      const t = m[1];
      if (relations.has(t) || STORAGE_BUCKETS.has(t) || KNOWN_UNDEFINED_TABLES.has(t)) continue;
      out.push(`${t} <- ${file.replace(ROOT + '/', '')}`);
    }
  }
  return [...new Set(out)].sort();
});

// ---------------------------------------------------------------------------
// 5. Every RPC the code calls must exist. A missing one is a run-time 404 that
//    no build step surfaces.
// ---------------------------------------------------------------------------
const routines = new Set(
  q(`
    SELECT p.proname FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public';
  `)
);

check('every RPC referenced in code exists', () => {
  const out = [];
  for (const file of sourceFiles(['src', 'supabase/functions'])) {
    const text = stripComments(readFileSync(file, 'utf8'));
    for (const m of text.matchAll(/\.rpc\(\s*['"]([a-z0-9_]+)['"]/g)) {
      if (routines.has(m[1])) continue;
      out.push(`${m[1]} <- ${file.replace(ROOT + '/', '')}`);
    }
  }
  return [...new Set(out)].sort();
});

// ---------------------------------------------------------------------------
// 5b. Every rpc() call's NAMED ARGUMENTS must match the function's parameters.
//
//     Check 5 matches by name only, which is how US-098 survived it: the
//     edge-function rate limiter called check_rate_limit with p_ip_address and
//     p_endpoint — the column names of an orphaned `rate_limits` table — while
//     the function takes p_identifier and p_limit_type. PostgREST resolves an
//     overload by its named arguments, so the mismatch was a 404, the limiter's
//     error branch failed open, and thirteen edge functions believed they were
//     rate limited when no check had ever succeeded. Nothing in tsc, deno check
//     or the unit tests can see this; only the applied schema can.
//
//     A call is checked only when its argument object is a literal this can
//     read. Spreads, computed keys and variables are skipped rather than
//     guessed at — reported as notes so they are visible without being fatal.
// ---------------------------------------------------------------------------
const rpcParams = new Map();
for (const row of q(`
  SELECT p.proname || E'\\t' || array_to_string(
           ARRAY(
             -- proargnames covers OUT columns too; for a TABLE-returning
             -- function like check_rate_limit that would list allowed /
             -- remaining / reset_at as if they were parameters, and the check
             -- would accept a call passing them. proargmodes is NULL when
             -- every argument is IN, and otherwise marks each one.
             SELECT p.proargnames[i]
             FROM generate_subscripts(p.proargnames, 1) AS i
             WHERE p.proargmodes IS NULL
                OR p.proargmodes[i] IN ('i', 'b', 'v')
           ), ','
         )
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proargnames IS NOT NULL;
`)) {
  const [name, args] = row.split('\t');
  // An overloaded function contributes every parameter name it might accept;
  // this check catches names no overload has, not a wrong choice among them.
  const set = rpcParams.get(name) ?? new Set();
  for (const a of (args ?? '').split(',').filter(Boolean)) set.add(a);
  rpcParams.set(name, set);
}

/** The `{ ... }` argument object of a .rpc() call, if it is a readable literal. */
function rpcArgObject(text, from) {
  const open = text.indexOf('{', from);
  if (open === -1) return null;
  // Bail if a non-object argument (a variable, a spread) got there first.
  const between = text.slice(from, open);
  if (!/^[\s,]*$/.test(between)) return null;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

/**
 * Top-level keys of an object literal's body.
 *
 * Two things make a naive scan wrong, and both produced false positives here:
 *   - nesting: `log_audit_event({ p_details: { count: n } })` passes one
 *     argument, not two;
 *   - ternaries: in `p_action: cond ? 'mfa_enable' : 'mfa_verify'` the second
 *     colon belongs to the conditional, not to a new key.
 * So this tracks bracket depth and pending `?`s rather than matching a regex.
 */
function topLevelKeys(body) {
  const keys = [];
  let depth = 0;
  let pendingTernary = 0;
  let quote = null;
  let token = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      if (c === quote && body[i - 1] !== '\\') quote = null;
      else if (depth === 0) token += c;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      continue;
    }
    if (c === '{' || c === '[' || c === '(') {
      depth++;
    } else if (c === '}' || c === ']' || c === ')') {
      depth--;
    } else if (depth === 0 && c === '?') {
      pendingTernary++;
    } else if (depth === 0 && c === ':') {
      if (pendingTernary > 0) {
        pendingTernary--;
      } else {
        const k = token.trim();
        if (/^[a-z0-9_]+$/i.test(k)) keys.push(k);
      }
      token = '';
    } else if (depth === 0 && c === ',') {
      token = '';
      pendingTernary = 0;
    } else if (depth === 0) {
      token += c;
    }
  }
  return keys;
}

check("every rpc() call's named arguments exist on the function", () => {
  const out = [];
  for (const file of sourceFiles(['src', 'supabase/functions'])) {
    const text = stripComments(readFileSync(file, 'utf8'));
    for (const m of text.matchAll(/\.rpc\(\s*['"]([a-z0-9_]+)['"]\s*,/g)) {
      const fn = m[1];
      const params = rpcParams.get(fn);
      if (!params) continue; // check 5 already reports a function that does not exist
      const body = rpcArgObject(text, m.index + m[0].length);
      if (body === null) {
        notes.push(`rpc('${fn}') in ${file.replace(ROOT + '/', '')} passes a non-literal argument object — not checked`);
        continue;
      }
      if (/\.\.\./.test(body) || /\[/.test(body.split(':')[0] ?? '')) {
        notes.push(`rpc('${fn}') in ${file.replace(ROOT + '/', '')} uses a spread or computed key — not checked`);
        continue;
      }
      for (const key of topLevelKeys(body)) {
        if (params.has(key)) continue;
        out.push(
          `${fn}({ ${key}: ... }) <- ${file.replace(ROOT + '/', '')}; accepts: ${[...params].sort().join(', ')}`
        );
      }
    }
  }
  return [...new Set(out)].sort();
});

// ---------------------------------------------------------------------------
// 5c. Plain (non-trigger) plpgsql functions must also name real columns.
//
//     Check 1 only sees functions attached to a trigger, which is how US-100
//     survived it: log_lead_activity, log_lead_call and log_lead_email each end
//     with `UPDATE public.leads SET last_contacted_at = NOW()` and `leads` has
//     contacted_at, not last_contacted_at. plpgsql resolves the name when the
//     statement first executes, so CREATE FUNCTION succeeded, every structural
//     lint passed, and the first real call raised — after inserting the
//     activity row, so the exception rolled back both.
//
//     This parses the UPDATE ... SET and INSERT INTO ... (cols) targets out of
//     every plpgsql body in `public` and checks them against the catalog. It is
//     deliberately conservative: only statements naming a table this schema
//     knows are checked, and only simple column lists. A body that defeats the
//     parse is skipped rather than guessed at — the alternative to a partial
//     check here is no check at all, which is what let this through.
// ---------------------------------------------------------------------------
check('plpgsql function bodies reference only real columns', () => {
  const out = [];
  const rows = q(`
    SELECT p.proname || E'\\x01' || replace(p.prosrc, E'\\n', E'\\x02')
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_language l ON l.oid = p.prolang
    WHERE n.nspname = 'public' AND l.lanname = 'plpgsql';
  `);

  const columnsOf = (table) =>
    new Set(
      q(`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = '${table}';
      `)
    );
  const colCache = new Map();
  const cols = (t) => {
    if (!colCache.has(t)) colCache.set(t, columnsOf(t));
    return colCache.get(t);
  };

  for (const row of rows) {
    const sep = row.indexOf('\x01');
    if (sep === -1) continue;
    const fn = row.slice(0, sep);
    const src = row.slice(sep + 1).replaceAll('\x02', '\n');
    // Comments in a function body are prose, not statements.
    const body = src.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');

    // UPDATE [public.]<table> SET a = ..., b = ...
    for (const m of body.matchAll(
      /\bUPDATE\s+(?:public\.)?([a-z0-9_]+)\s+SET\s+([\s\S]*?)(?=\bWHERE\b|\bRETURNING\b|;)/gi
    )) {
      const table = m[1].toLowerCase();
      const known = relations.has(table) ? cols(table) : null;
      if (!known || known.size === 0) continue;
      for (const a of m[2].matchAll(/(?:^|,)\s*([a-z0-9_]+)\s*=/gi)) {
        const col = a[1].toLowerCase();
        if (!known.has(col)) out.push(`${fn}: UPDATE ${table} SET ${col} — no such column`);
      }
    }

    // INSERT INTO [public.]<table> ( a, b, c )
    for (const m of body.matchAll(
      /\bINSERT\s+INTO\s+(?:public\.)?([a-z0-9_]+)\s*\(([^)]*)\)/gi
    )) {
      const table = m[1].toLowerCase();
      const known = relations.has(table) ? cols(table) : null;
      if (!known || known.size === 0) continue;
      const list = m[2].split(',').map((c) => c.trim().toLowerCase());
      // A column list is names only; anything else means this matched a
      // function call or a subquery, not an insert target.
      if (!list.every((c) => /^[a-z0-9_]+$/.test(c))) continue;
      for (const col of list) {
        if (!known.has(col)) out.push(`${fn}: INSERT INTO ${table} (${col}) — no such column`);
      }
    }
  }
  return [...new Set(out)].sort();
});

// ---------------------------------------------------------------------------
// 6. The ownership map in src/lib/security/ownership.ts must name real columns.
//    These helpers fail closed, so a wrong column name does not open a hole —
//    it silently denies every operation on that table, which is just as broken
//    and much harder to notice. `articles` was mapped to user_id when the column
//    is author_id.
// ---------------------------------------------------------------------------
check('security ownership map names real columns', () => {
  const out = [];
  const file = join(ROOT, 'src/lib/security/ownership.ts');
  const src = readFileSync(file, 'utf8');
  const block = src.match(/const OWNER_FIELD[^=]*=\s*\{([\s\S]*?)\n\};/);
  if (!block) {
    return ['could not locate the OWNER_FIELD map in src/lib/security/ownership.ts'];
  }
  for (const m of stripComments(block[1]).matchAll(/([a-z0-9_]+)\s*:\s*'([a-z0-9_]+)'/g)) {
    const [, table, column] = m;
    if (!relations.has(table)) {
      out.push(`OWNER_FIELD maps '${table}', which is not a table`);
      continue;
    }
    const hit = q(`
      SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='${table}' AND column_name='${column}';
    `);
    if (!hit.length) out.push(`OWNER_FIELD['${table}'] = '${column}' — no such column`);
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6b. The rate limiter must actually refuse. US-098's failure was not that the
//     limit was wrong — it was that no check ever ran, because the RPC was
//     called with argument names the function does not have and the error
//     branch failed open. Check 5b stops the names drifting again; this
//     exercises the function itself, so "the limiter works" is a demonstrated
//     fact and not an inference from a signature.
// ---------------------------------------------------------------------------
check('check_rate_limit refuses the 11th call in a window', () => {
  const out = [];
  const id = 'schemacheck-198.51.100.7';
  const type = 'submit-lead-schemacheck';
  try {
    q(`DELETE FROM public.rate_limit_entries WHERE identifier = '${id}';`);

    // Ten calls with a limit of ten: every one allowed, remaining counting down.
    for (let i = 1; i <= 10; i++) {
      const [row] = q(
        `SELECT allowed || ',' || remaining FROM public.check_rate_limit('${id}', '${type}', 10, 60);`
      );
      const [allowed, remaining] = row.split(',');
      // `allowed || ','` casts the boolean to text, so it reads true/false
      // rather than psql's t/f column display.
      if (allowed !== 'true') {
        out.push(`call ${i} of 10 was refused (remaining ${remaining})`);
        break;
      }
      if (Number(remaining) !== 10 - i) {
        out.push(`call ${i} reported remaining ${remaining}, expected ${10 - i}`);
        break;
      }
    }

    // The eleventh, inside the same window, must be refused.
    const [eleventh] = q(
      `SELECT allowed || ',' || remaining FROM public.check_rate_limit('${id}', '${type}', 10, 60);`
    );
    if (eleventh !== 'false,0') {
      out.push(`the 11th call returned "${eleventh}", expected "false,0"`);
    }

    // cleanup_rate_limits() must be able to reach the row check_rate_limit
    // wrote. It used to delete from `rate_limits`, a different and orphaned
    // table, so nothing was ever collected (fixed in 20260902000002).
    const before = q(
      `SELECT count(*) FROM public.rate_limit_entries WHERE identifier = '${id}';`
    );
    if (before[0] === '0') {
      out.push('check_rate_limit wrote no rate_limit_entries row');
    }
    q(
      `UPDATE public.rate_limit_entries SET window_end = now() - INTERVAL '2 days' WHERE identifier = '${id}';`
    );
    q(`SELECT public.cleanup_rate_limits();`);
    const after = q(
      `SELECT count(*) FROM public.rate_limit_entries WHERE identifier = '${id}';`
    );
    if (after[0] !== '0') {
      out.push('cleanup_rate_limits() left an expired rate_limit_entries row behind');
    }
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'rate limit check raised an error');
  } finally {
    try {
      q(`DELETE FROM public.rate_limit_entries WHERE identifier = '${id}';`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6c. The three lead-activity RPCs must actually run.
//
//     Check 5c reads their bodies for unknown column names, which is what
//     caught US-100. This executes them, because a plpgsql body has more ways
//     to fail than a bad column: an ownership guard that never passes, a CHECK
//     constraint on activity_type, a NOT NULL nobody fills. US-102 puts these
//     on the UI's critical path, so "it parses" is not the bar.
// ---------------------------------------------------------------------------
check('log_lead_activity / _call / _email run against a real lead', () => {
  const out = [];
  const uid = '00000000-dead-beef-0000-00000000ac01';
  const lid = '00000000-dead-beef-0000-00000000ac02';
  const asOwner = (sql) =>
    q(`SET ROLE authenticated;
       SET request.jwt.claim.sub = '${uid}';
       ${sql}`);
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${uid}', 'rpccheck@example.test')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username, full_name)
        VALUES ('${uid}', 'rpccheck', 'RPC Check')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.leads (id, user_id, name, encrypted_email, lead_type)
        VALUES ('${lid}', '${uid}', 'RPC Check', 'enc:v1:rpccheck', 'buyer');
    `);

    asOwner(`SELECT public.log_lead_call('${lid}', 'connected', 120, 'notes');`);
    asOwner(`SELECT public.log_lead_email('${lid}', 'Subject', 'lead@example.test', 'body');`);
    asOwner(`SELECT public.log_lead_activity('${lid}', 'meeting', 'content', 'title');`);

    const types = q(
      `SELECT string_agg(DISTINCT activity_type, ',' ORDER BY activity_type)
       FROM public.lead_activities WHERE lead_id = '${lid}';`
    );
    for (const t of ['call', 'email', 'meeting']) {
      if (!(types[0] ?? '').includes(t)) out.push(`log_lead_* left no '${t}' activity`);
    }

    // Every one of the three sets contacted_at. It records FIRST contact — the
    // Leads page measures response time from it — so it must be set, and a
    // later call must not move it.
    const [firstContact] = q(
      `SELECT coalesce(contacted_at::text, '') FROM public.leads WHERE id = '${lid}';`
    );
    if (!firstContact) {
      out.push('log_lead_* did not set leads.contacted_at');
    } else {
      asOwner(`SELECT public.log_lead_call('${lid}', 'connected', 60, 'later');`);
      const [afterSecond] = q(
        `SELECT coalesce(contacted_at::text, '') FROM public.leads WHERE id = '${lid}';`
      );
      if (afterSecond !== firstContact) {
        out.push('a later call moved leads.contacted_at; it records first contact');
      }
    }
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'a lead-activity RPC raised an error');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.leads WHERE id = '${lid}';
         DELETE FROM public.profiles WHERE id = '${uid}';
         DELETE FROM auth.users WHERE id = '${uid}';`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6d. Zip routing rules must actually match.
//
//     auto_assign_lead compared criteria->>'zip' to NEW.property_address — a
//     full street address — so equality against a five-digit zip was never
//     true. Every zip rule fell through to the round-robin fallback, which is
//     the worst shape of failure: the lead IS assigned, so routing looks like
//     it works, just to the wrong person (US-105). A trigger like this can only
//     be checked by running it.
// ---------------------------------------------------------------------------
check('zip routing rules match against the property address', () => {
  const out = [];
  const owner = '00000000-dead-beef-0000-00000000ad01';
  const zipTarget = '00000000-dead-beef-0000-00000000ad02';
  const roundRobin = '00000000-dead-beef-0000-00000000ad03';
  const team = '00000000-dead-beef-0000-00000000ad04';
  const leadOf = (n) => `00000000-dead-beef-0000-00000000ae0${n}`;

  const assignee = (id) =>
    q(`SELECT coalesce(assigned_to::text, '') FROM public.leads WHERE id = '${id}';`)[0] ?? '';

  try {
    for (const [id, email] of [
      [owner, 'zipowner@example.test'],
      [zipTarget, 'ziptarget@example.test'],
      [roundRobin, 'zipfallback@example.test'],
    ]) {
      q(`INSERT INTO auth.users (id, email) VALUES ('${id}', '${email}')
         ON CONFLICT (id) DO NOTHING;`);
    }
    q(`
      INSERT INTO public.teams (id, owner_id, name)
      VALUES ('${team}', '${owner}', 'Schema Check Team') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.team_members (team_id, user_id, accepted_at, invited_at)
      VALUES ('${team}', '${roundRobin}', now(), now()) ON CONFLICT DO NOTHING;
      -- US-454: a rule routes only to someone on the team.
      INSERT INTO public.team_members (team_id, user_id, accepted_at, invited_at)
      VALUES ('${team}', '${zipTarget}', now(), now() + interval '1 second') ON CONFLICT DO NOTHING;
      INSERT INTO public.lead_routing_rules (team_id, name, criteria, assigned_to, priority, is_active)
      VALUES ('${team}', 'Schema check zip', '{"zip":"84604"}'::jsonb, '${zipTarget}', 1, true);
    `);

    const cases = [
      [1, '1234 N Canyon Rd, Provo, UT 84604', true, 'a zip inside a street address'],
      [2, '9 Elm St, Provo, UT 84604-1234', true, 'ZIP+4'],
      [3, '846040 Long Rd, Nowhere, UT 99999', false, 'a longer number containing the zip'],
      [4, '12 Other St, Elsewhere, UT 99999', false, 'an unrelated address'],
    ];

    for (const [n, address, shouldMatch, label] of cases) {
      // zipTarget is a member too, so reset the round robin: the fallback then
      // always picks the earliest-invited member (roundRobin), never zipTarget.
      q(`DELETE FROM public.team_round_robin WHERE team_id = '${team}';`);
      q(`
        INSERT INTO public.leads (id, user_id, name, encrypted_email, lead_type, property_address)
        VALUES ('${leadOf(n)}', '${owner}', 'Zip Check', 'enc:v1:zipcheck', 'buyer',
                ${address === null ? 'NULL' : `'${address}'`});
      `);
      const got = assignee(leadOf(n)) === zipTarget;
      if (got !== shouldMatch) {
        out.push(
          `${label}: expected ${shouldMatch ? '' : 'no '}match on the zip rule, got ${got ? 'a match' : 'the round-robin fallback'}`
        );
      }
    }

    // US-454 (US-440): once the rule's assignee leaves the team, the rule is
    // paused, and even switched back on it must not route to them: assigning
    // a lead grants read and update on it.
    q(`DELETE FROM public.team_members WHERE team_id = '${team}' AND user_id = '${zipTarget}';`);
    const [stillActive] = q(
      `SELECT is_active::text FROM public.lead_routing_rules WHERE team_id = '${team}' AND name = 'Schema check zip';`
    );
    if (stillActive !== 'false') out.push("a departed member's routing rule was not paused when they left");
    // US-475 (US-465): the leads the zip rule already gave them (cases 1 and
    // 2) are unassigned, so the assignee policies no longer let them in. The
    // round-robin member's leads (cases 3 and 4) are left alone.
    if (assignee(leadOf(1)) !== '' || assignee(leadOf(2)) !== '') {
      out.push('a departed member kept leads assigned to them, so they can still read them');
    }
    if (assignee(leadOf(3)) !== roundRobin || assignee(leadOf(4)) !== roundRobin) {
      out.push("a member's departure unassigned leads belonging to a teammate who stayed");
    }
    const [unassignAudit] = q(
      `SELECT count(*)::text FROM public.audit_logs
        WHERE action = 'team_member_leads_unassigned' AND resource_id = '${team}'
          AND details->>'leads_unassigned' = '2';`
    );
    if (unassignAudit !== '1') out.push("unassigning a departed member's leads left no audit row");
    q(`UPDATE public.lead_routing_rules SET is_active = true WHERE team_id = '${team}';`);
    q(`DELETE FROM public.team_round_robin WHERE team_id = '${team}';`);
    q(`
      INSERT INTO public.leads (id, user_id, name, encrypted_email, lead_type, property_address)
      VALUES ('${leadOf(5)}', '${owner}', 'Zip Check', 'enc:v1:zipcheck', 'buyer', '1 Main St, Provo, UT 84604');
    `);
    if (assignee(leadOf(5)) === zipTarget) {
      out.push('a reactivated rule routed a lead to a member who had left the team');
    }
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'zip routing check raised an error');
  } finally {
    try {
      q(`
        DELETE FROM public.leads WHERE user_id = '${owner}';
        DELETE FROM public.lead_routing_rules WHERE team_id = '${team}';
        DELETE FROM public.team_round_robin WHERE team_id = '${team}';
        DELETE FROM public.team_members WHERE team_id = '${team}';
        DELETE FROM public.teams WHERE id = '${team}';
        DELETE FROM public.profiles WHERE id IN ('${owner}', '${zipTarget}', '${roundRobin}');
        DELETE FROM auth.users WHERE id IN ('${owner}', '${zipTarget}', '${roundRobin}');
      `);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6d-1. Price routing rules read the budget the visitor gave (US-736).
//
//       auto_assign_lead kept only the digits of leads.price_range, so
//       '500k-750k' was 500750 and '0-250k' was 250, and the lead went to the
//       wrong teammate. A rule matches only a budget wholly inside its limits;
//       anything else, unreadable text included, goes to the next rule. And a
//       routing failure of any kind must leave the lead saved.
// ---------------------------------------------------------------------------
check('price routing rules read the budget, and routing never costs a lead', () => {
  const out = [];
  const idOf = (n) => `00000000-dead-beef-0736-0000000000${String(n).padStart(2, '0')}`;
  const [owner, team] = [idOf(1), idOf(2)];
  const people = { fallback: idOf(3), low: idOf(4), mid: idOf(5), high: idOf(6) };
  const nameOf = (id) => Object.keys(people).find((k) => people[k] === id) ?? (id || 'nobody');
  const users = [owner, ...Object.values(people)];
  const insertLead = (range) => `
    INSERT INTO public.leads (user_id, name, encrypted_email, lead_type, price_range)
    VALUES ('${owner}', 'Price Check', 'enc:v1:pricecheck', 'buyer', ${range === null ? 'NULL' : `'${range}'`})
    RETURNING coalesce(assigned_to::text, '');`;

  try {
    for (const id of users)
      q(`INSERT INTO auth.users (id, email) VALUES ('${id}', '${id}@example.test');`);
    q(
      `INSERT INTO public.teams (id, owner_id, name) VALUES ('${team}', '${owner}', 'Price Check Team');`
    );
    Object.values(people).forEach((id, i) =>
      q(`INSERT INTO public.team_members (team_id, user_id, accepted_at, invited_at)
         VALUES ('${team}', '${id}', now(), now() + interval '${i} seconds');`)
    );
    q(`
      INSERT INTO public.lead_routing_rules (team_id, name, criteria, assigned_to, priority, is_active) VALUES
        ('${team}', 'low', '{"price_max":300000}', '${people.low}', 2, true),
        ('${team}', 'mid', '{"price_min":"500000","price_max":"1000000"}', '${people.mid}', 3, true),
        ('${team}', 'high', '{"price_min":1000000}', '${people.high}', 4, true),
        -- A limit that is not a number matches nothing, and stops nothing.
        ('${team}', 'not a number', '{"price_min":"lots"}', '${people.high}', 5, true);
    `);

    const cases = [
      // Every value the buyer form offers (src/lib/leadFormSchema.ts).
      ['0-250k', 'low'],
      ['250k-500k', 'fallback'],
      ['500k-750k', 'mid'],
      ['750k-1m', 'mid'],
      ['1m-2m', 'high'],
      ['2m+', 'high'],
      // Typed.
      ['Under $250k', 'low'],
      ['up to 500,000', 'fallback'],
      ['$500,000 - $750,000', 'mid'],
      ['500-750k', 'mid'],
      ['600000 to 700000', 'mid'],
      ['$650,000', 'mid'],
      ['$1.2M', 'high'],
      ['over 1.5 million', 'high'],
      // Straddles a limit, or cannot be read: no price rule.
      ['800k-1.2m', 'fallback'],
      ['250', 'fallback'],
      ['1.2.3', 'fallback'],
      ['3 or 4 bedrooms', 'fallback'],
      ['flexible', 'fallback'],
      ['', 'fallback'],
      [null, 'fallback'],
    ];
    for (const [range, expected] of cases) {
      // The round robin starts at the earliest-invited member: fallback.
      q(`DELETE FROM public.team_round_robin WHERE team_id = '${team}';`);
      const got = nameOf(q(insertLead(range))[0]);
      if (got !== expected)
        out.push(`price_range ${JSON.stringify(range)}: went to ${got}, expected ${expected}`);
    }

    const saved = q(`
      BEGIN;
      ALTER TABLE public.lead_routing_rules RENAME TO lead_routing_rules_gone;
      DO $t$ BEGIN
        INSERT INTO public.leads (user_id, name, encrypted_email, lead_type, price_range)
        VALUES ('${owner}', 'Routing Down', 'enc:v1:pricecheck', 'buyer', '500k-750k');
      END $t$;
      SELECT 'saved ' || count(*) FROM public.leads WHERE user_id = '${owner}' AND name = 'Routing Down';
      ROLLBACK;`);
    if (!saved.includes('saved 1')) out.push('a lead was lost when routing failed');
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'price routing check raised an error');
  } finally {
    const list = users.map((id) => `'${id}'`).join(', ');
    try {
      q(`
        DELETE FROM public.leads WHERE user_id = '${owner}';
        DELETE FROM public.lead_routing_rules WHERE team_id = '${team}';
        DELETE FROM public.team_round_robin WHERE team_id = '${team}';
        DELETE FROM public.team_members WHERE team_id = '${team}';
        DELETE FROM public.teams WHERE id = '${team}';
        DELETE FROM public.profiles WHERE id IN (${list});
        DELETE FROM auth.users WHERE id IN (${list});
      `);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6d-2. A lead can be handed only to an accepted teammate (US-497).
//
//       The owner picks the assignee on the Leads dashboard. Whoever
//       assigned_to names can read and update the lead and decrypt its contact
//       details, so guard_lead_assignee refuses a browser write naming anyone
//       but NULL, the owner, or an accepted member of a team the owner owns.
// ---------------------------------------------------------------------------
check('a lead can be assigned only to an accepted teammate', () => {
  const out = [];
  const owner = '00000000-dead-beef-0000-0000000a9701';
  const member = '00000000-dead-beef-0000-0000000a9702';
  const pending = '00000000-dead-beef-0000-0000000a9703';
  const stranger = '00000000-dead-beef-0000-0000000a9704';
  const team = '00000000-dead-beef-0000-0000000a9705';
  const lead = '00000000-dead-beef-0000-0000000a9706';

  // Runs one UPDATE as the owner; returns the error text, or '' if it worked.
  const assignAsOwner = (value) => {
    try {
      q(`SET ROLE authenticated;
         SET request.jwt.claim.sub = '${owner}';
         UPDATE public.leads SET assigned_to = ${value === null ? 'NULL' : `'${value}'`}
          WHERE id = '${lead}';`);
      return '';
    } catch (e) {
      return String(e.stderr || e.message);
    }
  };
  const assignee = () =>
    q(`SELECT coalesce(assigned_to::text, '') FROM public.leads WHERE id = '${lead}';`)[0] ?? '';

  try {
    for (const [id, email] of [
      [owner, 'assignowner@example.test'],
      [member, 'assignmember@example.test'],
      [pending, 'assignpending@example.test'],
      [stranger, 'assignstranger@example.test'],
    ]) {
      q(`INSERT INTO auth.users (id, email) VALUES ('${id}', '${email}')
         ON CONFLICT (id) DO NOTHING;`);
    }
    q(`
      INSERT INTO public.teams (id, owner_id, name)
      VALUES ('${team}', '${owner}', 'Assignee Check Team') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.team_members (team_id, user_id, accepted_at, invited_at)
      VALUES ('${team}', '${member}', now(), now()) ON CONFLICT DO NOTHING;
      INSERT INTO public.team_members (team_id, user_id, accepted_at, invited_at)
      VALUES ('${team}', '${pending}', NULL, now()) ON CONFLICT DO NOTHING;
      INSERT INTO public.leads (id, user_id, name, encrypted_email, lead_type)
      VALUES ('${lead}', '${owner}', 'Assignee Check', 'enc:v1:assigncheck', 'buyer');
    `);

    for (const [value, label] of [
      [member, 'an accepted teammate'],
      [null, 'nobody'],
      [owner, 'the owner'],
    ]) {
      const err = assignAsOwner(value);
      if (err) out.push(`the owner could not assign a lead to ${label}: ${err.split('\n')[0]}`);
      else if (assignee() !== (value ?? '')) out.push(`assigning to ${label} did not stick`);
    }

    for (const [value, label] of [
      [stranger, 'someone outside the team'],
      [pending, 'an invitee who has not accepted'],
    ]) {
      const before = assignee();
      const err = assignAsOwner(value);
      if (!err) out.push(`the owner assigned a lead to ${label}`);
      else if (!err.includes('lead_assignee_not_teammate') && !err.includes('accepted member')) {
        out.push(`assigning to ${label} failed for the wrong reason: ${err.split('\n')[0]}`);
      }
      if (assignee() !== before) out.push(`a refused assignment to ${label} changed the lead`);
    }
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'lead assignee check raised an error');
  } finally {
    try {
      q(`
        DELETE FROM public.leads WHERE id = '${lead}';
        DELETE FROM public.team_round_robin WHERE team_id = '${team}';
        DELETE FROM public.team_members WHERE team_id = '${team}';
        DELETE FROM public.teams WHERE id = '${team}';
        DELETE FROM auth.users WHERE id IN ('${owner}', '${member}', '${pending}', '${stranger}');
      `);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6e. An anonymous visitor must be able to read an agent's visibility toggles,
//     and nothing else from that table.
//
//     usePublicProfile reads user_settings with the ANON client, and the only
//     SELECT policy was `auth.uid() = user_id`. maybeSingle() therefore
//     returned null for every real visitor and the hook fell back to all-true,
//     so an agent who switched "Show sold properties" off saw it work — because
//     they are logged in — while every visitor went on seeing them (US-110).
//
//     The same table holds the agent's private notification choices, so this
//     also asserts the column grant: the row being visible must not make
//     email_leads readable.
// ---------------------------------------------------------------------------
check('anon reads visibility toggles but not notification settings', () => {
  const out = [];
  const uid = '00000000-dead-beef-0000-00000000af01';
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${uid}', 'visibility@example.test')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username, full_name, is_published)
        VALUES ('${uid}', 'visibilitycheck', 'Visibility Check', true)
        ON CONFLICT (id) DO UPDATE SET username = 'visibilitycheck', is_published = true;
      INSERT INTO public.user_settings (user_id, show_sold_properties)
        VALUES ('${uid}', false)
        ON CONFLICT (user_id) DO UPDATE SET show_sold_properties = false;
    `);

    const [visible] = q(`
      SET ROLE anon;
      SELECT count(*) FROM public.user_settings WHERE user_id = '${uid}';
    `);
    if (visible !== '1') {
      out.push(`anon sees ${visible} settings row(s) for a published profile, expected 1`);
    } else {
      const [flag] = q(`
        SET ROLE anon;
        SELECT show_sold_properties::text FROM public.user_settings WHERE user_id = '${uid}';
      `);
      if (flag !== 'false') {
        out.push(`anon read show_sold_properties as "${flag}", expected the stored false`);
      }
    }

    // The private columns must stay private even though the row is visible.
    // This probe is EXPECTED to fail, so its stderr is swallowed — otherwise a
    // passing check prints "ERROR: permission denied" and reads like a defect.
    let leaked = false;
    try {
      execFileSync(
        'psql',
        [
          DB_URL,
          '-tAq',
          '-v',
          'ON_ERROR_STOP=1',
          '-c',
          `SET ROLE anon; SELECT email_leads FROM public.user_settings WHERE user_id = '${uid}';`,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      );
      leaked = true;
    } catch {
      /* expected: permission denied for table user_settings */
    }
    if (leaked) {
      out.push('anon can read user_settings.email_leads — the column grant is too wide');
    }

    // An unpublished profile's settings must not be readable at all.
    q(`UPDATE public.profiles SET is_published = false WHERE id = '${uid}';`);
    const [hidden] = q(`
      SET ROLE anon;
      SELECT count(*) FROM public.user_settings WHERE user_id = '${uid}';
    `);
    if (hidden !== '0') {
      out.push(`anon sees ${hidden} settings row(s) for an UNPUBLISHED profile, expected 0`);
    }
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'visibility settings check raised an error');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.user_settings WHERE user_id = '${uid}';
         DELETE FROM public.profiles WHERE id = '${uid}';
         DELETE FROM auth.users WHERE id = '${uid}';`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6f. The public counters must be throttled, and must agree with each other.
//
//     profiles.view_count came from increment_profile_views, an unthrottled
//     SECURITY DEFINER RPC callable by anon, while the analytics_views rows had
//     a per-visitor ceiling — so the headline number and the chart measured
//     different things, and anyone holding the anon key could inflate the
//     headline without limit. increment_link_clicks had no bound either
//     (US-115).
//
//     The counter is now a trigger on the throttled insert, so this asserts the
//     property that matters: 60 inserts produce the same bounded number in both
//     places, and the old unthrottled entry point is closed to anon.
// ---------------------------------------------------------------------------
check('view and click counters are throttled, and match the rows they count', () => {
  const out = [];
  const uid = '00000000-dead-beef-0000-00000000af02';
  const lid = '00000000-dead-beef-0000-00000000af03';
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${uid}', 'counters@example.test')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username, full_name, is_published, view_count)
        VALUES ('${uid}', 'counterscheck', 'Counters Check', true, 0)
        ON CONFLICT (id) DO UPDATE SET username = 'counterscheck', is_published = true, view_count = 0;
      INSERT INTO public.links (id, user_id, title, url, position, click_count)
        VALUES ('${lid}', '${uid}', 'Site', 'https://example.com', 1, 0)
        ON CONFLICT (id) DO UPDATE SET click_count = 0;
      -- The rate-limit buckets outlive the rows this check creates, so without
      -- this a second run inside the same minute starts already over the
      -- ceiling and the check fails on its own leftovers. The table is
      -- rate_limit_entries, keyed on (identifier, limit_type). There is a
      -- separate rate_limits table that check_rate_limit does not touch.
      DELETE FROM public.rate_limit_entries WHERE identifier LIKE 'verify-visitor%';
    `);

    // Well past the 30/minute ceiling.
    const [counts] = q(`
      INSERT INTO public.analytics_views (user_id, visitor_id, device, source)
        SELECT '${uid}', 'verify-visitor', 'desktop', 'direct' FROM generate_series(1, 60);
      SELECT (SELECT count(*) FROM public.analytics_views WHERE user_id = '${uid}')
             || ',' || (SELECT view_count FROM public.profiles WHERE id = '${uid}');
    `);
    const [rows, counter] = String(counts).split(',');
    if (rows !== counter) {
      out.push(`analytics_views has ${rows} rows but profiles.view_count is ${counter}`);
    }
    if (Number(rows) > 30) {
      out.push(`${rows} views recorded from one visitor in a minute; the throttle is not applied`);
    }

    const [clicks] = q(`
      SELECT public.increment_link_clicks('${lid}', 'verify-visitor') FROM generate_series(1, 60);
      SELECT click_count::text FROM public.links WHERE id = '${lid}';
    `);
    if (Number(clicks) > 30) {
      out.push(`${clicks} link clicks from one visitor in a minute; the throttle is not applied`);
    }
    if (Number(clicks) === 0) {
      out.push('increment_link_clicks recorded nothing at all');
    }

    // The unthrottled path must be closed. Expected to fail, so stderr is
    // swallowed — otherwise a passing check prints "ERROR: permission denied".
    let reachable = false;
    try {
      execFileSync(
        'psql',
        [
          DB_URL,
          '-tAq',
          '-v',
          'ON_ERROR_STOP=1',
          '-c',
          `SET ROLE anon; SELECT public.increment_profile_views('${uid}');`,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      );
      reachable = true;
    } catch {
      /* expected: permission denied for function increment_profile_views */
    }
    if (reachable) {
      out.push('anon can still call increment_profile_views — the unthrottled counter is open');
    }
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'counter throttle check raised an error');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.rate_limit_entries WHERE identifier LIKE 'verify-visitor%';
         DELETE FROM public.analytics_views WHERE user_id = '${uid}';
         DELETE FROM public.links WHERE id = '${lid}';
         DELETE FROM public.profiles WHERE id = '${uid}';
         DELETE FROM auth.users WHERE id = '${uid}';`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6f-2. A blog view is counted for an anonymous reader, and is not an edit.
//
//     BlogArticle updated articles.view_count directly; no policy lets a
//     visitor UPDATE articles, so it counted nothing — and for an admin, the
//     updated_at trigger turned each view into a new sitemap lastmod and
//     dateModified (US-262). Asserted by execution as anon: the counter moves,
//     updated_at does not, a draft is untouched, and the throttle holds.
// ---------------------------------------------------------------------------
check('increment_article_view counts as anon, throttles, and leaves updated_at alone', () => {
  const out = [];
  const pub = '00000000-dead-beef-0000-00000000a262';
  const draft = '00000000-dead-beef-0000-00000000b262';
  const stamp = '2020-01-01 00:00:00+00';
  try {
    // The reset UPDATE is itself a view_count-only change, so it must leave the
    // stamp in place too.
    q(`
      DELETE FROM public.rate_limit_entries WHERE identifier LIKE 'verify-reader%';
      INSERT INTO public.articles (id, title, slug, content, status, view_count, updated_at)
        VALUES ('${pub}', 'Verify', 'verify-article-view-pub', 'x', 'published', 0, '${stamp}'),
               ('${draft}', 'Verify', 'verify-article-view-draft', 'x', 'draft', 0, '${stamp}')
        ON CONFLICT (id) DO NOTHING;
      UPDATE public.articles SET view_count = 0 WHERE id IN ('${pub}', '${draft}');
    `);
    const [state] = q(`
      SET ROLE anon;
      SELECT public.increment_article_view('${pub}', 'verify-reader') FROM generate_series(1, 10);
      SELECT public.increment_article_view('${draft}', 'verify-reader');
      RESET ROLE;
      SELECT (SELECT view_count || '|' || (updated_at = '${stamp}'::timestamptz)
                FROM public.articles WHERE id = '${pub}')
             || '|' || (SELECT view_count FROM public.articles WHERE id = '${draft}');
    `);
    const [views, unchanged, draftViews] = String(state).split('|');
    if (Number(views) === 0) out.push('anon called increment_article_view and nothing was counted');
    if (Number(views) > 3) {
      out.push(`${views} views of one article from one reader in an hour; throttle not applied`);
    }
    if (unchanged !== 'true') {
      out.push('counting a view moved articles.updated_at (sitemap lastmod / dateModified)');
    }
    if (Number(draftViews) !== 0) out.push('a draft article was counted');

    const [edited] = q(`
      UPDATE public.articles SET title = 'Verify edited' WHERE id = '${pub}';
      SELECT (updated_at > '${stamp}'::timestamptz)::text FROM public.articles WHERE id = '${pub}';
    `);
    if (edited !== 'true') out.push('a real edit no longer moves articles.updated_at');
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'article view check raised an error');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.rate_limit_entries WHERE identifier LIKE 'verify-reader%';
         DELETE FROM public.articles WHERE id IN ('${pub}', '${draft}');`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6g. "Is this username free?" must be answered by something that can see
//     unpublished profiles.
//
//     useUsernameCheck asked PostgREST directly, and since 20260808000002 the
//     public SELECT policy on `profiles` is scoped to published rows. So a
//     username held by an unpublished profile — every account that has not
//     published yet, which includes every account mid-signup — read as
//     available, the insert then failed on the unique index, and the agent saw
//     a generic error naming no field (US-117).
// ---------------------------------------------------------------------------
check('check_username_available sees profiles the anon client cannot', () => {
  const out = [];
  const uid = '00000000-dead-beef-0000-00000000af04';
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${uid}', 'username@example.test')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username, full_name, is_published)
        VALUES ('${uid}', 'verifyhidden', 'Verify Hidden', false)
        ON CONFLICT (id) DO UPDATE SET username = 'verifyhidden', is_published = false;
    `);

    // The premise: the direct query really cannot see it.
    const [visible] = q(`
      SET ROLE anon;
      SELECT count(*) FROM public.profiles WHERE username = 'verifyhidden';
    `);
    if (visible !== '0') {
      out.push(
        `anon can see the unpublished profile (${visible} rows) — this check no longer tests what it says`
      );
    }

    const [taken] = q(`
      SET ROLE anon;
      SELECT public.check_username_available('verifyhidden')::text;
    `);
    if (taken !== 'false') {
      out.push('check_username_available says a taken username is free');
    }

    const [cased] = q(`
      SET ROLE anon;
      SELECT public.check_username_available('VerifyHidden')::text;
    `);
    if (cased !== 'false') {
      out.push('check_username_available is case-sensitive; the unique index is not');
    }

    const [free] = q(`
      SET ROLE anon;
      SELECT public.check_username_available('verify-definitely-free')::text;
    `);
    if (free !== 'true') {
      out.push('check_username_available says a free username is taken');
    }

    // The agent's own name must not read as taken when they are the holder.
    const [own] = q(`
      SET ROLE anon;
      SELECT public.check_username_available('verifyhidden', '${uid}')::text;
    `);
    if (own !== 'true') {
      out.push('check_username_available reports the holder their own username is taken');
    }
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'username availability check raised an error');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.profiles WHERE id = '${uid}';
         DELETE FROM auth.users WHERE id = '${uid}';`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6g-2. A username that is also a page on the site is refused (US-710), at
//       signup, on an update and in the live check. Someone who already holds
//       one keeps it and can still edit the rest of their profile.
// ---------------------------------------------------------------------------
check('reserved usernames are refused, and an existing holder is left alone', () => {
  const out = [];
  const uid = '00000000-dead-beef-0000-00000000af10';
  const holder = '00000000-dead-beef-0000-00000000af11';
  const as = (id) =>
    `SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${id}', true) IS NULL;`;
  // Every UPDATE below returns 'saved', so one RLS silently skipped is not a pass.
  const refused = (sql) => {
    try {
      if (!q(sql).includes('saved')) out.push(`touched no row: ${sql}`);
      return false;
    } catch (e) {
      return String(e.stderr || e.message).includes('This username is reserved');
    }
  };
  try {
    q(`
      INSERT INTO auth.users (id, email, raw_user_meta_data)
        VALUES ('${uid}', 'reserved1@example.test', '{"username":"press"}'),
               ('${holder}', 'reserved2@example.test', '{"username":"verify-holder"}');
      INSERT INTO public.profiles (id, username) VALUES
        ('${uid}', 'verify-newcomer'), ('${holder}', 'verify-holder')
        ON CONFLICT (id) DO NOTHING;
      ALTER TABLE public.profiles DISABLE TRIGGER refuse_reserved_username;
      UPDATE public.profiles SET username = 'cookies' WHERE id = '${holder}';
      ALTER TABLE public.profiles ENABLE TRIGGER refuse_reserved_username;
    `);

    const [signup] = q(`SELECT username FROM public.profiles WHERE id = '${uid}';`);
    if (signup === 'press') out.push('signup hands out a reserved username');

    if (!refused(`BEGIN; ${as(uid)} UPDATE public.profiles SET username = 'dmca' WHERE id = '${uid}' RETURNING 'saved'; ROLLBACK;`)) {
      out.push('an agent can change their username to a reserved one');
    }
    if (refused(`BEGIN; ${as(uid)} UPDATE public.profiles SET username = 'verify-dmca' WHERE id = '${uid}' RETURNING 'saved'; ROLLBACK;`)) {
      out.push('an ordinary username is refused as reserved');
    }
    if (refused(`BEGIN; ${as(holder)} UPDATE public.profiles SET username = 'cookies', bio = 'x' WHERE id = '${holder}' RETURNING 'saved'; ROLLBACK;`)) {
      out.push('the holder of a reserved username cannot save their own profile');
    }
    const [free] = q(`SELECT public.check_username_available('Privacy-Choices')::text;`);
    if (free !== 'false') out.push('check_username_available offers a reserved username');
    const [own] = q(`SELECT public.check_username_available('cookies', '${holder}')::text;`);
    if (own !== 'true') out.push('check_username_available refuses a holder their own username');
  } catch (e) {
    out.push(
      String(e.stderr || e.message)
        .split('\n')
        .filter((l) => l.includes('ERROR'))
        .join('; ') || 'reserved username check raised an error'
    );
  } finally {
    try {
      q(`DELETE FROM public.profiles WHERE id IN ('${uid}', '${holder}');
         DELETE FROM auth.users WHERE id IN ('${uid}', '${holder}');`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6h. Entitlement must follow what the agent has paid for.
//
//     stripe-webhook wrote status 'canceled' the day cancel_at_period_end was
//     set, and get_user_plan joined only status = 'active' — so a paid-up
//     agent lost their plan the moment they scheduled a cancellation, weeks
//     early. invoice.payment_failed wrote 'past_due' with the same effect and
//     no grace at all (US-118).
//
//     Also asserts the plans table is seeded: nothing ever seeded it, so
//     Pricing rendered an empty grid and get_user_plan fell through to its
//     hard-coded fallback for every agent.
// ---------------------------------------------------------------------------
check('subscription entitlement survives a scheduled cancellation', () => {
  const out = [];
  const uid = '00000000-dead-beef-0000-00000000af05';
  try {
    const [planCount] = q(`SELECT count(*) FROM public.subscription_plans WHERE is_active;`);
    if (Number(planCount) < 4) {
      out.push(`subscription_plans holds ${planCount} active row(s); the seed did not run`);
      return out;
    }

    const [freePrice] = q(`SELECT price_monthly::text FROM public.subscription_plans WHERE name = 'free';`);
    if (freePrice !== '0.00' && freePrice !== '0') {
      out.push(`the free plan costs ${freePrice}`);
    }

    q(`
      INSERT INTO auth.users (id, email) VALUES ('${uid}', 'entitlement@example.test')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username, full_name)
        VALUES ('${uid}', 'entitlementcheck', 'Entitlement Check')
        ON CONFLICT (id) DO UPDATE SET username = 'entitlementcheck';
      DELETE FROM public.user_subscriptions WHERE user_id = '${uid}';
      INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end, cancel_at_period_end)
        SELECT '${uid}', id, 'canceled', now() + interval '20 days', true
        FROM public.subscription_plans WHERE name = 'professional';
    `);

    const [cancelled] = q(
      `SELECT public.get_user_plan('${uid}')->>'plan_name';`
    );
    if (cancelled !== 'professional') {
      out.push(
        `a cancellation scheduled for 20 days' time already reads as "${cancelled}", not professional`
      );
    }

    q(`UPDATE public.user_subscriptions SET status = 'past_due', current_period_end = now() - interval '2 days' WHERE user_id = '${uid}';`);
    const [pastDue] = q(`SELECT public.get_user_plan('${uid}')->>'plan_name';`);
    if (pastDue !== 'professional') {
      out.push(`a payment that just failed already reads as "${pastDue}"; there is no grace`);
    }

    // US-605: the grace is anchored on past_due_since, which a trigger sets on
    // entering past_due and keeps while the row stays there.
    const [stamped] = q(
      `SELECT (past_due_since IS NOT NULL AND past_due_since > now() - interval '1 minute')::text FROM public.user_subscriptions WHERE user_id = '${uid}';`
    );
    if (stamped !== 'true') {
      out.push('entering past_due did not set user_subscriptions.past_due_since to now()');
    }

    // A failed renewal. Stripe has already rolled into the unpaid period, so
    // current_period_end is weeks away; the grace must not follow it.
    q(`UPDATE public.user_subscriptions SET past_due_since = now() - interval '2 days', current_period_start = now() - interval '2 days', current_period_end = now() + interval '28 days' WHERE user_id = '${uid}';`);
    const [renewalFailed] = q(`SELECT public.get_user_plan('${uid}')->>'plan_name';`);
    if (renewalFailed !== 'professional') {
      out.push(`a renewal that failed 2 days ago already reads as "${renewalFailed}"; there is no grace`);
    }
    q(`UPDATE public.user_subscriptions SET past_due_since = now() - interval '10 days', current_period_start = now() - interval '10 days', current_period_end = now() + interval '20 days' WHERE user_id = '${uid}';`);
    const [unpaidPeriod] = q(`SELECT public.get_user_plan('${uid}')->>'plan_name';`);
    if (unpaidPeriod !== 'free') {
      out.push(
        `a renewal that failed 10 days ago still reads as "${unpaidPeriod}"; past_due grace is counted from the end of the unpaid period`
      );
    }

    // Stripe leaves it past_due and rolls into a second unpaid period: the
    // stored current_period_start is now the end of an UNPAID period. The
    // webhook's update does not touch past_due_since; the grace must not reopen.
    q(`UPDATE public.user_subscriptions SET past_due_since = now() - interval '31 days', current_period_start = now() - interval '31 days', current_period_end = now() - interval '1 day' WHERE user_id = '${uid}';`);
    q(`UPDATE public.user_subscriptions SET status = 'past_due', current_period_start = now() - interval '1 day', current_period_end = now() + interval '29 days' WHERE user_id = '${uid}';`);
    const [rolledAgain] = q(`SELECT public.get_user_plan('${uid}')->>'plan_name';`);
    if (rolledAgain !== 'free') {
      out.push(
        `a subscription past_due for 31 days reads as "${rolledAgain}" after Stripe rolled it into another unpaid period; the grace reopens every period`
      );
    }
    const [kept] = q(
      `SELECT (past_due_since < now() - interval '30 days')::text FROM public.user_subscriptions WHERE user_id = '${uid}';`
    );
    if (kept !== 'true') {
      out.push('a period roll while past_due moved past_due_since; it must keep the moment the row entered past_due');
    }
    q(`UPDATE public.user_subscriptions SET past_due_since = NULL WHERE user_id = '${uid}';`);
    const [notCleared] = q(
      `SELECT (past_due_since IS NOT NULL)::text FROM public.user_subscriptions WHERE user_id = '${uid}';`
    );
    if (notCleared !== 'true') {
      out.push('a writer cleared past_due_since while the row stayed past_due, reopening the grace');
    }

    // Leaving past_due clears it; re-entering starts a new clock.
    q(`UPDATE public.user_subscriptions SET status = 'active' WHERE user_id = '${uid}';`);
    const [cleared] = q(
      `SELECT (past_due_since IS NULL)::text FROM public.user_subscriptions WHERE user_id = '${uid}';`
    );
    if (cleared !== 'true') {
      out.push('leaving past_due did not clear past_due_since');
    }
    q(`UPDATE public.user_subscriptions SET status = 'past_due', past_due_since = now() - interval '30 days' WHERE user_id = '${uid}';`);
    const [restarted] = q(
      `SELECT (past_due_since > now() - interval '1 minute')::text FROM public.user_subscriptions WHERE user_id = '${uid}';`
    );
    if (restarted !== 'true') {
      out.push('entering past_due took the writer\'s past_due_since instead of now()');
    }

    q(`UPDATE public.user_subscriptions SET past_due_since = now() - interval '30 days', current_period_start = NULL, current_period_end = now() - interval '30 days' WHERE user_id = '${uid}';`);
    const [expired] = q(`SELECT public.get_user_plan('${uid}')->>'plan_name';`);
    if (expired !== 'free') {
      out.push(`a subscription 30 days past due still reads as "${expired}"; the grace never ends`);
    }

    q(`UPDATE public.user_subscriptions SET status = 'canceled', current_period_end = now() - interval '1 day' WHERE user_id = '${uid}';`);
    const [over] = q(`SELECT public.get_user_plan('${uid}')->>'plan_name';`);
    if (over !== 'free') {
      out.push(`a cancelled subscription whose period ended still reads as "${over}"`);
    }
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'entitlement check raised an error');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.user_subscriptions WHERE user_id = '${uid}';
         DELETE FROM public.profiles WHERE id = '${uid}';
         DELETE FROM auth.users WHERE id = '${uid}';`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 6i. Secrets must not be copied into audit_logs, an account must not be
//     lockable by a stranger, and the webhook column must be bounded.
//
//     audit_table_change serialises to_jsonb(NEW) and is attached to `leads`
//     and `profiles`, so audit_logs held a copy of every encrypted_email and
//     every zapier_webhook_url ever written — and pii-crypto would open a
//     ciphertext for anyone with a JWT. check_login_throttle counted an email's
//     failures across every source address, so five unauthenticated posts
//     locked any account. zapier_webhook_url had no constraint at all, and
//     submit-lead fetches it with the service role from a network that reaches
//     postgres-meta, Kong and GoTrue (US-119).
// ---------------------------------------------------------------------------
check('audit logs redact secrets, lockout is per-address, webhooks are bounded', () => {
  const out = [];
  const uid = '00000000-dead-beef-0000-00000000af06';
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${uid}', 'authz@example.test')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username, full_name)
        VALUES ('${uid}', 'authzcheck', 'Authz Check')
        ON CONFLICT (id) DO UPDATE SET username = 'authzcheck';
      DELETE FROM public.audit_logs WHERE user_id = '${uid}';
      INSERT INTO public.leads (user_id, lead_type, name, encrypted_email, encrypted_phone)
        VALUES ('${uid}', 'buyer', 'Authz Lead', 'enc:v1:VERIFYCIPHERTEXT', 'enc:v1:VERIFYPHONE');
      UPDATE public.profiles
        SET zapier_webhook_url = 'https://hooks.zapier.com/hooks/catch/1/verify/'
        WHERE id = '${uid}';
    `);

    const [leaked] = q(`
      SELECT EXISTS (
        SELECT 1 FROM public.audit_logs
        WHERE user_id = '${uid}' AND details::text LIKE '%VERIFYCIPHERTEXT%'
      )::text;
    `);
    if (leaked !== 'false') {
      out.push('audit_logs holds lead ciphertext; audit_table_change is not redacting');
    }

    const [webhookLeaked] = q(`
      SELECT EXISTS (
        SELECT 1 FROM public.audit_logs
        WHERE user_id = '${uid}' AND details::text LIKE '%hooks.zapier.com%'
      )::text;
    `);
    if (webhookLeaked !== 'false') {
      out.push('audit_logs holds a zapier_webhook_url');
    }

    // The audit entry must still be useful.
    const [recorded] = q(`
      SELECT EXISTS (
        SELECT 1 FROM public.audit_logs
        WHERE user_id = '${uid}' AND details::text LIKE '%Authz Lead%'
      )::text;
    `);
    if (recorded !== 'true') {
      out.push('the audit entry lost the non-secret fields too');
    }

    // An internal URL must be refused by the column itself.
    let accepted = false;
    try {
      execFileSync(
        'psql',
        [
          DB_URL,
          '-tAq',
          '-v',
          'ON_ERROR_STOP=1',
          '-c',
          `UPDATE public.profiles SET zapier_webhook_url = 'http://postgres-meta:8080/tables' WHERE id = '${uid}';`,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      );
      accepted = true;
    } catch {
      /* expected: violates check constraint profiles_zapier_webhook_url_check */
    }
    if (accepted) {
      out.push('profiles.zapier_webhook_url accepted an internal address');
    }

    // Five failures from a stranger must not lock the owner out.
    q(`
      DELETE FROM public.login_attempts WHERE email = 'authz-victim@example.test';
      INSERT INTO public.login_attempts (email, ip_address, success)
        SELECT 'authz-victim@example.test', '10.0.0.1', false FROM generate_series(1, 5);
    `);
    const [victimBlocked] = q(
      `SELECT is_blocked::text FROM public.check_login_throttle('authz-victim@example.test', '203.0.113.9');`
    );
    if (victimBlocked !== 'false') {
      out.push('five failures from one address locked out a visitor from another — anyone can lock any account');
    }

    const [attackerBlocked] = q(
      `SELECT is_blocked::text FROM public.check_login_throttle('authz-victim@example.test', '10.0.0.1');`
    );
    if (attackerBlocked !== 'true') {
      out.push('a brute force from one address is no longer stopped');
    }
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'authorization check raised an error');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.login_attempts WHERE email = 'authz-victim@example.test';
         DELETE FROM public.leads WHERE user_id = '${uid}';
         DELETE FROM public.audit_logs WHERE user_id = '${uid}';
         DELETE FROM public.profiles WHERE id = '${uid}';
         DELETE FROM auth.users WHERE id = '${uid}';`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7. Smoke test the lead pipeline. Lead capture is the platform's core value
//    proposition and is guarded by seven triggers, several of which swallow
//    their own errors, so "the insert succeeded" is not sufficient — assert the
//    side effects too.
// ---------------------------------------------------------------------------
check('lead insert pipeline works end to end', () => {
  const out = [];
  const uid = '00000000-dead-beef-0000-00000000ab01';
  const lid = '00000000-dead-beef-0000-00000000ab02';
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${uid}', 'schemacheck@example.test')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username, full_name)
        VALUES ('${uid}', 'schemacheck', 'Schema Check')
        ON CONFLICT (id) DO NOTHING;
    `);

    // The insert itself. A trigger referencing a bad column aborts this.
    // Contact details go in encrypted_email — US-086 dropped the plaintext
    // columns, so an insert naming `email` would fail here for the wrong
    // reason. The value is not real ciphertext; nothing in this check decrypts.
    q(`
      INSERT INTO public.leads (id, user_id, name, encrypted_email, lead_type, source)
      VALUES ('${lid}', '${uid}', 'Schema Check', 'enc:v1:schemacheck', 'buyer', 'contact_form');
    `);

    // auto_log_lead_creation must have logged an activity.
    const acts = q(
      `SELECT count(*) FROM public.lead_activities WHERE lead_id = '${lid}';`
    );
    if (acts[0] === '0') {
      out.push('lead created but auto_log_lead_creation logged no activity');
    }

    // A note must be attachable to the lead. This used to insert into
    // lead_notes — a second activity store the modal read while every trigger
    // wrote lead_activities. US-102 migrated those rows across and dropped the
    // table, so there is one timeline again.
    q(`
      INSERT INTO public.lead_activities (lead_id, user_id, activity_type, content)
      VALUES ('${lid}', '${uid}', 'note', 'schema check');
    `);
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'lead pipeline raised an error');
  } finally {
    try {
      q(`DELETE FROM public.leads WHERE id = '${lid}';
         DELETE FROM public.profiles WHERE id = '${uid}';
         DELETE FROM auth.users WHERE id = '${uid}';`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7b. The client sphere and open houses (20260923000001).
//
//     Contacts hold the most personal data in the product — children's names,
//     birthdays, what a family is going through — so the isolation between
//     agents is asserted, not assumed. The open house public reads go through
//     SECURITY DEFINER functions precisely so private_notes (lockbox codes)
//     never reaches a visitor; that is asserted too, along with the touch
//     cadence the dashboard's "due for a touch" list is built on.
// ---------------------------------------------------------------------------
check('client sphere is per-agent and open houses hide private notes', () => {
  const out = [];
  const a = '00000000-dead-beef-0000-00000000c0a1';
  const b = '00000000-dead-beef-0000-00000000c0b2';
  const contact = '00000000-dead-beef-0000-00000000c0c3';
  const listing = '00000000-dead-beef-0000-00000000c0d4';
  const oh = '00000000-dead-beef-0000-00000000c0e5';
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES
        ('${a}', 'sphere-a@example.test'), ('${b}', 'sphere-b@example.test')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username, full_name, is_published) VALUES
        ('${a}', 'verifysphere-a', 'Sphere A', true),
        ('${b}', 'verifysphere-b', 'Sphere B', true)
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.listings (id, user_id, address, city, price, status)
        VALUES ('${listing}', '${a}', '1 Verify Way', 'Testville', '500000', 'active');
      INSERT INTO public.contacts (id, user_id, first_name, touch_frequency_days, created_at)
        VALUES ('${contact}', '${a}', 'Pat', 30, '2026-01-01T00:00:00Z');
      INSERT INTO public.open_houses (id, user_id, listing_id, starts_at, ends_at, private_notes)
        VALUES ('${oh}', '${a}', '${listing}', now() + interval '1 day',
                now() + interval '1 day 2 hours', 'lockbox 4321');
    `);

    const [firstDue] = q(`SELECT next_touch_at::date::text FROM public.contacts WHERE id = '${contact}';`);
    if (firstDue !== '2026-01-31') {
      out.push(`next_touch_at is ${firstDue} for a 30-day cadence from 2026-01-01; expected 2026-01-31`);
    }

    // A logged call moves the touch forward; back-filling an older one must not
    // move it back, and a note is not a touch.
    q(`
      INSERT INTO public.contact_interactions (user_id, contact_id, kind, occurred_at)
        VALUES ('${a}', '${contact}', 'call', '2026-03-01T00:00:00Z');
      INSERT INTO public.contact_interactions (user_id, contact_id, kind, occurred_at)
        VALUES ('${a}', '${contact}', 'text', '2026-02-01T00:00:00Z');
      INSERT INTO public.contact_interactions (user_id, contact_id, kind, occurred_at)
        VALUES ('${a}', '${contact}', 'note', '2026-04-01T00:00:00Z');
    `);
    const [touched] = q(
      `SELECT last_contacted_at::date::text || ' ' || next_touch_at::date::text
         FROM public.contacts WHERE id = '${contact}';`
    );
    if (touched !== '2026-03-01 2026-03-31') {
      out.push(`after a call on 03-01, an older text and a later note, contact reads "${touched}"; expected "2026-03-01 2026-03-31"`);
    }

    // Agent B sees none of agent A's sphere, and cannot hang a date off it.
    const [seen] = q(`
      SET ROLE authenticated; SET request.jwt.claim.sub = '${b}';
      SELECT (SELECT count(*) FROM public.contacts)
           + (SELECT count(*) FROM public.contact_interactions)
           + (SELECT count(*) FROM public.open_houses);
    `);
    if (seen !== '0') out.push(`another agent can read ${seen} of this agent's sphere/open house rows`);
    try {
      q(`
        SET ROLE authenticated; SET request.jwt.claim.sub = '${b}';
        INSERT INTO public.contact_key_dates (user_id, contact_id, label, event_date)
          VALUES ('${b}', '${contact}', 'Hijack', '2026-05-05');
      `);
      out.push("another agent could attach a key date to this agent's contact");
    } catch {
      /* expected: the WITH CHECK refuses it */
    }

    // Visitors get the open house, never its private notes.
    const [publicRow] = q(`
      SET ROLE anon;
      SELECT count(*) || ':' || coalesce(string_agg(address, ''), '')
        FROM public.list_public_open_houses('${a}');
    `);
    if (publicRow !== '1:1 Verify Way') {
      out.push(`list_public_open_houses returned "${publicRow}"; expected the one scheduled open house`);
    }
    const leaked = q(`
      SELECT proname FROM pg_proc
       WHERE proname IN ('list_public_open_houses', 'get_public_open_house')
         AND pg_get_function_result(oid) ILIKE '%private_notes%';
    `);
    for (const fn of leaked) out.push(`${fn}() returns private_notes to visitors`);
    const [direct] = q(`SET ROLE anon; SELECT count(*) FROM public.open_houses;`);
    if (direct !== '0') out.push(`anon can select ${direct} open_houses rows directly, private_notes included`);

    // US-669: visitors format the times in the agent's zone, so every visitor
    // read of the open house carries it — including the one-round-trip page.
    // (The username is read back: the auth.users trigger may have made the
    // profile first, so the INSERT above can have been skipped.)
    q(`UPDATE public.profiles SET timezone = 'America/Chicago' WHERE id = '${a}';`);
    const [zones] = q(`
      SET ROLE anon;
      SELECT coalesce((SELECT string_agg(time_zone, ',') FROM public.list_public_open_houses('${a}')), '-')
        || '|' || coalesce((SELECT time_zone FROM public.get_public_open_house('${oh}')), '-')
        || '|' || coalesce(public.get_public_profile_page((SELECT username FROM public.profiles WHERE id = '${a}')) -> 'openHouses' -> 0 ->> 'time_zone', '-');
    `);
    if (zones !== 'America/Chicago|America/Chicago|America/Chicago') {
      out.push(`open-house time_zone for visitors (list|kiosk|page) was "${zones}"; expected the agent's America/Chicago in all three`);
    }

    // US-661: the kiosk is told an open house has ended from the moment
    // get_public_open_house stops serving it, and never for a cancelled one or
    // an unpublished agent's.
    const kiosk = () =>
      q(`SET ROLE anon; SELECT (SELECT count(*) FROM public.get_public_open_house('${oh}')) || '|' || public.open_house_sign_in_ended('${oh}');`)[0];
    for (const [set, want] of [
      [`starts_at = now() - interval '14 hours', ends_at = now() - interval '11 hours'`, '1|false'],
      [`ends_at = now() - interval '13 hours'`, '0|true'],
      [`status = 'cancelled'`, '0|false'],
      [`status = 'completed'`, '0|true'],
    ]) {
      q(`UPDATE public.open_houses SET ${set} WHERE id = '${oh}';`);
      const got = kiosk();
      if (got !== want) out.push(`open house with ${set}: kiosk row | has ended was ${got}; expected ${want}`);
    }
    q(`UPDATE public.profiles SET is_published = false WHERE id = '${a}';`);
    if (kiosk() !== '0|false') out.push("open_house_sign_in_ended answers for an unpublished agent's open house");
    q(`UPDATE public.profiles SET is_published = true WHERE id = '${a}';`);

    q(`UPDATE public.open_houses SET status = 'cancelled' WHERE id = '${oh}';`);
    const [cancelled] = q(`SET ROLE anon; SELECT count(*) FROM public.get_public_open_house('${oh}');`);
    if (cancelled !== '0') out.push('get_public_open_house still serves a cancelled open house');
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'client sphere check raised an error');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.contacts WHERE user_id IN ('${a}', '${b}');
         DELETE FROM public.open_houses WHERE user_id IN ('${a}', '${b}');
         DELETE FROM public.listings WHERE id = '${listing}';
         DELETE FROM public.profiles WHERE id IN ('${a}', '${b}');
         DELETE FROM auth.users WHERE id IN ('${a}', '${b}');`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7c. Deals (US-704, 20261222000704).
//
//     A deal carries a price and a commission and points at three other tables,
//     so what is asserted is: only its owner sees it (a teammate holding the
//     lead does not), it cannot be hung off another agent's client, lead or
//     listing on insert or on update, by the owner or by the service role; the
//     history is written by the database and cannot be written by the agent;
//     deleting a client, lead or listing leaves the deal; deleting the account
//     does not.
// ---------------------------------------------------------------------------
check('deals are owner-only, keep their history and outlive what they point at', () => {
  const out = [];
  const id = (n) => `00000000-dead-beef-0000-0000000704${n}`;
  const [a, b] = [id('a1'), id('b1')];
  const own = { contact: id('a2'), lead: id('a3'), listing: id('a4') };
  const theirs = { contact: id('b2'), lead: id('b3'), listing: id('b4') };
  const deal = id('a5');
  const as = (who, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${who}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  const insert = (cols) => {
    const row = { user_id: a, contact_id: own.contact, side: 'buy', stage: 'consultation', ...cols };
    const values = Object.values(row).map((v) => (v === null ? 'NULL' : `'${v}'`));
    return `INSERT INTO public.deals (${Object.keys(row).join(', ')}) VALUES (${values.join(', ')});`;
  };
  const cleanUp = `RESET ROLE; DELETE FROM auth.users WHERE id IN ('${a}', '${b}');`;
  try {
    q(cleanUp);
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${a}', 'deals-a@example.test'), ('${b}', 'deals-b@example.test');
      INSERT INTO public.profiles (id, username) VALUES ('${a}', 'verifydeals-a'), ('${b}', 'verifydeals-b')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.contacts (id, user_id, first_name) VALUES
        ('${own.contact}', '${a}', 'Pat'), ('${theirs.contact}', '${b}', 'Sam');
      INSERT INTO public.leads (id, user_id, lead_type, name, assigned_to) VALUES
        ('${own.lead}', '${a}', 'buyer', 'Pat', '${b}'), ('${theirs.lead}', '${b}', 'buyer', 'Sam', '${a}');
      INSERT INTO public.listings (id, user_id, address, city, price, status) VALUES
        ('${own.listing}', '${a}', '1 Verify Way', 'Testville', '500000', 'active'),
        ('${theirs.listing}', '${b}', '2 Verify Way', 'Testville', '500000', 'active');
    `);

    as(a, insert({ id: deal, lead_id: own.lead, listing_id: own.listing, commission_type: 'percent', commission_value: 2.5 }));

    // Agent B holds the lead (assigned_to) and still sees neither deal nor history.
    const [seen] = as(b, `SELECT (SELECT count(*) FROM public.deals) + (SELECT count(*) FROM public.deal_stage_history);`);
    if (seen !== '0') out.push(`the teammate the lead is assigned to can read ${seen} of the owner's deal rows`);
    as(b, `UPDATE public.deals SET notes = 'x' WHERE id = '${deal}'; DELETE FROM public.deals WHERE id = '${deal}';`);
    const [untouched] = q(`SELECT count(*) FROM public.deals WHERE id = '${deal}' AND notes IS NULL;`);
    if (untouched !== '1') out.push("another agent changed or deleted this agent's deal");
    if (!refused(() => as(b, insert({ contact_id: theirs.contact })))) out.push('an agent could create a deal owned by somebody else');
    for (const table of ['deals', 'deal_stage_history']) {
      const [can] = q(`SELECT has_table_privilege('anon', 'public.${table}', 'SELECT,INSERT,UPDATE,DELETE')::text;`);
      if (can !== 'false') out.push(`anon holds a privilege on ${table}`);
    }

    for (const [name, value] of Object.entries(theirs)) {
      const column = `${name}_id`;
      const update = `UPDATE public.deals SET ${column} = '${value}' WHERE id = '${deal}';`;
      if (!refused(() => as(a, insert({ [column]: value })))) out.push(`a deal could be created with another agent's ${name}`);
      if (!refused(() => as(a, update))) out.push(`a deal could be moved to another agent's ${name}`);
      if (!refused(() => q(insert({ [column]: value })))) out.push(`the service role could create a deal with another agent's ${name}`);
      if (!refused(() => q(update))) out.push(`the service role could move a deal to another agent's ${name}`);
    }
    if (!refused(() => as(a, `UPDATE public.deals SET user_id = '${b}' WHERE id = '${deal}';`))) out.push('a deal could be given to another agent');

    const invalid = {
      'no client': { contact_id: null },
      'a seller stage on a buyer deal': { stage: 'on_market' },
      'a buyer stage on a seller deal': { side: 'sell', stage: 'touring' },
      'an unknown side': { side: 'both' },
      'a commission with no type': { commission_value: 3 },
      'a commission type with no value': { commission_type: 'flat' },
      'a commission over 100 percent': { commission_type: 'percent', commission_value: 101 },
      'a won deal with no closing date': { status: 'won', final_price: 1 },
      'a lost deal with no reason': { status: 'lost', lost_reason: ' ' },
      'a zero price': { expected_price: 0 },
    };
    for (const [what, cols] of Object.entries(invalid)) {
      if (!refused(() => as(a, insert(cols)))) out.push(`a deal was accepted with ${what}`);
    }
    if (!refused(() => as(a, `UPDATE public.deals SET side = 'sell' WHERE id = '${deal}';`))) out.push('a deal could change sides');

    // An edit is not a move; a move is recorded, and its date is the database's.
    as(a, `UPDATE public.deals SET notes = 'edited', stage_changed_at = '2020-01-01' WHERE id = '${deal}';`);
    as(a, `UPDATE public.deals SET stage = 'touring', stage_changed_at = '2020-01-01' WHERE id = '${deal}';`);
    as(a, `UPDATE public.deals SET status = 'won', actual_close_date = '2026-12-01', final_price = 500000 WHERE id = '${deal}';`);
    const history = as(a, `
      SELECT concat_ws('>', coalesce(from_stage, '-'), to_stage, coalesce(from_status, '-'), to_status)
        FROM public.deal_stage_history WHERE deal_id = '${deal}' ORDER BY changed_at;`).join(' ');
    const expected = '->consultation>->open consultation>touring>open>open touring>touring>open>won';
    if (history !== expected) out.push(`the stage history reads "${history}"; expected "${expected}"`);
    const [forged] = q(`SELECT count(*) FROM public.deals WHERE id = '${deal}' AND stage_changed_at < now() - interval '1 day';`);
    if (forged !== '0') out.push('the browser could set stage_changed_at');
    for (const sql of [
      `INSERT INTO public.deal_stage_history (deal_id, user_id, to_stage, to_status) VALUES ('${deal}', '${a}', 'offer', 'open');`,
      `UPDATE public.deal_stage_history SET changed_at = '2020-01-01';`,
      `DELETE FROM public.deal_stage_history;`,
    ]) {
      if (!refused(() => as(a, sql))) out.push(`an agent could write their own stage history: ${sql.slice(0, 40)}`);
    }

    // The address is kept from the listing; the closed sale outlives all three.
    as(a, `DELETE FROM public.contacts WHERE id = '${own.contact}'; DELETE FROM public.leads WHERE id = '${own.lead}';
           DELETE FROM public.listings WHERE id = '${own.listing}';`);
    const [kept] = q(`
      SELECT concat_ws('|', status, final_price, property_address, coalesce(contact_id, lead_id, listing_id)::text,
             (SELECT count(*) FROM public.deal_stage_history h WHERE h.deal_id = d.id))
        FROM public.deals d WHERE id = '${deal}';`);
    if (kept !== 'won|500000.00|1 Verify Way, Testville|3') out.push(`after its client, lead and listing were deleted the deal reads "${kept}"`);

    // Two tabs cannot turn one lead into two clients.
    as(b, `INSERT INTO public.contacts (user_id, first_name, lead_id) VALUES ('${b}', 'Sam', '${theirs.lead}');`);
    if (!refused(() => as(b, `INSERT INTO public.contacts (user_id, first_name, lead_id) VALUES ('${b}', 'Sam', '${theirs.lead}');`))) {
      out.push('one lead could become two clients of the same agent');
    }

    // Erasing the account takes the deals, live references and all.
    q(insert({ user_id: b, contact_id: theirs.contact, lead_id: theirs.lead, listing_id: theirs.listing }));
    q(`DELETE FROM auth.users WHERE id IN ('${a}', '${b}');`);
    const [left] = q(`
      SELECT (SELECT count(*) FROM public.deals WHERE user_id IN ('${a}', '${b}'))
           + (SELECT count(*) FROM public.deal_stage_history WHERE user_id IN ('${a}', '${b}'));`);
    if (left !== '0') out.push(`${left} deal rows are left after the account was deleted`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').filter((l) => l.includes('ERROR')).join('; ') || String(e.message));
  } finally {
    try {
      q(cleanUp);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7c-1b. Appointments (US-725, 20261223000725).
//
//     notes hold door and lockbox codes, so: the owner's only, and never hung
//     on another agent's records. Completing one is one meeting on the client,
//     however often it is saved, and undoing it takes the meeting away again.
//     The calendar version is the database's and rises only when what a
//     calendar shows has changed.
// ---------------------------------------------------------------------------
check('US-725: appointments are owner-only, log one meeting, and version their calendar entry', () => {
  const out = [];
  const id = (n) => `00000000-dead-beef-0000-0000000725${n}`;
  const [a, b] = [id('a1'), id('b1')];
  const own = { contact: id('a2'), lead: id('a3'), deal: id('a4'), listing: id('a5') };
  const theirs = { contact: id('b2'), lead: id('b3'), deal: id('b4'), listing: id('b5') };
  const appt = id('a6');
  const as = (who, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${who}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  const expect = (what, got, want) => {
    if (got !== want) out.push(`${what}: got "${got}", expected "${want}"`);
  };
  const insert = (cols) => {
    const row = {
      user_id: a, kind: 'showing', starts_at: '2026-03-02T15:00:00Z', ends_at: '2026-03-02T16:00:00Z', ...cols,
    };
    const values = Object.values(row).map((v) => (v === null ? 'NULL' : `'${v}'`));
    return `INSERT INTO public.appointments (${Object.keys(row).join(', ')}) VALUES (${values.join(', ')});`;
  };
  const set = (sql, which = appt) => as(a, `UPDATE public.appointments SET ${sql} WHERE id = '${which}';`);
  const read = (sql) => q(`SELECT ${sql} FROM public.appointments WHERE id = '${appt}';`)[0];
  const meetings = () =>
    q(`SELECT count(*) || '|' || coalesce(max(summary), '') || '|' || coalesce(to_char(max(occurred_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI'), '')
         FROM public.contact_interactions WHERE contact_id = '${own.contact}' AND kind = 'meeting';`)[0];
  const cleanUp = `RESET ROLE; DELETE FROM auth.users WHERE id IN ('${a}', '${b}');`;
  try {
    q(cleanUp);
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${a}', 'appt-a@example.test'), ('${b}', 'appt-b@example.test');
      INSERT INTO public.profiles (id, username) VALUES ('${a}', 'verifyappt-a'), ('${b}', 'verifyappt-b')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.contacts (id, user_id, first_name) VALUES
        ('${own.contact}', '${a}', 'Pat'), ('${theirs.contact}', '${b}', 'Sam');
      INSERT INTO public.leads (id, user_id, lead_type, name, assigned_to) VALUES
        ('${own.lead}', '${a}', 'buyer', 'Lee', '${b}'), ('${theirs.lead}', '${b}', 'buyer', 'Sam', '${a}');
      INSERT INTO public.listings (id, user_id, address, city, price, status) VALUES
        ('${own.listing}', '${a}', '1 Verify Way', 'Testville', '500000', 'active'),
        ('${theirs.listing}', '${b}', '2 Verify Way', 'Testville', '500000', 'active');
      INSERT INTO public.deals (id, user_id, contact_id, side, stage) VALUES
        ('${own.deal}', '${a}', '${own.contact}', 'buy', 'touring'), ('${theirs.deal}', '${b}', '${theirs.contact}', 'buy', 'touring');
    `);
    as(a, insert({
      id: appt, contact_id: own.contact, lead_id: own.lead, deal_id: own.deal, listing_id: own.listing,
      location: '1 Verify Way', notes: 'lockbox 4417', sequence: 40,
    }));

    // The teammate the lead is assigned to sees nothing of it.
    expect('rows another agent reads', as(b, 'SELECT count(*) FROM public.appointments;')[0], '0');
    as(b, `UPDATE public.appointments SET notes = 'x' WHERE id = '${appt}'; DELETE FROM public.appointments WHERE id = '${appt}';`);
    expect('after another agent wrote to it', read('notes'), 'lockbox 4417');
    if (!refused(() => as(b, insert({})))) out.push('an agent could create an appointment owned by somebody else');
    if (!refused(() => as(a, `UPDATE public.appointments SET user_id = '${b}' WHERE id = '${appt}';`))) out.push('an appointment could be given to another agent');
    expect('anon', q(`SELECT has_table_privilege('anon', 'public.appointments', 'SELECT,INSERT,UPDATE,DELETE')::text;`)[0], 'false');
    for (const [name, value] of Object.entries(theirs)) {
      const update = `UPDATE public.appointments SET ${name}_id = '${value}' WHERE id = '${appt}';`;
      for (const [who, run] of [['the agent', (sql) => as(a, sql)], ['the service role', q]]) {
        if (!refused(() => run(insert({ [`${name}_id`]: value })))) out.push(`${who} could create one with another agent's ${name}`);
        if (!refused(() => run(update))) out.push(`${who} could move one to another agent's ${name}`);
      }
    }
    for (const [what, cols] of Object.entries({
      'no end': { ends_at: null },
      'an end before the start': { ends_at: '2026-03-02T14:00:00Z' },
      'an unknown kind': { kind: 'party' },
      'an unknown status': { status: 'maybe' },
    })) {
      if (!refused(() => as(a, insert(cols)))) out.push(`an appointment was accepted with ${what}`);
    }

    // The version: not the browser's, and only for what a calendar shows.
    expect('the first version', read('sequence'), '0');
    set(`notes = 'gate 9', sequence = 40`);
    expect('after a private note', read('sequence'), '0');
    set(`starts_at = '2026-03-02T17:00:00Z', ends_at = '2026-03-02T18:00:00Z'`);
    expect('after it moved', read('sequence'), '1');
    set(`status = 'cancelled'`);
    expect('after it was cancelled', read('sequence'), '2');
    set(`status = 'scheduled'`);
    expect('after it was put back', read('sequence'), '3');

    // One meeting, once, at the time it happened, without the private note.
    set(`status = 'no_show'`);
    expect('meetings after a no-show', meetings(), '0||');
    set(`status = 'completed'`);
    set(`status = 'completed', notes = 'again'`);
    const met = '1|Showing: 1 Verify Way|2026-03-02 17:00';
    expect('meetings after completing it twice', meetings(), met);
    expect('the client was last contacted', q(`SELECT (last_contacted_at AT TIME ZONE 'UTC')::date::text FROM public.contacts WHERE id = '${own.contact}';`)[0], '2026-03-02');
    expect('completing it moved the version', read('sequence'), '3');
    set(`status = 'scheduled'`);
    expect('meetings after undoing it', meetings(), '0||');
    set(`status = 'completed'`);
    expect('meetings after completing it again', meetings(), met);

    // A lead who is not a client gets it on their own timeline; one who has
    // become a client since gets it as a client.
    const [enquiry, later] = [id('c1'), id('c2')];
    as(a, insert({ id: enquiry, lead_id: own.lead }) + insert({ id: later, lead_id: own.lead }));
    const leadMeetings = () => q(`SELECT count(*) FROM public.lead_activities WHERE lead_id = '${own.lead}' AND activity_type = 'meeting';`)[0];
    set(`status = 'completed'`, enquiry);
    set(`status = 'completed'`, enquiry);
    expect("meetings on the lead's timeline", leadMeetings(), '1');
    set(`status = 'scheduled'`, enquiry);
    expect("meetings on the lead's timeline after undoing it", leadMeetings(), '0');
    as(a, `UPDATE public.contacts SET lead_id = '${own.lead}' WHERE id = '${own.contact}';`);
    set(`status = 'completed'`, later);
    expect('the lead who is a client now', meetings().split('|')[0], '2');

    // A client's second enquiry: what was booked on it before it was linked
    // comes with it, and what is booked after finds the client (US-715).
    const [second, before, after] = ['c3', 'c4', 'c5'].map(id);
    q(`INSERT INTO public.leads (id, user_id, lead_type, name) VALUES ('${second}', '${a}', 'buyer', 'Lee');`);
    as(a, insert({ id: before, lead_id: second }));
    as(a, `INSERT INTO public.contact_leads (user_id, contact_id, lead_id) VALUES ('${a}', '${own.contact}', '${second}');`);
    as(a, insert({ id: after, lead_id: second }));
    expect(
      'appointments on the second enquiry that are on the client',
      q(`SELECT count(*) || '|' || max(sequence) FROM public.appointments WHERE id IN ('${before}', '${after}') AND contact_id = '${own.contact}';`)[0],
      '2|0'
    );

    // It outlives what it points at; it does not outlive the account.
    as(a, `DELETE FROM public.contacts WHERE id = '${own.contact}'; DELETE FROM public.leads WHERE id = '${own.lead}';
           DELETE FROM public.deals WHERE id = '${own.deal}'; DELETE FROM public.listings WHERE id = '${own.listing}';`);
    expect('after they were all deleted', read(`status || '|' || (coalesce(contact_id, lead_id, deal_id, listing_id) IS NULL)`), 'completed|true');
    q(`DELETE FROM auth.users WHERE id IN ('${a}', '${b}');`);
    expect('appointments left after the account was deleted', q(`SELECT count(*) FROM public.appointments WHERE user_id = '${a}';`)[0], '0');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').filter((l) => l.includes('ERROR')).join('; ') || String(e.message));
  } finally {
    try {
      q(cleanUp);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7c-2. Closing a deal (US-707, 20261222000707).
//
//     close_deal() writes to five tables. What is asserted: all of it or none
//     (a plan-limit refusal leaves the deal open); called again, or eight times
//     at once, it adds nothing; a correction moves what the close wrote and
//     leaves what the agent wrote; reopening puts things back; another agent
//     can neither call it on this deal nor see its task; and a deal with no
//     client or listing still closes.
// ---------------------------------------------------------------------------
check('closing a deal is all or nothing, once, and can be corrected and reopened', () => {
  const out = [];
  const id = (n) => `00000000-dead-beef-0000-0000000707${n}`;
  const [a, b] = [id('a1'), id('b1')];
  const as = (who, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${who}'; ${sql}`);
  const error = (fn) => {
    try {
      fn();
      return '';
    } catch (e) {
      return String(e.stderr || e.message);
    }
  };
  const expect = (what, got, want) => {
    if (got !== want) out.push(`${what}: got "${got}", expected "${want}"`);
  };
  const close = (deal, { date = '2026-03-05', price = 500000, address = '1 Close Way', extra = '' } = {}) =>
    `SELECT public.close_deal('${deal}', '${date}', ${price}, '${address}', p_time_zone => 'America/Los_Angeles'${extra});`;
  let n = 0;
  /** A client, an active listing and a deal, all agent A's. */
  const start = (side, { contact = null } = {}) => {
    n += 1;
    const d = { deal: id(`d${n}`), contact: contact ?? id(`c${n}`), listing: id(`e${n}`) };
    q(`
      INSERT INTO public.contacts (id, user_id, first_name, relationship) VALUES ('${d.contact}', '${a}', 'Pat', 'active_seller')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.listings (id, user_id, address, city, price, status)
        VALUES ('${d.listing}', '${a}', '1 Close Way', 'Testville', '$525,000', 'active');
      INSERT INTO public.deals (id, user_id, contact_id, listing_id, side, stage)
        VALUES ('${d.deal}', '${a}', '${d.contact}', '${d.listing}', '${side}', 'under_contract');`);
    return d;
  };
  /** Everything a close touches, on one line. */
  const state = (d) =>
    q(`
      SELECT concat_ws(' / ',
        (SELECT concat_ws(',', status, actual_close_date, final_price) FROM public.deals WHERE id = '${d.deal}'),
        (SELECT relationship FROM public.contacts WHERE id = '${d.contact}'),
        (SELECT concat_ws(',', status, price, sold_date) FROM public.listings WHERE id = '${d.listing}'),
        (SELECT string_agg(concat_ws(',', kind, label, event_date, recurs_annually, year_known), ';' ORDER BY event_date, label)
           FROM public.contact_key_dates WHERE contact_id = '${d.contact}'),
        (SELECT string_agg(concat_ws(',', title, task_due_date AT TIME ZONE 'America/Los_Angeles',
                (task_completed_at IS NOT NULL)::text), ';')
           FROM public.lead_activities WHERE deal_id = '${d.deal}'));`)[0];
  const cleanUp = `RESET ROLE; DELETE FROM auth.users WHERE id IN ('${a}', '${b}');`;
  try {
    q(cleanUp);
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${a}', 'close-a@example.test'), ('${b}', 'close-b@example.test');
      INSERT INTO public.profiles (id, username) VALUES ('${a}', 'verifyclose-a'), ('${b}', 'verifyclose-b')
        ON CONFLICT (id) DO UPDATE SET username = excluded.username;`);

    // Sell side, eight calls at once. 7 days after 5 March is 12 March, across
    // no clock change; the correction below goes across one (8 March).
    const sale = start('sell');
    const openSale = 'open / active_seller / active,$525,000';
    expect('before the close', state(sale), openSale);
    execFileSync(
      'bash',
      ['-c', 'for i in 1 2 3 4 5 6 7 8; do psql "$1" -tAq -c "$2" >/dev/null 2>&1 & done; wait', '_', DB_URL,
        `SET ROLE authenticated; SET request.jwt.claim.sub = '${a}'; ${close(sale.deal)}`],
      { stdio: 'ignore' }
    );
    const closedSale =
      'won,2026-03-05,500000.00 / past_client / sold,500000,2026-03-05 / ' +
      'home_anniversary,Sold 1 Close Way in 2026,2026-03-05,t,f / Ask for a review: 1 Close Way,2026-03-12 23:59:59.999,false';
    expect('after eight closes at once', state(sale), closedSale);
    expect('a repeat', as(a, close(sale.deal))[0], '{"outcome": "unchanged"}');
    expect('after a repeat', state(sale), closedSale);
    const [link] = q(`SELECT content FROM public.lead_activities WHERE deal_id = '${sale.deal}';`);
    if (!link?.includes('/verifyclose-a/review')) out.push(`the review task does not hold the agent's review link: ${link}`);

    // The keys, not only the function, refuse a second.
    for (const sql of [
      `INSERT INTO public.contact_key_dates (user_id, contact_id, deal_id, kind, label, event_date) VALUES ('${a}', '${sale.contact}', '${sale.deal}', 'home_anniversary', 'x', '2026-03-06');`,
      `INSERT INTO public.lead_activities (user_id, deal_id, deal_task, activity_type, title) VALUES ('${a}', '${sale.deal}', 'review_request', 'task', 'x');`,
    ]) {
      if (!/duplicate key/.test(error(() => q(sql)))) out.push(`a second row was accepted: ${sql.slice(0, 50)}`);
    }
    if (!error(() => q(`INSERT INTO public.lead_activities (user_id, activity_type, title) VALUES ('${a}', 'task', 'x');`))) {
      out.push('a task with neither a lead nor a deal was accepted');
    }

    // Another agent.
    if (!/no longer exists/.test(error(() => as(b, close(sale.deal, { price: 1 }))))) out.push("another agent could close or correct this agent's deal");
    if (!/no longer exists/.test(error(() => as(b, `SELECT public.reopen_deal('${sale.deal}');`)))) out.push("another agent could reopen this agent's deal");
    expect('deal tasks another agent can read', as(b, `SELECT count(*) FROM public.lead_activities WHERE deal_id IS NOT NULL;`)[0], '0');
    const taskOf = (d) => q(`SELECT id FROM public.lead_activities WHERE deal_id = '${d.deal}';`)[0];
    expect('another agent completing the task', as(b, `SELECT public.complete_deal_task('${taskOf(sale)}');`)[0], 'f');
    as(b, `SELECT public.add_deal_review_task('${sale.deal}', NULL); UPDATE public.lead_activities SET task_completed_at = now() WHERE deal_id = '${sale.deal}'; DELETE FROM public.lead_activities WHERE deal_id = '${sale.deal}';`);
    if (!error(() => as(b, `INSERT INTO public.lead_activities (user_id, deal_id, deal_task, activity_type) VALUES ('${b}', '${sale.deal}', 'review_request', 'task');`))) {
      out.push("another agent could put a task on this agent's deal");
    }
    for (const fn of ['close_deal(uuid,date,numeric,text,uuid,boolean,text,boolean)', 'reopen_deal(uuid,boolean)', 'complete_deal_task(uuid)', 'add_deal_review_task(uuid,text)']) {
      expect(`anon may run ${fn}`, q(`SELECT has_function_privilege('anon', 'public.${fn}', 'EXECUTE')::text;`)[0], 'false');
    }
    expect('after another agent tried', state(sale), closedSale);

    // A correction moves all of it; reopening puts all of it back.
    as(a, close(sale.deal, { date: '2026-03-02', price: 510000.5, address: '1 Close Way, Testville' }));
    expect(
      'after a correction',
      state(sale),
      'won,2026-03-02,510000.50 / past_client / sold,510000.50,2026-03-02 / ' +
        'home_anniversary,Sold 1 Close Way, Testville in 2026,2026-03-02,t,f / Ask for a review: 1 Close Way, Testville,2026-03-09 23:59:59.999,false'
    );
    as(a, `SELECT public.reopen_deal('${sale.deal}'); SELECT public.reopen_deal('${sale.deal}');`);
    expect('after reopening twice', state(sale), openSale);
    as(a, close(sale.deal));
    expect('after closing again', state(sale), closedSale);

    // What the agent finished or changed is theirs: no second review task, and
    // the edited anniversary survives a reopen.
    as(a, `SELECT public.complete_deal_task('${taskOf(sale)}');
           UPDATE public.contact_key_dates SET notes = 'loves tulips' WHERE deal_id = '${sale.deal}';
           SELECT public.reopen_deal('${sale.deal}');`);
    as(a, close(sale.deal));
    expect('after a finished review, a reopen and a close', state(sale), closedSale.replace(',false', ',true'));

    // Buy side: the listing is the agent's own and is not theirs to mark sold,
    // and the agent's own anniversary for the day is the only one.
    const purchase = start('buy');
    as(a, `INSERT INTO public.contact_key_dates (user_id, contact_id, kind, label, event_date)
             VALUES ('${a}', '${purchase.contact}', 'home_anniversary', 'Mine', '2026-03-05');`);
    as(a, close(purchase.deal));
    const task = 'Ask for a review: 1 Close Way,2026-03-12 23:59:59.999,false';
    expect(
      'a purchase with an anniversary already entered',
      state(purchase),
      `won,2026-03-05,500000.00 / past_client / active,$525,000 / home_anniversary,Mine,2026-03-05,t,t / ${task}`
    );
    const typo = start('buy');
    as(a, `INSERT INTO public.contact_key_dates (user_id, contact_id, kind, label, event_date)
             VALUES ('${a}', '${typo.contact}', 'home_anniversary', 'Mine', '2026-03-05');`);
    as(a, close(typo.deal, { date: '2026-02-05' }));
    as(a, close(typo.deal));
    expect(
      'a date corrected onto one the agent had entered',
      state(typo),
      `won,2026-03-05,500000.00 / past_client / active,$525,000 / home_anniversary,Mine,2026-03-05,t,t / ${task}`
    );

    // No client, no listing.
    const bare = start('sell');
    as(a, `DELETE FROM public.contacts WHERE id = '${bare.contact}'; DELETE FROM public.listings WHERE id = '${bare.listing}';`);
    as(a, close(bare.deal));
    expect('a deal with no client or listing', state(bare), `won,2026-03-05,500000.00 / ${task}`);

    // Refused by the plan (3 sold on Free: one above, two here): nothing moves.
    q(`INSERT INTO public.listings (user_id, address, city, price, status)
         SELECT '${a}', 'Filler ' || i, 'Testville', '1', 'sold' FROM generate_series(1, 2) i;`);
    const full = start('sell');
    const refusal = error(() => as(a, close(full.deal)));
    if (!/plan allows/.test(refusal)) out.push(`a close past the sold limit was not refused as one: "${refusal.slice(0, 120)}"`);
    expect('after a plan refusal', state(full), openSale);
    as(a, close(full.deal, { extra: ', p_mark_listing_sold => false' }));
    expect(
      'closed without the listing',
      state(full),
      `won,2026-03-05,500000.00 / past_client / active,$525,000 / home_anniversary,Sold 1 Close Way in 2026,2026-03-05,t,f / ${task}`
    );

    // Refused input, and a lost deal.
    const lost = start('buy');
    for (const [what, args] of Object.entries({
      'a future date': { date: '2199-01-01' },
      'no price': { price: 'NULL' },
      'no address': { address: ' ' },
    })) {
      if (!error(() => as(a, close(lost.deal, args)))) out.push(`a deal closed with ${what}`);
    }
    as(a, `UPDATE public.deals SET status = 'lost', lost_reason = 'Moved away' WHERE id = '${lost.deal}';`);
    if (!/marked lost/.test(error(() => as(a, close(lost.deal))))) out.push('a lost deal could be closed without reopening it');
    as(a, `SELECT public.reopen_deal('${lost.deal}');`);
    expect('a lost deal reopened', state(lost), 'open / active_seller / active,$525,000');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').filter((l) => l.includes('ERROR')).join('; ') || String(e.message));
  } finally {
    try {
      q(cleanUp);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7c-3. A sale price the agent keeps private (US-747, 20261224000747).
//
//     The anon key reads listings directly, so everything a visitor can ask for
//     is asked here as anon after each step, and searched for the number. Then:
//     no write puts it back, a relisting shows the asking price, another agent
//     can neither read nor change it, and its owner still can.
// ---------------------------------------------------------------------------
check('a sale price an agent keeps private reaches no visitor, and comes back when shown', () => {
  const out = [];
  const id = (n) => `00000000-dead-beef-0000-0000000747${n}`;
  const [a, b, contact, listing, deal, plain] = [id('a1'), id('b1'), id('c1'), id('e1'), id('d1'), id('e2')];
  const as = (who, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${who}'; ${sql}`);
  const expect = (what, got, want) => {
    if (got !== want) out.push(`${what}: got "${got}", expected "${want}"`);
  };
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  /** Everything about the listing that a visitor, or another agent, can read. */
  const PUBLIC = `
    SELECT coalesce((SELECT to_jsonb(l)::text FROM public.listings l WHERE l.id = '${listing}'), 'no listing')
        || coalesce(public.get_public_profile_page('verifyprivate-a')::text, 'no page')
        || coalesce((SELECT string_agg(to_jsonb(o)::text, '') FROM public.list_public_open_houses('${a}') o), '')
        || coalesce((SELECT string_agg(to_jsonb(o)::text, '') FROM public.get_public_open_house('${id('f1')}') o), '');`;
  const visible = (what, { shows = [], hides = [] }) => {
    for (const [who, text] of [
      ['a visitor', q(`SET ROLE anon; ${PUBLIC}`).join('')],
      ['another agent', as(b, PUBLIC).join('')],
    ]) {
      if (!text.includes('9 Quiet Way')) out.push(`${what}: ${who} cannot see the listing, so this proves nothing`);
      for (const price of shows) if (!text.includes(price)) out.push(`${what}: ${who} does not see ${price}`);
      for (const price of hides) if (text.includes(price)) out.push(`${what}: ${who} can read ${price}`);
    }
  };
  const mine = () =>
    as(a, `SELECT concat_ws(',', l.status, l.price, p.price) FROM public.listings l
             LEFT JOIN public.listing_private_prices p ON p.listing_id = l.id WHERE l.id = '${listing}';`)[0];
  const close = (price, extra = '') =>
    as(a, `SELECT public.close_deal('${deal}', '2026-03-05', ${price}, '9 Quiet Way'${extra});`)[0];
  const [HIDE, SHOW] = [', p_show_price => false', ', p_show_price => true'];
  const set = (values) => as(a, `UPDATE public.listings SET ${values} WHERE id = '${listing}';`);
  const all = ['612345', '698765', '587654', '641234'];
  const cleanUp = `RESET ROLE; DELETE FROM auth.users WHERE id IN ('${a}', '${b}');`;
  try {
    q(cleanUp);
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${a}', 'private-a@example.test'), ('${b}', 'private-b@example.test');
      INSERT INTO public.profiles (id, username, is_published) VALUES ('${a}', 'verifyprivate-a', true), ('${b}', 'verifyprivate-b', true)
        ON CONFLICT (id) DO UPDATE SET username = excluded.username, is_published = true;
      INSERT INTO public.contacts (id, user_id, first_name, relationship) VALUES ('${contact}', '${a}', 'Pat', 'active_seller');
      INSERT INTO public.listings (id, user_id, address, city, price, status) VALUES
        ('${listing}', '${a}', '9 Quiet Way', 'Testville', '698765', 'active'),
        ('${plain}', '${a}', '10 Quiet Way', 'Testville', '555111', 'sold');
      INSERT INTO public.open_houses (id, user_id, listing_id, starts_at, ends_at)
        VALUES ('${id('f1')}', '${a}', '${listing}', now() + interval '1 day', now() + interval '26 hours');
      INSERT INTO public.deals (id, user_id, contact_id, listing_id, side, stage)
        VALUES ('${deal}', '${a}', '${contact}', '${listing}', 'sell', 'under_contract');`);
    visible('while it is for sale', { shows: ['698765'] });

    close(612345, HIDE);
    visible('closed with the price hidden', { hides: all });
    expect('its owner', mine(), 'sold,,612345');
    expect('the deal keeps its price', as(a, `SELECT final_price FROM public.deals WHERE id = '${deal}';`)[0], '612345.00');
    expect('the plain listing beside it', q(`SELECT price FROM public.listings WHERE id = '${plain}';`)[0], '555111');

    // Corrected by a page that does not know about the choice, and by one that does.
    expect('a repeat', close(612345), '{"outcome": "unchanged"}');
    close(587654);
    visible('corrected without saying', { hides: all });
    expect('after that correction', mine(), 'sold,,587654');
    expect('the choice changed alone', close(587654, SHOW), '{"outcome": "corrected"}');
    visible('then shown', { shows: ['587654'] });
    close(612345, HIDE);
    visible('corrected and hidden in one save', { hides: all });

    // Any other write to the listing: the edit form, a bulk change, a service.
    set("price = '641234', description = 'x'");
    visible('after the edit form', { hides: all });
    q(`UPDATE public.listings SET price = '612345', status = 'sold' WHERE id = '${listing}';`);
    visible('after a service write', { hides: all });
    expect('the edits are kept for the owner', mine(), 'sold,,612345');

    // Relisted: the asking price, even if the form sent the hidden one back.
    set("status = 'active', price = '612345'");
    visible('relisted', { shows: ['698765'], hides: ['612345'] });
    set("status = 'sold'");
    visible('and sold again', { hides: all });
    expect('a status put back keeps the hidden price', mine(), 'sold,,612345');

    as(a, `SELECT public.reopen_deal('${deal}');`);
    visible('reopened', { shows: ['698765'], hides: ['612345'] });
    close(698765);
    visible('closed again, at the asking price', { hides: all });
    expect('at the asking price', mine(), 'sold,,698765');
    as(a, `SELECT public.reopen_deal('${deal}');`);
    close(612345, SHOW);
    visible('closed again and shown', { shows: ['612345'] });
    expect('nothing is left hidden', mine(), 'sold,612345');

    // From the listing itself, which was sold without a deal.
    const toggle = (hidden) => as(a, `SELECT public.set_listing_price_private('${listing}', ${hidden});`)[0];
    expect('hidden from the listing', toggle(true) + toggle(true), 'tf');
    visible('hidden from the listing', { hides: all });
    if (!refused(() => as(b, `SELECT public.set_listing_price_private('${listing}', false);`))) out.push('another agent could show the price');
    expect('hidden prices another agent can read', as(b, 'SELECT count(*) FROM public.listing_private_prices;')[0], '0');
    if (!refused(() => q('SET ROLE anon; SELECT count(*) FROM public.listing_private_prices;'))) out.push('anon can query the hidden prices');
    for (const sql of [
      `DELETE FROM public.listing_private_prices WHERE listing_id = '${listing}';`,
      `INSERT INTO public.listing_private_prices (listing_id, user_id, price) VALUES ('${plain}', '${a}', '1');`,
    ]) {
      if (!refused(() => as(a, sql))) out.push(`a browser could write a hidden price: ${sql.slice(0, 40)}`);
    }
    expect('shown from the listing', toggle(false), 't');
    expect('and back on it', mine(), 'sold,612345');
  } finally {
    q(cleanUp);
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7c-2b. Merging two client records (US-681, 20261223000738).
//
//     Everything on the removed record moves; the agent's choices and the
//     defaults are applied; an opt-out at either address covers the one kept;
//     a record not fingerprinted yet is refused rather than guessed at; and
//     another agent's record can be neither side of a merge.
// ---------------------------------------------------------------------------
check('merging two client records loses nothing and never an opt-out', () => {
  const out = [];
  const id = (n) => `00000000-dead-beef-0000-0000000681${n}`;
  const [a, b] = [id('a1'), id('b1')];
  const as = (who, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${who}'; ${sql}`);
  const error = (fn) => {
    try {
      fn();
      return '';
    } catch (e) {
      return String(e.stderr || e.message);
    }
  };
  const expect = (what, got, want) => {
    if (got !== want) out.push(`${what}: got "${got}", expected "${want}"`);
  };
  const merge = (keep, remove, take = '') => `SELECT public.merge_contacts('${keep}', '${remove}', '{${take}}');`;
  const cleanUp = `RESET ROLE; DELETE FROM auth.users WHERE id IN ('${a}', '${b}');
    DELETE FROM public.client_email_optouts WHERE email_hash LIKE 'm681-%';`;
  const [keep, gone, theirs] = [id('c1'), id('c2'), id('c3')];
  const [leadA, leadB, listing, deal] = [id('d1'), id('d2'), id('e1'), id('e2')];
  try {
    q(cleanUp);
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${a}', 'merge-a@example.test'), ('${b}', 'merge-b@example.test');
      INSERT INTO public.profiles (id, username) VALUES ('${a}', 'verifymerge-a'), ('${b}', 'verifymerge-b')
        ON CONFLICT (id) DO UPDATE SET username = excluded.username;
      INSERT INTO public.leads (id, user_id, name, lead_type) VALUES ('${leadA}', '${a}', 'Dana', 'buyer'), ('${leadB}', '${a}', 'Dana', 'buyer');
      INSERT INTO public.contacts (id, user_id, lead_id, first_name, last_name, relationship, encrypted_email, email_hash,
          encrypted_phone, lookup_hashed_at, address, city, employer, household, tags, notes, last_contacted_at)
        VALUES
        ('${keep}', '${a}', NULL, 'Dana', 'Reyes', 'sphere', 'cipher-keep', 'm681-keep', NULL, now(), NULL, 'Austin', 'Acme',
         '[{"name":"Sam","relation":"spouse"}]', '{vip}', 'Met at the fair', '2026-01-01'),
        ('${gone}', '${a}', '${leadA}', 'D.', 'Reyes', 'active_buyer', 'cipher-gone', 'm681-gone', 'phone-gone', now(), '1 Main St', 'Dallas', 'Globex',
         '[{"name":"sam","relation":"spouse"},{"name":"Leo","relation":"child"}]', '{VIP,golf}', 'Likes tulips', '2026-02-01'),
        ('${theirs}', '${b}', NULL, 'Not', 'Yours', 'sphere', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '[]', '{}', NULL, NULL);
      INSERT INTO public.contact_key_dates (user_id, contact_id, kind, label, event_date) VALUES
        ('${a}', '${keep}', 'birthday', 'Birthday', '1980-05-01'), ('${a}', '${gone}', 'birthday', 'birthday', '1980-05-01'),
        ('${a}', '${gone}', 'anniversary', 'Wedding', '2005-06-01');
      INSERT INTO public.contact_interactions (user_id, contact_id, kind, occurred_at) VALUES
        ('${a}', '${gone}', 'call', '2026-02-01'), ('${a}', '${gone}', 'note', '2026-02-02');
      INSERT INTO public.deals (id, user_id, contact_id, side, stage) VALUES ('${deal}', '${a}', '${gone}', 'buy', 'touring');
      INSERT INTO public.appointments (user_id, contact_id, kind, starts_at, ends_at)
        VALUES ('${a}', '${gone}', 'showing', now(), now() + interval '1 hour');
      INSERT INTO public.client_email_optouts (user_id, email_hash, agent_email_hash, method, contact_id)
        VALUES ('${a}', 'm681-gone', 'agent', 'link', '${gone}');
      INSERT INTO public.client_email_consents (user_id, email_hash, source, origin, wording_version, wording, agreed_at, contact_id)
        VALUES ('${a}', 'm681-gone', 'agent', 'in_person', '1', 'yes', now(), '${gone}');
      INSERT INTO public.client_email_sends (user_id, idempotency_key, contact_id, email_hash, agent_email_hash, category, purpose, subject, status)
        VALUES ('${a}', 'listing:${listing}:${gone}', '${gone}', 'm681-gone', 'agent', 'marketing', 'listing_match', 's', 'sent');`);

    const count = (table, contact) => q(`SELECT count(*) FROM public.${table} WHERE contact_id = '${contact}';`)[0];
    const row = (contact) =>
      q(`SELECT concat_ws('|', first_name, relationship, encrypted_email, encrypted_phone, address, city, employer, lead_id, household, tags, notes, last_contacted_at::date)
           FROM public.contacts WHERE id = '${contact}';`)[0];
    const before = row(keep);

    // Another agent, one id twice, an unknown field: refused, nothing moved.
    for (const [who, k, r] of [[b, keep, gone], [a, keep, theirs], [b, theirs, gone], [a, keep, keep]]) {
      if (!/no longer exists/.test(error(() => as(who, merge(k, r))))) out.push(`${who} could merge ${r} into ${k}`);
      if (!/no longer exists/.test(error(() => as(who, `SELECT public.carry_client_email_records('${k}', '${r}', false);`)))) {
        out.push(`${who} could move the email records of ${r} to ${k}`);
      }
    }
    if (!/unknown field/.test(error(() => as(a, merge(keep, gone, 'user_id'))))) out.push('an unknown field was accepted');
    // Not fingerprinted yet, and the agent has an opt-out on record somewhere.
    q(`UPDATE public.contacts SET email_hash = NULL, lookup_hashed_at = NULL WHERE id = '${keep}';`);
    if (!/still being checked/.test(error(() => as(a, merge(keep, gone))))) out.push('a record with no fingerprint was merged');
    q(`UPDATE public.contacts SET email_hash = 'm681-keep', lookup_hashed_at = now() WHERE id = '${keep}';`);
    expect('after the refusals', row(keep), before);
    expect('dates after the refusals', count('contact_key_dates', gone), '2');

    expect('the answer', as(a, merge(keep, gone, 'relationship,employer'))[0], '{"opted_out": true}');
    expect(
      'the merged record',
      row(keep).replace(/\n+/g, '/'),
      `Dana|active_buyer|cipher-keep|phone-gone|Austin|Globex|${leadA}|` +
        '[{"name": "Sam", "relation": "spouse"}, {"name": "Leo", "relation": "child"}]|{vip,golf}|Met at the fair'
    );
    expect('its notes and last touch', q(`SELECT replace(notes, chr(10), '/') || '|' || last_contacted_at::date FROM public.contacts WHERE id = '${keep}';`)[0], 'Met at the fair//Likes tulips|2026-02-01');
    expect('the removed record', q(`SELECT count(*) FROM public.contacts WHERE id = '${gone}';`)[0], '0');
    for (const [table, want] of [
      ['contact_key_dates', '2'], // the birthday on both is one
      ['contact_interactions', '2'],
      ['deals', '1'],
      ['contact_leads', '1'], // the enquiry the removed record was made from (US-715)
      ['appointments', '1'],
      ['client_email_consents', '1'],
      ['client_email_sends', '1'],
      ['client_email_optouts', '2'],
    ]) {
      expect(`${table} on the merged record`, count(table, keep), want);
    }
    expect('the address kept is opted out', q(`SELECT method FROM public.client_email_optouts WHERE user_id = '${a}' AND email_hash = 'm681-keep';`)[0], 'link');
    expect('the listing already sent', q(`SELECT idempotency_key FROM public.client_email_sends WHERE user_id = '${a}';`)[0], `listing:${listing}:${keep}`);
    // A table that comes to point at contacts must be moved by a merge too, or
    // its rows go with the removed record.
    for (const table of q(`
      SELECT conrelid::regclass::text FROM pg_constraint
       WHERE contype = 'f' AND confrelid = 'public.contacts'::regclass
         AND NOT EXISTS (
           SELECT 1 FROM pg_proc
            WHERE proname IN ('merge_contacts', 'carry_client_email_records')
              AND prosrc ~ ('UPDATE public\\.' || conrelid::regclass::text || '\\M'));`)) {
      out.push(`${table} references contacts, and merge_contacts() does not move its rows`);
    }
    if (!/no longer exists/.test(error(() => as(a, merge(keep, gone))))) out.push('a second merge of the same two did not say one is gone');

    // Two leads: the kept record's link wins. Its address can come from the other.
    const other = id('c4');
    q(`INSERT INTO public.contacts (id, user_id, lead_id, first_name, encrypted_email, email_hash, lookup_hashed_at, address, city)
         VALUES ('${other}', '${a}', '${leadB}', 'Dee', 'cipher-new', 'm681-new', now(), '9 New Rd', 'Waco');
       -- The phone it took cleared its fingerprints; pii-crypto writes them back.
       UPDATE public.contacts SET email_hash = 'm681-keep', lookup_hashed_at = now() WHERE id = '${keep}';`);
    as(a, merge(keep, other, 'name,email,address'));
    expect(
      'after taking name, email and address',
      q(`SELECT concat_ws('|', first_name, last_name, encrypted_email, coalesce(email_hash, 'none'), address, city, lead_id) FROM public.contacts WHERE id = '${keep}';`)[0],
      `Dee|cipher-new|none|9 New Rd|Waco|${leadA}`
    );
    expect('enquiries after merging two records that each had one', count('contact_leads', keep), '2');
    expect('the new address is opted out too', q(`SELECT count(*) FROM public.client_email_optouts WHERE user_id = '${a}' AND email_hash = 'm681-new';`)[0], '1');
    // "Never remind me" and a number are one choice (US-717).
    for (const [what, kept, removed, take, want] of [
      ['never against a number', 'NULL, true', '30, false', '', 'none,true'],
      ['a number picked over never', 'NULL, true', '30, false', 'touch_frequency_days', '30,false'],
      ['never picked over a number', '30, false', 'NULL, true', 'touch_frequency_days', 'none,true'],
      ['never against nothing chosen', 'NULL, false', 'NULL, true', '', 'none,true'],
    ]) {
      const [k, r] = [id('f1'), id('f2')];
      q(`DELETE FROM public.contacts WHERE id = '${k}';
         INSERT INTO public.contacts (id, user_id, first_name, touch_frequency_days, touch_never)
           VALUES ('${k}', '${a}', 'K', ${kept}), ('${r}', '${a}', 'R', ${removed});`);
      as(a, merge(k, r, take));
      expect(what, q(`SELECT coalesce(touch_frequency_days::text, 'none') || ',' || touch_never FROM public.contacts WHERE id = '${k}';`)[0], want);
    }
    for (const fn of ['merge_contacts(uuid,uuid,text[])', 'carry_client_email_records(uuid,uuid,boolean)']) {
      expect(`anon may run ${fn}`, q(`SELECT has_function_privilege('anon', 'public.${fn}', 'EXECUTE')::text;`)[0], 'false');
    }
  } finally {
    try {
      q(cleanUp);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7c-3. An agent's own tasks on a deal (US-718, 20261223000718).
//
//     Asserted: any number per deal; closing, correcting and reopening leave
//     them alone; another agent, and a teammate the deal's lead is assigned to,
//     can neither add, read, finish nor remove one; and a deal task still
//     cannot be inserted directly.
// ---------------------------------------------------------------------------
check("US-718: an agent's own deal tasks are theirs alone and survive a close and a reopen", () => {
  const out = [];
  const id = (n) => `00000000-dead-beef-0000-0000000718${n}`;
  const [a, b, contact, lead, deal] = [id('a1'), id('b1'), id('c1'), id('e1'), id('d1')];
  const as = (who, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${who}'; ${sql}`);
  const error = (who, sql) => {
    try {
      as(who, sql);
      return '';
    } catch (e) {
      return String(e.stderr || e.message);
    }
  };
  const expect = (what, got, want) => {
    if (got !== want) out.push(`${what}: got "${got}", expected "${want}"`);
  };
  const tasks = () =>
    q(`SELECT string_agg(title || ',' || (task_completed_at IS NOT NULL)::text, ';' ORDER BY title)
         FROM public.lead_activities WHERE deal_id = '${deal}' AND deal_task IS NULL;`)[0] ?? '';
  const add = (title, due = "'2026-03-04T23:59:59Z'") => `SELECT public.add_deal_task('${deal}', '${title}', ${due});`;
  const cleanUp = `RESET ROLE; DELETE FROM auth.users WHERE id IN ('${a}', '${b}');`;
  try {
    q(cleanUp);
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${a}', 'dealtask-a@example.test'), ('${b}', 'dealtask-b@example.test');
      INSERT INTO public.profiles (id, username) VALUES ('${a}', 'verifydealtask-a'), ('${b}', 'verifydealtask-b')
        ON CONFLICT (id) DO UPDATE SET username = excluded.username;
      INSERT INTO public.contacts (id, user_id, first_name, relationship) VALUES ('${contact}', '${a}', 'Pat', 'active_buyer');
      INSERT INTO public.leads (id, user_id, lead_type, name) VALUES ('${lead}', '${a}', 'buyer', 'Pat');
      INSERT INTO public.deals (id, user_id, contact_id, lead_id, side, stage)
        VALUES ('${deal}', '${a}', '${contact}', '${lead}', 'buy', 'touring');
      SET session_replication_role = replica;
      UPDATE public.leads SET assigned_to = '${b}' WHERE id = '${lead}';
      SET session_replication_role = origin;`);
    expect('the lead is readable by its assignee', as(b, `SELECT count(*) FROM public.leads WHERE id = '${lead}';`)[0], '1');

    as(a, add('Appraisal'));
    as(a, add('Inspection'));
    as(a, `SELECT public.complete_deal_task(id) FROM public.lead_activities WHERE deal_id = '${deal}' AND title = 'Inspection';`);
    const mine = 'Appraisal,false;Inspection,true';
    expect('two tasks, one done', tasks(), mine);

    if (!/what needs doing/.test(error(a, add('  ')))) out.push('a task with no words was accepted');
    if (!/day it is due/.test(error(a, add('x', 'NULL')))) out.push('a task with no due day was accepted');
    if (!/no longer exists/.test(error(b, add('Theirs')))) out.push("another agent could add a task to this agent's deal");
    for (const who of [a, b]) {
      if (!error(who, `INSERT INTO public.lead_activities (user_id, deal_id, activity_type, title) VALUES ('${who}', '${deal}', 'task', 'x');`)) {
        out.push('a deal task could be inserted directly');
      }
    }
    expect('tasks the assignee can read', as(b, `SELECT count(*) FROM public.lead_activities WHERE deal_id = '${deal}';`)[0], '0');
    as(b, `SELECT public.complete_deal_task(id) FROM (SELECT '${q(`SELECT id FROM public.lead_activities WHERE deal_id = '${deal}' AND title = 'Appraisal';`)[0]}'::uuid AS id) t;
           DELETE FROM public.lead_activities WHERE deal_id = '${deal}';`);
    expect('after another agent tried', tasks(), mine);

    const close = (price) => `SELECT public.close_deal('${deal}', '2026-03-05', ${price}, '1 Task Way');`;
    as(a, close(500000));
    expect('after the close', tasks(), mine);
    as(a, close(510000));
    expect('after a correction', tasks(), mine);
    expect('review tasks', q(`SELECT count(*) FROM public.lead_activities WHERE deal_id = '${deal}' AND deal_task = 'review_request';`)[0], '1');
    as(a, `SELECT public.reopen_deal('${deal}');`);
    expect('after reopening', tasks(), mine);

    as(a, `DELETE FROM public.lead_activities WHERE deal_id = '${deal}' AND title = 'Appraisal';`);
    expect('after the agent removed one', tasks(), 'Inspection,true');
    expect('anon may add one', q(`SELECT has_function_privilege('anon', 'public.add_deal_task(uuid,text,timestamptz)', 'EXECUTE')::text;`)[0], 'false');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').filter((l) => l.includes('ERROR')).join('; ') || String(e.message));
  } finally {
    try {
      q(cleanUp);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7d. Matching buyers to listings (US-708, 20261222000708).
//
//     One matcher read both ways. Asserted: the price reader; each criterion at
//     and past its edge; blank criteria; a fact the listing lacks comes back as
//     "could not be compared" and is never a match; both directions and the
//     counts give one answer; two deals of one client are one buyer; and
//     another agent's buyers and listings, sample data, closed deals and
//     listings that are not active never appear.
// ---------------------------------------------------------------------------
check('US-708: listing prices are read as numbers or not at all', () => {
  // The same table src/lib/listingPrice.test.ts holds the TypeScript reader to
  // (US-714), so what a page shows is what buyers are matched on.
  const cases = JSON.parse(readFileSync(new URL('../src/lib/listingPrice.cases.json', import.meta.url), 'utf8'));
  const keys = Object.keys(cases);
  const got = q(`
    SELECT concat(trim_scale(p[1]), '-', trim_scale(p[2]))
      FROM unnest(ARRAY[${keys.map((k) => `'${k}'`).join(', ')}]) WITH ORDINALITY t(price, n),
           LATERAL public.parse_listing_price(price) p ORDER BY n;`);
  return keys.flatMap((k, i) => {
    const want = cases[k]?.join('-') ?? '-';
    return got[i] === want ? [] : [`"${k}" was read as ${got[i]}; expected ${want}`];
  });
});

check("US-708: buyers and listings match by one rule, and never across agents", () => {
  const out = [];
  const id = (n) => `00000000-dead-beef-0000-0000000708${n}`;
  const [a, b] = [id('a1'), id('b1')];
  const as = (who, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${who}'; ${sql}`);
  const cleanUp = `RESET ROLE; DELETE FROM auth.users WHERE id IN ('${a}', '${b}');`;
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  const sqlValue = (v) => (v === null ? 'NULL' : Array.isArray(v) ? `ARRAY[${v.map((x) => `'${x}'`).join(', ')}]::text[]` : `'${v}'`);
  const insert = (table, row) =>
    `INSERT INTO public.${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(sqlValue).join(', ')});`;
  const listing = id('a2');
  const client = id('a3');
  const deal = id('a4');
  const home = {
    price: '$500,000', bedrooms: 3, bathrooms: 2.5, property_type: 'condo', city: 'Austin', state: 'TX',
    zip_code: '78704-1234', status: 'active', is_sample: false,
  };
  const blank = {
    criteria_min_price: null, criteria_max_price: null, criteria_min_beds: null, criteria_min_baths: null,
    criteria_property_types: null, criteria_areas: null, status: 'open', lost_reason: null,
  };
  const set = (table, row, rowId) =>
    `UPDATE public.${table} SET ${Object.entries(row).map(([k, v]) => `${k} = ${sqlValue(v)}`).join(', ')} WHERE id = '${rowId}';`;
  // 'yes', 'check' (something could not be compared) or 'no', asked both ways and of the counts.
  const verdict = (criteria, facts = {}) => {
    q(set('listings', { ...home, ...facts }, listing) + set('deals', { ...blank, ...criteria }, deal));
    const word = `coalesce((SELECT CASE WHEN is_match THEN 'yes' ELSE 'check' END`;
    const [row] = as(a, `
      SELECT concat_ws('|',
        ${word} FROM public.listing_buyer_matches(p_listing_id => '${listing}')), 'no'),
        ${word} FROM public.listing_buyer_matches(p_deal_id => '${deal}')), 'no'),
        coalesce((SELECT CASE WHEN buyers = 1 AND to_check = 0 THEN 'yes' WHEN buyers = 0 AND to_check = 1 THEN 'check' WHEN buyers + to_check > 1 THEN 'many' END
                    FROM public.listing_buyer_match_counts() WHERE listing_id = '${listing}'), 'no'),
        coalesce((SELECT reason FROM public.listing_buyer_matches(p_deal_id => '${deal}')), '-'));`);
    const [forListing, forDeal, counted, reason] = row.split('|');
    if (forListing !== forDeal || forListing !== counted) {
      out.push(`${JSON.stringify({ ...criteria, ...facts })}: listing says ${forListing}, deal says ${forDeal}, count says ${counted}`);
    }
    return { verdict: forListing, reason };
  };
  try {
    q(cleanUp);
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${a}', 'match-a@example.test'), ('${b}', 'match-b@example.test');
      INSERT INTO public.profiles (id, username) VALUES ('${a}', 'verifymatch-a'), ('${b}', 'verifymatch-b') ON CONFLICT (id) DO NOTHING;
      UPDATE public.profiles SET is_published = true WHERE id IN ('${a}', '${b}');
      ${insert('contacts', { id: client, user_id: a, first_name: 'Pat', last_name: 'Lee' })}
      ${insert('listings', { id: listing, user_id: a, address: '1 Verify Way', ...home })}
      ${insert('deals', { id: deal, user_id: a, contact_id: client, side: 'buy', stage: 'touring' })}
      ${insert('contacts', { id: id('b3'), user_id: b, first_name: 'Sam' })}
      ${insert('listings', { id: id('b2'), user_id: b, address: '2 Verify Way', ...home })}
      ${insert('deals', { id: id('b4'), user_id: b, contact_id: id('b3'), side: 'buy', stage: 'touring' })}
    `);

    const max = (n) => ({ criteria_max_price: n });
    const min = (n) => ({ criteria_min_price: n });
    const areas = (...list) => ({ criteria_areas: list });
    const expected = [
      ['yes', {}],
      ['yes', {}, { price: 'Call for price' }],
      ['yes', max(500000)], ['no', max(499999.99)], ['yes', min(500000)], ['no', min(500000.01)],
      ['yes', max(500000), { price: '500k' }], ['no', max(500000), { price: '$1.2M' }],
      ['yes', max(500000), { price: '$490k - $520k' }], ['yes', min(520000), { price: '$490k - $520k' }],
      ['no', max(480000), { price: '$490k - $520k' }],
      ['check', max(500000), { price: 'Call for price' }], ['check', min(1), { price: '450' }],
      ['no', { ...max(500000), ...areas('Dallas') }, { price: 'Call for price' }],
      ['yes', { criteria_min_beds: 3 }], ['no', { criteria_min_beds: 4 }],
      ['check', { criteria_min_beds: 3 }, { bedrooms: 0 }],
      ['no', { criteria_min_beds: 3 }, { bedrooms: 0, property_type: 'land' }],
      ['yes', { criteria_min_baths: 2.5 }], ['no', { criteria_min_baths: 3 }],
      ['yes', { criteria_property_types: ['townhouse', 'condo'] }], ['no', { criteria_property_types: ['land'] }],
      ['check', { criteria_property_types: ['condo'] }, { property_type: null }],
      ['yes', areas('austin')], ['yes', areas('Austin, TX')], ['no', areas('Austin, MN')], ['no', areas('Dallas', '75201')],
      ['yes', areas('St Louis')], ['yes', areas('78704')], ['yes', areas('Dallas', '78704')],
      ['check', areas('78704'), { zip_code: null }], ['no', areas('Dallas'), { zip_code: null }],
      ['no', { status: 'lost', lost_reason: 'x' }],
      ...['pending', 'under_contract', 'sold', 'draft', 'off_market'].map((status) => ['no', {}, { status }]),
      ['no', {}, { is_sample: true }],
    ];
    for (const [want, criteria, facts = {}] of expected) {
      const where = criteria.criteria_areas?.[0] === 'St Louis' ? { city: 'St. Louis' } : facts;
      const got = verdict(criteria, where).verdict;
      if (got !== want) out.push(`${JSON.stringify({ ...criteria, ...where })} gave ${got}; expected ${want}`);
    }

    const everything = { ...min(400000), ...max(500000), criteria_min_beds: 2, criteria_min_baths: 2, criteria_property_types: ['condo'], ...areas('78704') };
    for (const [criteria, facts, want] of [
      [everything, {}, 'Price fits $400,000 to $500,000; 3 beds; 2.5 baths; Condo; In 78704'],
      [max(500000), { price: 'Call for price' }, 'Price could not be compared'],
      [{}, {}, 'No search details yet, so any listing fits'],
    ]) {
      const { reason } = verdict(criteria, facts);
      if (reason !== want) out.push(`the reason reads "${reason}"; expected "${want}"`);
    }

    // The same client twice is one buyer, and the better fit is the one kept.
    q(set('listings', { ...home, price: 'Call for price' }, listing) + set('deals', { ...blank, ...max(500000) }, deal)
      + insert('deals', { id: id('a5'), user_id: a, contact_id: client, side: 'buy', stage: 'offer' })
      + insert('deals', { id: id('a6'), user_id: a, contact_id: client, side: 'sell', stage: 'on_market' }));
    const [twice] = as(a, `SELECT string_agg(deal_id || ':' || is_match, ',') || '|' || (SELECT buyers || '+' || to_check FROM public.listing_buyer_match_counts())
      FROM public.listing_buyer_matches('${listing}');`);
    if (twice !== `${id('a5')}:true|1+0`) out.push(`a client with two buying deals came back as ${twice}`);

    // Both agents are published, so each can read the other's listing row. Neither may match with it.
    q(set('listings', home, listing));
    const [foreign] = as(b, `
      SELECT concat_ws('|', (SELECT count(*) FROM public.listing_buyer_matches('${listing}')),
        (SELECT count(*) FROM public.listing_buyer_matches(NULL, '${deal}')),
        (SELECT string_agg(client_name || '@' || address, ',') FROM public.listing_buyer_matches()),
        (SELECT string_agg(listing_id::text, ',') FROM public.listing_buyer_match_counts()));`);
    if (foreign !== `0|0|Sam@2 Verify Way, Austin|${id('b2')}`) out.push(`another agent sees ${foreign}`);
    const [team] = as(a, `SELECT string_agg(DISTINCT client_name, ',') FROM public.listing_buyer_matches();`);
    if (team !== 'Pat Lee') out.push(`the owner sees buyers ${team}; expected only their own`);

    // A sample lead is not a buyer, whether the deal or the client holds it.
    q(`DELETE FROM public.deals WHERE user_id = '${a}' AND id <> '${deal}';
       ${insert('leads', { id: id('a7'), user_id: a, lead_type: 'buyer', name: 'Sample', is_sample: true })}
       UPDATE public.contacts SET lead_id = '${id('a7')}' WHERE id = '${client}';`);
    if (verdict({}).verdict !== 'no') out.push('a client made from a sample lead matched');
    // Nor is a deal whose client has been deleted.
    q(`UPDATE public.contacts SET lead_id = NULL WHERE id = '${client}';`);
    if (verdict({}).verdict !== 'yes') out.push('unlinking the sample lead did not bring the buyer back');
    q(`DELETE FROM public.contacts WHERE id = '${client}';`);
    if (verdict({}).verdict !== 'no') out.push('a deal with no client left still counted as a buyer');

    for (const [what, row] of Object.entries({
      'a lowest price above the highest': { ...min(2), ...max(1) },
      'an unknown property type': { criteria_property_types: ['castle'] },
      'an empty area list': { criteria_areas: [] },
      'zero bedrooms': { criteria_min_beds: 0 },
    })) {
      if (!refused(() => q(set('deals', row, deal)))) out.push(`criteria were accepted with ${what}`);
    }
    q(insert('deals', { id: id('b5'), user_id: b, contact_id: id('b3'), side: 'sell', stage: 'on_market' }));
    if (!refused(() => q(set('deals', max(1), id('b5'))))) out.push('a seller deal accepted buyer criteria');
    for (const fn of ['listing_buyer_matches(uuid, uuid)', 'listing_buyer_match_counts()', 'parse_listing_price(text)', 'match_city_key(text)']) {
      const [can] = q(`SELECT has_function_privilege('anon', 'public.${fn}', 'EXECUTE')::text;`);
      if (can !== 'false') out.push(`anon can call ${fn}`);
    }
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').filter((l) => l.includes('ERROR')).join('; ') || String(e.message));
  } finally {
    try {
      q(cleanUp);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7e. Follow-up workflows (US-705, 20261222000705).
//
//     A run emails a client, so what is asserted is who gets one and that no
//     step is handed out twice: one run per lead and per deal stage; none for a
//     sample, a locked lead, an opted-out person, an old lead or another
//     agent's lead; a broken workflow never costs the lead; eight claimers at
//     once share the steps without overlap; a lost lease records nothing; the
//     fourth failure ends the run; and closing, opting out, switching off and a
//     long delay each end it with their reason.
// ---------------------------------------------------------------------------
check('workflow runs start once, are claimed once, and stop when they should', () => {
  const out = [];
  const id = (n) => `00000000-dead-beef-0000-0000000705${n}`;
  const [a, b] = [id('a1'), id('b1')];
  const wf = { leads: id('a2'), deals: id('a3'), broken: id('a4'), theirs: id('b2') };
  const expect = (what, got, want) => {
    if (String(got) !== String(want)) out.push(`${what}: got ${got}, expected ${want}`);
  };
  const one = (sql) => q(sql)[0] ?? '';
  const as = (who, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${who}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  const node = (nid, type, subtype, config = {}) => ({ id: nid, type, subtype, label: nid, config });
  const graph = (...nodes) =>
    `'${JSON.stringify(nodes)}', '${JSON.stringify(nodes.slice(1).map((n, i) => ({ source: nodes[i].id, target: n.id })))}'`;
  const email = node('mail', 'action', 'send_email', { subject: 'S', body: 'B' });
  const lead = (n, cols = {}) => {
    const row = { id: id(n), user_id: a, lead_type: 'buyer', name: 'Pat Smith', email_hash: `h-${n}`, ...cols };
    q(`INSERT INTO public.leads (${Object.keys(row).join(', ')})
         VALUES (${Object.values(row).map((v) => (/^now\(\)/.test(v) ? v : `'${v}'`)).join(', ')});`);
    return row.id;
  };
  const runs = (where) => one(`SELECT count(*) FROM public.workflow_executions WHERE ${where};`);
  const due = (where) => q(`UPDATE public.workflow_execution_queue SET scheduled_for = now() - interval '1 minute',
                              locked_at = NULL WHERE execution_id IN (SELECT id FROM public.workflow_executions WHERE ${where});`);
  const claim = () => JSON.parse(one('SET ROLE service_role; SELECT public.claim_workflow_step();'));
  const finish = (step, result, extra = '') =>
    one(`SET ROLE service_role; SELECT public.finish_workflow_step('${step.queue_id}', '${step.lease}', '${result}', 'action', 'x'${extra});`);
  const ended = (leadId) =>
    one(`SELECT status || ' ' || coalesce(stop_reason, '-') FROM public.workflow_executions WHERE lead_id = '${leadId}';`);
  const cleanUp = `RESET ROLE; DELETE FROM auth.users WHERE id IN ('${a}', '${b}');
                   DELETE FROM public.email_suppressions WHERE email_hash LIKE 'h-c%';`;
  try {
    q(cleanUp);
    const [others] = q(`SELECT count(*) FROM public.workflow_execution_queue;`);
    if (others !== '0') return [`${others} queued steps from elsewhere would be claimed; run this on a scratch database`];
    q(`INSERT INTO auth.users (id, email) VALUES ('${a}', 'us705a@example.test'), ('${b}', 'us705b@example.test');
       INSERT INTO public.profiles (id, username) VALUES ('${a}', 'verifyflow-a'), ('${b}', 'verifyflow-b') ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end)
         SELECT '${a}', id, 'active', now() + interval '20 days' FROM public.subscription_plans WHERE name = 'professional';`);
    const early = lead('c0');
    q(`INSERT INTO public.workflows (id, user_id, name, is_active, nodes, edges) VALUES
         ('${wf.leads}', '${a}', 'Buyers', true, ${graph(node('t', 'trigger', 'lead_created', { leadTypes: ['buyer'] }), email)}),
         ('${wf.deals}', '${a}', 'Closed', true, ${graph(node('t', 'trigger', 'deal_stage_changed', { side: 'any', stage: 'won' }), email)}),
         ('${wf.theirs}', '${b}', 'Not yours', true, ${graph(node('t', 'trigger', 'lead_created'), email)});
       INSERT INTO public.workflows (id, user_id, name, is_active, nodes) VALUES
         ('${wf.broken}', '${a}', 'Broken', true, '{"not": "a list"}');`);
    expect('switching a workflow on enrolled an existing lead', runs(`lead_id = '${early}'`), 0);

    // Who is enrolled. The broken workflow is active throughout: no insert below may fail.
    const first = lead('c1');
    expect("a new buyer's runs", one(`SELECT string_agg(workflow_id || ' ' || user_id, ',') FROM public.workflow_executions WHERE lead_id = '${first}';`), `${wf.leads} ${a}`);
    expect('a seller joined a buyers workflow', runs(`lead_id = '${lead('c2', { lead_type: 'seller' })}'`), 0);
    expect('a sample lead was enrolled', runs(`lead_id = '${lead('c3', { is_sample: 'true' })}'`), 0);
    expect('an old lead was enrolled', runs(`lead_id = '${lead('c4', { created_at: "now() - interval '3 days'" })}'`), 0);
    expect('the same person was enrolled twice at once', runs(`lead_id = '${lead('c5', { email_hash: 'h-c1' })}'`), 0);
    q(`INSERT INTO public.client_email_optouts (user_id, email_hash, agent_email_hash, method) VALUES ('${a}', 'h-c6', 'x', 'link');`);
    expect('an opted-out person was enrolled', runs(`lead_id = '${lead('c6')}'`), 0);

    // A deal: once for the stage, however often it is reopened and won.
    q(`INSERT INTO public.contacts (id, user_id, first_name) VALUES ('${id('d1')}', '${a}', 'Pat');
       INSERT INTO public.deals (id, user_id, contact_id, side, stage) VALUES ('${id('d2')}', '${a}', '${id('d1')}', 'buy', 'consultation');`);
    expect('a deal that is not won was enrolled', runs(`deal_id = '${id('d2')}'`), 0);
    q(`UPDATE public.deals SET status = 'won', actual_close_date = current_date, final_price = 500000 WHERE id = '${id('d2')}';`);
    expect('a won deal', runs(`deal_id = '${id('d2')}'`), 1);
    q(`UPDATE public.deals SET status = 'open', actual_close_date = NULL, final_price = NULL WHERE id = '${id('d2')}';`);
    q(`SET ROLE service_role; SELECT public.stop_ended_workflow_runs();`);
    expect('a reopened deal', one(`SELECT stop_reason FROM public.workflow_executions WHERE deal_id = '${id('d2')}';`), 'deal_moved_on');
    q(`UPDATE public.deals SET status = 'won', actual_close_date = current_date, final_price = 500000 WHERE id = '${id('d2')}';`);
    expect('a deal won twice', runs(`deal_id = '${id('d2')}'`), 1);
    // An old sale typed in now is a record, not a client who has just closed.
    q(`INSERT INTO public.contacts (id, user_id, first_name, relationship) VALUES ('${id('d8')}', '${a}', 'Old', 'active_buyer');
       INSERT INTO public.deals (id, user_id, contact_id, side, stage) VALUES ('${id('d9')}', '${a}', '${id('d8')}', 'buy', 'consultation');
       UPDATE public.deals SET status = 'won', actual_close_date = current_date - 31, final_price = 500000 WHERE id = '${id('d9')}';`);
    expect('a sale that closed over 30 days ago was enrolled', runs(`deal_id = '${id('d9')}'`), 0);

    // The browser: reads its own, stops its own, and nothing else.
    expect("another agent sees this agent's runs", as(b, 'SELECT count(*) FROM public.workflow_executions;')[0], 0);
    expect("another agent stopped this agent's run", as(b, `SELECT public.stop_workflow_run(id) FROM public.workflow_executions;`).length, 0);
    const run = one(`SELECT id FROM public.workflow_executions WHERE lead_id = '${first}';`);
    expect("another agent stopped this agent's run by id", as(b, `SELECT public.stop_workflow_run('${run}');`)[0], 'f');
    for (const [what, sql] of [
      ['claim a step', 'SELECT public.claim_workflow_step();'],
      ['add a run', `INSERT INTO public.workflow_executions (workflow_id, user_id, workflow_version, trigger_type) VALUES ('${wf.leads}', '${a}', 1, 'lead_created');`],
      ['change a run', `UPDATE public.workflow_executions SET next_step_at = now();`],
      ['read the queue', 'SELECT * FROM public.workflow_execution_queue;'],
    ]) {
      if (!refused(() => as(a, sql))) out.push(`an agent could ${what}`);
    }

    // Eight connections at once, each claiming until nothing is left. Read from
    // stdin, so that every claim is its own transaction, as it is for the job.
    // They wait for the same moment, or the first is done before the last connects.
    q(`DELETE FROM public.workflow_executions;`);
    const many = Array.from({ length: 40 }, (_, i) => lead(String(i + 10)));
    due(`user_id = '${a}'`);
    const [start] = q(`SELECT clock_timestamp() + interval '1.5 seconds';`);
    const claimLoop = `SET ROLE service_role; SELECT pg_sleep(extract(epoch FROM '${start}'::timestamptz - clock_timestamp()));\n` +
      Array.from({ length: 40 }, () => 'SELECT public.claim_workflow_step();').join('\n');
    const claims = execFileSync(
      'bash',
      ['-c', 'for i in 1 2 3 4 5 6 7 8; do psql "$0" -tAq -v ON_ERROR_STOP=1 <<< "$1" & done; for p in $(jobs -p); do wait "$p" || exit 1; done', DB_URL, claimLoop],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    ).split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.state === 'run');
    expect('steps handed to eight claimers', claims.length, many.length);
    expect('different steps handed out', new Set(claims.map((c) => c.run_id)).size, many.length);
    expect('a leased step was claimed again', claim().state, 'none');

    // A lease that ran out: the step goes to someone else, and the first holder's answer is dropped.
    const [slow] = claims;
    q(`UPDATE public.workflow_execution_queue SET locked_at = now() - interval '11 minutes' WHERE id = '${slow.queue_id}';`);
    let held = claim();
    expect('the step of a crashed runner', held.run_id, slow.run_id);
    expect('the try after a crash', held.attempt, 2);
    expect('the crashed runner recorded a result', finish(slow, 'done'), 'lost');
    expect('a failed step', finish(held, 'retry', ", _delay_seconds => 0"), 'recorded');
    held = claim();
    finish(held, 'retry', ", _delay_seconds => 0");
    held = claim();
    expect('the last try', held.attempt, 4);
    finish(held, 'retry', ", _delay_seconds => 0, _message => 'no'");
    expect('after four failures', one(`SELECT status || ' ' || stop_reason || ' ' || error_message FROM public.workflow_executions WHERE id = '${held.run_id}';`), 'failed step_failed no');

    // A step moves the run on once its wait is over, and not back to a step it has taken.
    const next = claims[1];
    finish(next, 'done', ", _next_node => 'mail', _delay_seconds => 86400");
    expect('a delayed step was handed out early', claim().state, 'none');
    due(`id = '${next.run_id}'`);
    held = claim();
    expect('the step after a wait', `${held.node_id} ${held.attempt}`, 'mail 1');
    finish(held, 'done', ", _next_node => 't'");
    expect('a run at its end', one(`SELECT status FROM public.workflow_executions WHERE id = '${next.run_id}';`), 'completed');

    // What ends a run.
    q(`DELETE FROM public.workflow_executions;`);
    const [closed, gone, bounced, late, stopped] = ['f1', 'f2', 'f3', 'f4', 'f5'].map((n) => lead(n, { email_hash: `h-c${n}` }));
    due(`user_id = '${a}'`);
    q(`UPDATE public.leads SET status = 'lost' WHERE id = '${closed}';
       INSERT INTO public.client_email_optouts (user_id, email_hash, agent_email_hash, method) VALUES ('${a}', 'h-cf2', 'x', 'link');
       INSERT INTO public.email_suppressions (email_hash, source, method) VALUES ('h-cf3', 'resend', 'bounce');
       UPDATE public.workflow_execution_queue SET scheduled_for = now() - interval '73 hours'
        WHERE execution_id = (SELECT id FROM public.workflow_executions WHERE lead_id = '${late}');`);
    expect('stopping a run', as(a, `SELECT public.stop_workflow_run(id) FROM public.workflow_executions WHERE lead_id = '${stopped}';`)[0], 't');
    while (claim().state === 'stopped');
    expect('a lost lead', ended(closed), 'cancelled lead_closed');
    expect('an unsubscribed client', ended(gone), 'cancelled unsubscribed');
    expect('a bounced address', ended(bounced), 'cancelled suppressed');
    expect('a step three days late', ended(late), 'cancelled too_late');
    expect('a run the agent stopped', ended(stopped), 'cancelled stopped_by_agent');

    const last = lead('f6');
    q(`UPDATE public.workflows SET is_active = false WHERE id = '${wf.leads}';`);
    expect('switching off', ended(last), 'cancelled switched_off');
    q(`UPDATE public.workflows SET is_active = true WHERE id = '${wf.leads}';`);
    due(`lead_id = '${last}'`);
    expect('switching back on restarted a run', claim().state, 'none');

    // Over the plan's monthly allowance: stored, locked, not enrolled.
    q(`DELETE FROM public.user_subscriptions WHERE user_id = '${a}';`);
    const [limit] = q(`SELECT public.plan_limit('${a}', 'leads_per_month');`);
    if (Number(limit) >= 0) {
      q(`INSERT INTO public.leads (user_id, lead_type, name) SELECT '${a}', 'seller', 'Filler' FROM generate_series(1, ${Number(limit)});`);
      expect('a locked lead was enrolled', runs(`lead_id = '${lead('f7')}'`), 0);
    }
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').filter((l) => l.includes('ERROR')).join('; ') || String(e.message));
  } finally {
    q(cleanUp);
  }
  return out;
});

// 7e. The four ready-made workflows (US-706). Their words are checked by
//     workflow-templates.test.ts; here, that an agent can read them.
check('the workflow templates are there for an agent to copy', () => {
  const names = q(`SET ROLE authenticated; SELECT name FROM public.workflow_templates WHERE is_public ORDER BY id;`);
  const want = ['New buyer', 'New seller', 'Open house follow-up', 'Past client check-in'];
  return want.filter((name) => !names.includes(name)).map((name) => `missing: ${name}`);
});

// ---------------------------------------------------------------------------
// 7b2. Unpublishing a page hides everything on it (US-308).
//
//      The profile row has been gated on is_published since 20260808000002,
//      but the visitor policies on listings, links and testimonials looked
//      only at the row itself, so an unpublished agent's listings, links and
//      reviews stayed readable by user id. Each table (custom_pages since
//      US-674), the two open house RPCs, the response-time aggregate and
//      profile_shows_branding (a read of the plan, US-674) are asserted for a visitor, for
//      another signed-in agent, and for the owner, then again once published.
// ---------------------------------------------------------------------------
check("an unpublished agent's listings, links, reviews, open houses, custom page and plan are hidden from visitors", () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000030801';
  const other = '00000000-dead-beef-0000-000000030802';
  const listing = '00000000-dead-beef-0000-0000003080a1';
  const oh = '00000000-dead-beef-0000-0000003080b1';
  const as = (role, sub, sql) =>
    q(`SET ROLE ${role}; ${sub ? `SET request.jwt.claim.sub = '${sub}';` : ''} ${sql}`);
  const visible = (role, sub) => {
    const [row] = as(
      role,
      sub,
      `SELECT (SELECT count(*) FROM public.listings WHERE user_id = '${agent}')
           || '|' || (SELECT count(*) FROM public.links WHERE user_id = '${agent}')
           || '|' || (SELECT count(*) FROM public.testimonials WHERE user_id = '${agent}')
           || '|' || (SELECT count(*) FROM public.list_public_open_houses('${agent}'))
           || '|' || (SELECT count(*) FROM public.get_public_open_house('${oh}'))
           || '|' || coalesce(public.public_agent_response_hours('${agent}')::text, 'null')
           || '|' || (SELECT count(*) FROM public.custom_pages WHERE user_id = '${agent}')
           || '|' || coalesce(public.profile_shows_branding('${agent}')::text, 'null');`
    );
    return row;
  };
  // US-674 added the page-builder page and the branding flag (a read of the plan).
  const NONE = '0|0|0|0|0|null|0|null';
  const ALL = '1|1|1|1|1|2.0|1|true';
  try {
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${agent}', 'us308agent@example.test'), ('${other}', 'us308other@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.profiles (id, username, full_name, is_published) VALUES
         ('${agent}', 'us308agent', 'Unpublished Agent', false),
         ('${other}', 'us308other', 'Other Agent', true)
         ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, is_published = EXCLUDED.is_published;
       INSERT INTO public.listings (id, user_id, address, city, price, status)
         VALUES ('${listing}', '${agent}', '308 Hidden Ln', 'Austin', '650000', 'active');
       INSERT INTO public.links (user_id, title, url, position, is_active)
         VALUES ('${agent}', 'Book a call', 'https://example.test/book', 1, true);
       INSERT INTO public.testimonials (user_id, client_name, review, rating, is_published)
         VALUES ('${agent}', 'A client', 'Sold our house in a week', 5, true);
       INSERT INTO public.open_houses (id, user_id, listing_id, starts_at, ends_at, is_public, private_notes)
         VALUES ('${oh}', '${agent}', '${listing}', now() + interval '1 day',
                 now() + interval '1 day 2 hours', true, 'lockbox 0308');
       INSERT INTO public.leads (user_id, lead_type, name, created_at, first_responded_at)
         SELECT '${agent}', 'buyer', 'Lead ' || g, now() - interval '3 hours', now() - interval '1 hour'
           FROM generate_series(1, 5) g;
       INSERT INTO public.custom_pages (user_id, slug, title, published, is_active)
         VALUES ('${agent}', 'us308agent', 'My page', true, true);`);

    const anonSees = visible('anon', null);
    if (anonSees !== NONE)
      out.push(`unpublished: a visitor sees "${anonSees}" (listings|links|reviews|open houses|kiosk|response hours|custom page|branding); expected "${NONE}"`);
    const otherSees = visible('authenticated', other);
    if (otherSees !== NONE)
      out.push(`unpublished: another signed-in agent sees "${otherSees}"; expected "${NONE}"`);
    const ownerSees = visible('authenticated', agent);
    if (ownerSees !== ALL)
      out.push(`unpublished: the owner sees "${ownerSees}" of their own page; expected "${ALL}" (preview and kiosk)`);

    // A NULL is unpublished for the profile row, so it is for its content too.
    q(`UPDATE public.profiles SET is_published = NULL WHERE id = '${agent}';`);
    const nullSees = visible('anon', null);
    if (nullSees !== NONE) out.push(`is_published NULL: a visitor sees "${nullSees}"; expected "${NONE}"`);

    q(`UPDATE public.profiles SET is_published = true WHERE id = '${agent}';`);
    const publishedSees = visible('anon', null);
    if (publishedSees !== ALL)
      out.push(`published: a visitor sees "${publishedSees}"; expected "${ALL}" — publishing must still show the page`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.open_houses WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.custom_pages WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.leads WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.testimonials WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.links WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.listings WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.profiles WHERE id IN ('${agent}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${agent}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7b3. Link clicks count only on links a visitor can see (US-396 / US-317).
//
//      increment_link_clicks is SECURITY DEFINER and callable by anon, so it
//      bypasses the US-308 links policy. It must refuse — quietly, without
//      writing a rate-limit bucket — a link on an unpublished page or a link
//      the agent switched off, while the owner and a published page still
//      count.
// ---------------------------------------------------------------------------
check('increment_link_clicks counts only links a visitor can see', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000039601';
  const live = '00000000-dead-beef-0000-0000003960a1';
  const off = '00000000-dead-beef-0000-0000003960a2';
  const click = (role, sub, link) =>
    q(`SET ROLE ${role}; ${sub ? `SET request.jwt.claim.sub = '${sub}';` : ''}
       SELECT public.increment_link_clicks('${link}', 'us396-visitor');`);
  const counts = () =>
    q(`SELECT (SELECT click_count FROM public.links WHERE id = '${live}')
           || '|' || (SELECT click_count FROM public.links WHERE id = '${off}')
           || '|' || (SELECT count(*) FROM public.rate_limit_entries WHERE identifier LIKE 'us396-visitor%');`)[0];
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'us396@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.profiles (id, username, full_name, is_published)
         VALUES ('${agent}', 'us396agent', 'Link Click Agent', false)
         ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, is_published = false;
       INSERT INTO public.links (id, user_id, title, url, position, is_active, click_count) VALUES
         ('${live}', '${agent}', 'Live', 'https://example.test/a', 1, true, 0),
         ('${off}', '${agent}', 'Off', 'https://example.test/b', 2, false, 0);
       DELETE FROM public.rate_limit_entries WHERE identifier LIKE 'us396-visitor%';`);

    click('anon', null, live);
    click('anon', null, off);
    click('anon', null, '00000000-dead-beef-0000-0000003960ff');
    let seen = counts();
    if (seen !== '0|0|0')
      out.push(`unpublished: anon clicks left "${seen}" (live|off|rate-limit rows); expected "0|0|0"`);

    q(`UPDATE public.profiles SET is_published = NULL WHERE id = '${agent}';`);
    click('anon', null, live);
    seen = counts();
    if (seen !== '0|0|0') out.push(`is_published NULL: anon click left "${seen}"; expected "0|0|0"`);

    click('authenticated', agent, live);
    seen = counts();
    if (!seen.startsWith('1|0|'))
      out.push(`unpublished: the owner's click left "${seen}"; expected live=1 (owner exempt)`);

    q(`UPDATE public.profiles SET is_published = true WHERE id = '${agent}';`);
    click('anon', null, live);
    click('anon', null, off);
    seen = counts();
    if (!seen.startsWith('2|0|'))
      out.push(`published: anon clicks left "${seen}"; expected live=2, off=0 — an inactive link must not count`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.rate_limit_entries WHERE identifier LIKE 'us396-visitor%';
         DELETE FROM public.links WHERE user_id = '${agent}';
         DELETE FROM public.profiles WHERE id = '${agent}';
         DELETE FROM auth.users WHERE id = '${agent}';`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 7c. Plan limits hold (20260923000002).
//
//     A tier is only real if the database refuses the thing the tier does not
//     include. This drives each metered table up to its free-plan limit as the
//     agent, asserts the next write is refused with the plan_limit DETAIL the
//     app recognises, and that paying (and a lapsed payment) moves the line.
// ---------------------------------------------------------------------------
check('plan limits are enforced for every metered table', () => {
  const out = [];
  const uid = '00000000-dead-beef-0000-00000000f1a7';
  const asAgent = (sql) =>
    q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${uid}'; ${sql}`);
  /** Runs sql as the agent and reports what happened: 'ok' or the plan_limit key. */
  const attempt = (sql) => {
    try {
      asAgent(sql);
      return 'ok';
    } catch (e) {
      const text = String(e.stderr || e.message);
      const key = /plan_limit:(\w+)/.exec(text);
      return key ? `blocked:${key[1]}` : `error:${text.split('\n').find((l) => l.includes('ERROR'))}`;
    }
  };
  const listing = (n, status = 'active') =>
    `INSERT INTO public.listings (id, user_id, address, city, price, status)
       VALUES ('00000000-dead-beef-0000-0000000f1${String(n).padStart(3, '0')}', '${uid}',
               '${n} Limit St', 'Testville', '1', '${status}');`;
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${uid}', 'limits@example.test') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username, full_name, is_published)
        VALUES ('${uid}', 'verifylimits', 'Verify Limits', true) ON CONFLICT (id) DO NOTHING;
      DELETE FROM public.user_subscriptions WHERE user_id = '${uid}';
    `);

    // US-619: the CSV import saves many rows in one INSERT. The trigger counts
    // the rows before each one, so the statement is refused whole.
    const [allowed] = q(`SELECT public.plan_limit('${uid}', 'listings');`);
    const batch = attempt(
      `INSERT INTO public.listings (user_id, address, city, price, status)
         SELECT '${uid}', g || ' Batch St', 'Testville', '1', 'active' FROM generate_series(1, ${Number(allowed) + 2}) g;`
    );
    if (batch !== 'blocked:listings') out.push(`free plan: one INSERT of ${Number(allowed) + 2} active listings was "${batch}", not blocked`);
    const [kept] = q(`SELECT count(*) FROM public.listings WHERE user_id = '${uid}';`);
    if (kept !== '0') out.push(`free plan: a refused multi-row INSERT left ${kept} listings; expected none`);
    if (allowed !== '3') out.push(`free plan: plan_limit says ${allowed} active listings; the next checks expect 3`);

    // Free: 3 active listings.
    for (let n = 1; n <= 3; n++) {
      const r = attempt(listing(n));
      if (r !== 'ok') out.push(`free plan: active listing ${n} of 3 was refused (${r})`);
    }
    const fourth = attempt(listing(4));
    if (fourth !== 'blocked:listings') out.push(`free plan: a 4th active listing was "${fourth}", not blocked`);

    // Marking one sold moves it to the sold bucket, which frees an active slot.
    const sold = attempt(
      `UPDATE public.listings SET status = 'sold' WHERE id = '00000000-dead-beef-0000-0000000f1001';`
    );
    if (sold !== 'ok') out.push(`free plan: marking a listing sold was "${sold}"`);
    const refill = attempt(listing(5));
    if (refill !== 'ok') out.push(`free plan: after one sold, a new active listing was "${refill}"`);
    // Editing a listing that stays active costs nothing at the limit.
    const edit = attempt(
      `UPDATE public.listings SET status = 'pending' WHERE id = '00000000-dead-beef-0000-0000000f1002';`
    );
    if (edit !== 'ok') out.push(`free plan: moving active → pending at the limit was "${edit}"`);
    // Re-listing a sold home needs an active slot.
    const relist = attempt(
      `UPDATE public.listings SET status = 'active' WHERE id = '00000000-dead-beef-0000-0000000f1001';`
    );
    if (relist !== 'blocked:listings') out.push(`free plan: re-listing a sold home at the limit was "${relist}"`);

    // Free: 50 clients.
    q(`INSERT INTO public.contacts (user_id, first_name) SELECT '${uid}', 'C' || g FROM generate_series(1, 50) g;`);
    const client = attempt(`INSERT INTO public.contacts (user_id, first_name) VALUES ('${uid}', 'One too many');`);
    if (client !== 'blocked:contacts') out.push(`free plan: a 51st client was "${client}"`);

    // Free: one open house a month, counted by the month it happens in.
    const openHouse = (when) =>
      `INSERT INTO public.open_houses (user_id, listing_id, starts_at, ends_at)
         VALUES ('${uid}', '00000000-dead-beef-0000-0000000f1003', ${when}, ${when} + interval '2 hours');`;
    const freeMonth = `date_trunc('month', now()) + interval '1 month 3 days'`;
    const freeOh = attempt(openHouse(freeMonth));
    if (freeOh !== 'ok') out.push(`free plan: the one open house a month was "${freeOh}"`);
    const freeOh2 = attempt(openHouse(`${freeMonth} + interval '5 hours'`));
    if (freeOh2 !== 'blocked:open_houses_per_month') out.push(`free plan: a 2nd open house in a month was "${freeOh2}"`);

    // Free: no follow-up workflows switched on.
    const freeWorkflow = attempt(
      `INSERT INTO public.workflows (user_id, name, is_active) VALUES ('${uid}', 'Nurture', true);`
    );
    if (freeWorkflow !== 'blocked:workflows') out.push(`free plan: an active workflow was "${freeWorkflow}"`);

    // Free: a custom domain is not included.
    const freeDomain = attempt(
      `UPDATE public.profiles SET custom_domain = 'homes.example.test' WHERE id = '${uid}';`
    );
    if (!freeDomain.startsWith('error:') || !/custom domain/i.test(freeDomain)) {
      out.push(`free plan: setting a custom domain was "${freeDomain}"`);
    }

    // Free: 10 leads a month. All twelve are stored; the last two are locked.
    q(`INSERT INTO public.leads (user_id, lead_type, name, created_at)
         SELECT '${uid}', 'buyer', 'Lead ' || g, date_trunc('month', now()) + make_interval(mins => g)
           FROM generate_series(1, 12) g;`);
    const [lockedCount] = q(`
      SELECT count(*) FROM public.locked_lead_ids('${uid}',
        ARRAY(SELECT id FROM public.leads WHERE user_id = '${uid}'));`);
    if (lockedCount !== '2') out.push(`free plan: ${lockedCount} of 12 leads locked; expected the 2 past the allowance`);
    const [firstLocked] = q(`
      SELECT count(*) FROM public.locked_lead_ids('${uid}',
        ARRAY(SELECT id FROM public.leads WHERE user_id = '${uid}' AND name = 'Lead 1'));`);
    if (firstLocked !== '0') out.push('free plan: the first lead of the month is locked');

    // Starter: five open houses a month, counted by the month they happen in.
    q(`INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end)
         SELECT '${uid}', id, 'active', now() + interval '20 days'
           FROM public.subscription_plans WHERE name = 'starter';`);
    const [unlocked] = q(`
      SELECT count(*) FROM public.locked_lead_ids('${uid}',
        ARRAY(SELECT id FROM public.leads WHERE user_id = '${uid}'));`);
    if (unlocked !== '0') out.push(`starter: ${unlocked} leads still locked after upgrading`);

    const nextMonth = `date_trunc('month', now()) + interval '2 months 3 days'`;
    for (let n = 1; n <= 5; n++) {
      const r = attempt(openHouse(`${nextMonth} + interval '${n} hours'`));
      if (r !== 'ok') out.push(`starter: open house ${n} of 5 was refused (${r})`);
    }
    const sixth = attempt(openHouse(`${nextMonth} + interval '9 hours'`));
    if (sixth !== 'blocked:open_houses_per_month') out.push(`starter: a 6th open house in one month was "${sixth}"`);
    const otherMonth = attempt(openHouse(`${nextMonth} + interval '1 month'`));
    if (otherMonth !== 'ok') out.push(`starter: an open house the month after was "${otherMonth}"`);

    // Starter: three active workflows.
    for (let n = 1; n <= 3; n++) {
      const r = attempt(`INSERT INTO public.workflows (user_id, name, is_active) VALUES ('${uid}', 'W${n}', true);`);
      if (r !== 'ok') out.push(`starter: active workflow ${n} of 3 was refused (${r})`);
    }
    const fourthWorkflow = attempt(`INSERT INTO public.workflows (user_id, name, is_active) VALUES ('${uid}', 'W4', true);`);
    if (fourthWorkflow !== 'blocked:workflows') out.push(`starter: a 4th active workflow was "${fourthWorkflow}"`);
    const draftWorkflow = attempt(`INSERT INTO public.workflows (user_id, name, is_active) VALUES ('${uid}', 'Draft', false);`);
    if (draftWorkflow !== 'ok') out.push(`starter: saving an inactive workflow at the limit was "${draftWorkflow}"`);

    // Starter: ten AI descriptions a month, charged at the moment of use.
    const [tenth] = q(`SELECT public.consume_plan_quota('${uid}', 'ai_listing_descriptions_per_month', 10) ->> 'allowed';`);
    if (tenth !== 'true') out.push('starter: the 10 included AI descriptions were refused');
    const [eleventh] = q(`SELECT public.consume_plan_quota('${uid}', 'ai_listing_descriptions_per_month') ->> 'allowed';`);
    if (eleventh !== 'false') out.push('starter: an 11th AI description was allowed');
    q(`SELECT public.consume_plan_quota('${uid}', 'ai_listing_descriptions_per_month', -1);`);
    const [refunded] = q(`SELECT public.consume_plan_quota('${uid}', 'ai_listing_descriptions_per_month') ->> 'allowed';`);
    if (refunded !== 'true') out.push('starter: a refunded AI description was not available again');
    try {
      asAgent(`SELECT public.consume_plan_quota('${uid}', 'ai_listing_descriptions_per_month', -100);`);
      out.push('consume_plan_quota is callable by agents; they could refund their own usage');
    } catch {
      /* expected: service role only */
    }

    const starterListing = attempt(listing(6));
    if (starterListing !== 'ok') out.push(`starter: a 4th active listing was "${starterListing}"`);

    // The meter reads the same numbers the trigger does.
    const [meter] = asAgent(
      `SELECT (public.get_plan_usage() -> 'usage' ->> 'listings') || '/' || (public.get_plan_usage() -> 'limits' ->> 'listings');`
    );
    if (meter !== '4/10') out.push(`get_plan_usage reports listings ${meter}; expected 4/10`);

    // A cancelled plan that has run out is the free plan again, limits and all.
    q(`UPDATE public.user_subscriptions SET status = 'canceled', current_period_end = now() - interval '1 day'
         WHERE user_id = '${uid}';`);
    const lapsed = attempt(listing(7));
    if (lapsed !== 'blocked:listings') out.push(`a lapsed starter plan still allowed a 5th active listing ("${lapsed}")`);

    // Analytics history follows the plan: free reads back 30 days.
    q(`INSERT INTO public.analytics_views (user_id, viewed_at) VALUES
         ('${uid}', now() - interval '5 days'), ('${uid}', now() - interval '60 days');`);
    const [visible] = asAgent(`SELECT count(*) FROM public.analytics_views WHERE user_id = '${uid}';`);
    if (visible !== '1') out.push(`free plan reads ${visible} analytics rows; only the one inside 30 days should show`);

    // Branding shows on free, and the internal helpers are not callable directly.
    const [branding] = q(`SET ROLE anon; SELECT public.profile_shows_branding('${uid}')::text;`);
    if (branding !== 'true') out.push('a free profile does not show AgentBio branding');
    try {
      asAgent(`SELECT public.plan_limit('${uid}', 'listings');`);
      out.push('plan_limit is callable by authenticated users; it should be internal');
    } catch {
      /* expected: EXECUTE revoked */
    }

    // Visitors are never metered: a review lands even when the agent is at the limit.
    q(`INSERT INTO public.testimonials (user_id, client_name, review, rating, is_published)
         SELECT '${uid}', 'T' || g, 'Great', 5, true FROM generate_series(1, 3) g;`);
    const own = attempt(
      `INSERT INTO public.testimonials (user_id, client_name, review, rating) VALUES ('${uid}', 'Fourth', 'Great', 5);`
    );
    if (own !== 'blocked:testimonials') out.push(`free plan: the agent's own 4th testimonial was "${own}"`);
    // A visitor's review arrives through submit-review, as the service role
    // (US-236 dropped the anon INSERT policy that used to carry it).
    try {
      q(`SET ROLE service_role;
         INSERT INTO public.testimonials (user_id, client_name, review, rating, is_published)
           VALUES ('${uid}', 'A visitor', 'Lovely to work with', 5, false);`);
    } catch (e) {
      out.push(`a visitor's review was refused because the agent is at their limit: ${String(e.stderr || e.message).split('\n')[0]}`);
    }
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'plan limit check raised an error');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.open_houses WHERE user_id = '${uid}';
         DELETE FROM public.workflows WHERE user_id = '${uid}';
         DELETE FROM public.feature_usage WHERE user_id = '${uid}';
         DELETE FROM public.leads WHERE user_id = '${uid}';
         DELETE FROM public.contacts WHERE user_id = '${uid}';
         DELETE FROM public.testimonials WHERE user_id = '${uid}';
         DELETE FROM public.analytics_views WHERE user_id = '${uid}';
         DELETE FROM public.listings WHERE user_id = '${uid}';
         DELETE FROM public.user_subscriptions WHERE user_id = '${uid}';
         DELETE FROM public.profiles WHERE id = '${uid}';
         DELETE FROM auth.users WHERE id = '${uid}';`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 8. Every SECURITY DEFINER function must pin search_path. Such a function runs
//    with its owner's privileges, so if the caller controls how unqualified
//    names inside it resolve, the caller controls what it operates on. Postgres
//    searches the temporary schema first for relation names unless pg_temp is
//    named explicitly, and any role may create temp tables -- so without a pin,
//    `CREATE TEMP TABLE audit_logs (...)` diverts an unqualified
//    `INSERT INTO audit_logs` inside the function into the attacker's table.
//    Demonstrated both ways in the US-062 write-up.
//
//    Was a note rather than a check while a backlog of 50 existed; the backlog
//    is cleared (20260806000003), so this is blocking now.
// ---------------------------------------------------------------------------
check('SECURITY DEFINER functions pin search_path', () =>
  q(`
    SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
             || ' is SECURITY DEFINER without a pinned search_path'
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
      AND NOT EXISTS (
        SELECT 1 FROM unnest(COALESCE(p.proconfig, '{}')) cfg WHERE cfg LIKE 'search\\_path=%'
      )
    ORDER BY 1;
  `)
);

// ---------------------------------------------------------------------------
// 8b. SECURITY DEFINER functions are not callable by the browser roles unless
//     listed here. Such a function bypasses RLS, and Supabase's default
//     privileges grant EXECUTE on every new public function to anon and
//     authenticated — so until US-213 every one of them was an anonymous RPC.
//     request_account_deletion(<any id>, …, -1) followed by
//     process_scheduled_account_deletions() deleted any account with the anon
//     key alone. Adding a SECURITY DEFINER function now means either revoking
//     EXECUTE in its migration or adding it here with the reason it is safe.
// ---------------------------------------------------------------------------
const DEFINER_CALLABLE = new Map([
  // Not applied yet (supabase/migrations/pending); here for the day it is.
  ['mfa_satisfied', { why: 'RLS policies; answers for auth.uid() only (US-085)' }],
  ['set_setup_tips', { why: 'writes the caller\'s own row, from auth.uid() (US-745)' }],
  // anon + authenticated: public by design, or used by RLS policies that are
  // evaluated for visitors.
  ['has_role', { anon: true, why: 'RLS policies' }],
  ['is_team_admin', { anon: true, why: 'RLS policies' }],
  ['is_team_member', { anon: true, why: 'RLS policies' }],
  ['check_username_available', { anon: true, why: 'signup form; returns a boolean' }],
  ['list_public_open_houses', { anon: true, why: 'public profile; omits private_notes' }],
  ['get_public_open_house', { anon: true, why: 'open house kiosk; omits private_notes' }],
  ['open_house_sign_in_ended', { anon: true, why: 'open house kiosk; returns a boolean, published-or-owner (US-661)' }],
  ['increment_link_clicks', { anon: true, why: 'the only writer of links.click_count; throttled' }],
  ['increment_article_view', { anon: true, why: 'blog view counter; published rows only, throttled (US-262)' }],
  ['profile_shows_branding',{ anon: true, why: 'public profile; returns a boolean' }],
  ['public_profile_custom_css', { anon: true, why: 'public profile; published-or-owner and customThemes plans only (US-514)' }],
  ['public_agent_response_hours', { anon: true, why: 'public profile; aggregate only' }],
  // authenticated only: each checks auth.uid() or admin itself.
  ['get_plan_usage', { why: 'reads auth.uid() only' }],
  ['analytics_visible_since', { why: 'reads auth.uid() only' }],
  ['get_user_plan', { why: "assert_caller_is unless admin (US-235); nested SQL calls resolve_user_plan" }],
  ['get_own_profile', { why: 'returns the row WHERE id = auth.uid() only (US-235)' }],
  ['get_user_sessions', { why: 'assert_caller_is' }],
  ['get_connected_search_platforms', { why: 'assert_caller_is' }],
  ['log_lead_activity', { why: 'checks the caller owns or is assigned the lead (auth.uid())' }],
  ['log_lead_call', { why: 'checks the caller owns or is assigned the lead (auth.uid())' }],
  ['log_lead_email', { why: 'checks the caller owns or is assigned the lead (auth.uid())' }],
  ['log_lead_meeting', { why: 'checks the caller owns or is assigned the lead (auth.uid())' }],
  ['stop_workflow_run', { why: 'only a run WHERE user_id = auth.uid() (US-705)' }],
  ['get_user_statistics', { why: 'assert_caller_is_admin' }],
  ['log_admin_action', { why: 'assert_caller_is_admin + assert_caller_is' }],
  ['top_slow_queries', { why: 'assert_caller_is_admin' }],
  ['get_system_health_summary', { why: 'assert_caller_is_admin' }],
  ['activation_funnel', { why: 'assert_caller_is_admin; counts only (US-701)' }],
  ['add_deal_review_task', { why: 'own won deal only (auth.uid()); one task per deal, all values from the deal (US-707)' }],
  ['carry_client_email_records', { why: 'both contacts must be the caller\'s (auth.uid()); moves their email records and can only add an opt-out (US-681)' }],
  ['add_deal_task', { why: 'own deal only (auth.uid()); adds one task to it (US-718)' }],
  ['has_copied_link', { why: 'takes no argument; answers for auth.uid() only (US-723)' }],
  ['set_listing_price_private', { why: 'own listing only (auth.uid()); hides or shows its sale price (US-747)' }],
  ['complete_deal_task', { why: 'own deal task only (auth.uid()); sets the completion time (US-707)' }],
  ['record_first_link_copied', { why: 'no argument; one fixed step for auth.uid() (US-701)' }],
]);

check('SECURITY DEFINER functions are not callable by anon/authenticated unless allowed', () => {
  const out = [];
  for (const row of q(`
    SELECT p.proname || '|' || pg_get_function_identity_arguments(p.oid)
             || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')
             || '|' || has_function_privilege('authenticated', p.oid, 'EXECUTE')
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
    ORDER BY 1;
  `)) {
    const [name, args, anon, authed] = row.split('|');
    const allowed = DEFINER_CALLABLE.get(name);
    if (anon === 'true' && !allowed?.anon) out.push(`${name}(${args}) is executable by anon`);
    else if (authed === 'true' && !allowed) out.push(`${name}(${args}) is executable by authenticated`);
  }
  return out;
});

check('every rpc() the browser calls is executable by authenticated', () => {
  const out = [];
  for (const file of sourceFiles(['src'])) {
    if (/\.test\.tsx?$/.test(file)) continue;
    const text = stripComments(readFileSync(file, 'utf8'));
    for (const m of text.matchAll(/\.rpc\(\s*['"]([a-z0-9_]+)['"]/g)) {
      const [ok] = q(`
        SELECT bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE'))::text
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = '${m[1]}';
      `);
      if (ok !== 'true') out.push(`${m[1]} <- ${file.replace(ROOT + '/', '')}`);
    }
  }
  return [...new Set(out)].sort();
});

check('account deletion and session reads are refused for another user', () => {
  const out = [];
  const victim = '00000000-dead-beef-0000-0000000de1e7';
  const other = '00000000-dead-beef-0000-0000000de1e8';
  const as = (role, sub, sql) =>
    q(`SET ROLE ${role}; ${sub ? `SET request.jwt.claim.sub = '${sub}';` : ''} ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES
        ('${victim}', 'victim@example.test'), ('${other}', 'other@example.test')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username) VALUES
        ('${victim}', 'verifyvictim'), ('${other}', 'verifyother') ON CONFLICT (id) DO NOTHING;
    `);

    // The exploit, as a visitor and as another signed-in user.
    for (const [role, sub] of [['anon', null], ['authenticated', other]]) {
      if (!refused(() => as(role, sub, `SELECT public.request_account_deletion('${victim}', 'x', NULL, NULL, -1);`)))
        out.push(`${role} could schedule another user's account deletion`);
      if (!refused(() => as(role, sub, `SELECT public.process_scheduled_account_deletions();`)))
        out.push(`${role} could run process_scheduled_account_deletions`);
      if (!refused(() => as(role, sub, `SELECT public.cancel_account_deletion('${victim}', 'x');`)))
        out.push(`${role} could cancel another user's account deletion`);
      if (!refused(() => as(role, sub, `SELECT * FROM public.get_user_sessions('${victim}');`)))
        out.push(`${role} could read another user's sessions`);
      if (!refused(() => as(role, sub, `SELECT public.log_admin_action('${victim}', 'forged');`)))
        out.push(`${role} could write the admin audit log`);
    }
    const [present] = q(`SELECT count(*) FROM auth.users WHERE id = '${victim}';`);
    if (present !== '1') out.push('the victim account was deleted');

    // The owner still reads their own sessions.
    if (refused(() => as('authenticated', victim, `SELECT * FROM public.get_user_sessions('${victim}');`)))
      out.push("a user was refused their own sessions");

    // The service role (gdpr-deletion) can still schedule one, but never sooner than 30 days.
    q(`SET request.jwt.claim.role = 'service_role';
       SELECT public.request_account_deletion('${victim}', 'x', NULL, NULL, -1);`);
    const [days] = q(`SELECT floor(extract(epoch FROM scheduled_for - now()) / 86400)::int
                        FROM public.account_deletion_scheduled WHERE user_id = '${victim}';`);
    if (!(Number(days) >= 29)) out.push(`a grace period of -1 scheduled the deletion ${days} days out`);
    q(`SELECT public.process_scheduled_account_deletions();`);
    const [still] = q(`SELECT count(*) FROM auth.users WHERE id = '${victim}';`);
    if (still !== '1') out.push('a freshly scheduled deletion was executed immediately');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.account_deletion_scheduled WHERE user_id IN ('${victim}', '${other}');
         DELETE FROM public.gdpr_data_requests WHERE user_id IN ('${victim}', '${other}');
         DELETE FROM public.profiles WHERE id IN ('${victim}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${victim}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('an account with a live Stripe subscription is not erased until it is cancelled', () => {
  // US-250: erasing auth.users cascaded away user_subscriptions — the only
  // record of the Stripe subscription — while the subscription kept charging.
  const out = [];
  const user = '00000000-dead-beef-0000-0000000de250';
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${user}', 'billed@example.test') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username) VALUES ('${user}', 'verifybilled') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.user_subscriptions (user_id, stripe_subscription_id, status)
        VALUES ('${user}', 'sub_verify_250', 'active');
      INSERT INTO public.account_deletion_scheduled (user_id, scheduled_for)
        VALUES ('${user}', now() - interval '1 day');
    `);
    q(`SELECT public.process_scheduled_account_deletions();`);
    const [kept] = q(`SELECT count(*) FROM auth.users WHERE id = '${user}';`);
    if (kept !== '1') out.push('an account with a live subscription was erased');
    const [logged] = q(`SELECT count(*) FROM public.account_deletion_log
                         WHERE user_id = '${user}' AND status = 'failed' AND error_detail LIKE '%sub_verify_250%';`);
    if (logged !== '1') out.push(`the held erasure was not logged (${logged} rows)`);

    q(`UPDATE public.user_subscriptions SET status = 'canceled' WHERE user_id = '${user}';`);
    const [erased] = q(`SELECT public.process_scheduled_account_deletions();`);
    const [gone] = q(`SELECT count(*) FROM auth.users WHERE id = '${user}';`);
    if (gone !== '0' || erased !== '1') {
      const [why] = q(`SELECT coalesce(max(error_detail), '') FROM public.account_deletion_log
                        WHERE user_id = '${user}' AND status = 'failed' AND error_detail NOT LIKE '%sub_verify_250%';`);
      out.push(`the account was not erased once its subscription was cancelled ${why}`.trim());
    }
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.account_deletion_scheduled WHERE user_id = '${user}';
         DELETE FROM public.user_subscriptions WHERE user_id = '${user}';
         DELETE FROM public.account_deletion_log WHERE user_id = '${user}';
         DELETE FROM public.profiles WHERE id = '${user}';
         DELETE FROM auth.users WHERE id = '${user}';`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('an erased account stays listed until its files are gone, and no browser can read that (US-732)', () => {
  const out = [];
  const user = '00000000-dead-beef-0000-0000000de732';
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${user}', 'files@example.test') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.account_deletion_scheduled (user_id, scheduled_for)
        VALUES ('${user}', now() - interval '1 day');
    `);
    q(`SELECT public.process_scheduled_account_deletions();`);
    const [open] = q(`SELECT count(*) FROM public.account_deletion_log
                       WHERE user_id = '${user}' AND status = 'completed' AND files_removed_at IS NULL;`);
    if (open !== '1') out.push(`the erasure left ${open} rows for the file removal to find, expected 1`);
    for (const role of ['anon', 'authenticated']) {
      let seen = '0';
      try {
        [seen] = q(`SET ROLE ${role}; SELECT count(*) FROM public.account_deletion_log;`);
      } catch {
        /* refused outright is fine */
      }
      if (seen !== '0') out.push(`${role} can read account_deletion_log`);
    }
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.account_deletion_log WHERE user_id = '${user}';
         DELETE FROM auth.users WHERE id = '${user}';`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('is_sample cannot be written by an agent, and samples are never public', () => {
  const out = [];
  const uid = '00000000-dead-beef-0000-0000005a3b1e';
  const admin = '00000000-dead-beef-0000-0000005a3b1f';
  const as = (sub, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${sub}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES ('${uid}', 'sample@example.test'), ('${admin}', 'admin@example.test')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.profiles (id, username) VALUES ('${uid}', 'verifysample'), ('${admin}', 'verifyadmin')
        ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.user_roles (user_id, role) VALUES ('${admin}', 'admin') ON CONFLICT DO NOTHING;
    `);

    // 1. Insert as a sample to dodge the limit.
    if (!refused(() => as(uid, `INSERT INTO public.links (user_id, title, url, position, is_sample)
                                VALUES ('${uid}', 'x', 'https://example.test', 1, true);`)))
      out.push('an agent inserted a link with is_sample = true');
    if (!refused(() => as(uid, `INSERT INTO public.listings (user_id, address, city, price, status, is_sample)
                                VALUES ('${uid}', '1 Sample St', 'Testville', '1', 'active', true);`)))
      out.push('an agent inserted a listing with is_sample = true');

    // 2. Flip a real row to a sample (this is how locked leads were unlocked).
    q(`INSERT INTO public.leads (id, user_id, lead_type, name, encrypted_email)
         VALUES ('00000000-dead-beef-0000-0000005a3b20', '${uid}', 'buyer', 'L', 'enc:v1:x');`);
    if (!refused(() => as(uid, `UPDATE public.leads SET is_sample = true WHERE user_id = '${uid}';`)))
      out.push('an agent flipped their own lead to is_sample = true');

    // An agent's ordinary edits still work.
    if (refused(() => as(uid, `UPDATE public.leads SET timeline = 'asap' WHERE user_id = '${uid}';`)))
      out.push("an agent could not edit their own lead's timeline");

    // The admin tool still seeds samples, and visitors never see them.
    if (refused(() => as(admin, `INSERT INTO public.listings (user_id, address, city, price, status, is_sample)
                                 VALUES ('${admin}', '2 Sample St', 'Testville', '1', 'active', true);`)))
      out.push('an admin could not seed a sample listing');
    q(`INSERT INTO public.links (user_id, title, url, position, is_active, is_sample)
         VALUES ('${admin}', 'demo', 'https://example.test', 1, true, true);`);
    const [pub] = q(`SET ROLE anon;
      SELECT (SELECT count(*) FROM public.listings WHERE user_id = '${admin}')
           + (SELECT count(*) FROM public.links WHERE user_id = '${admin}');`);
    if (pub !== '0') out.push(`visitors can see ${pub} sample rows`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.leads WHERE user_id IN ('${uid}', '${admin}');
         DELETE FROM public.links WHERE user_id IN ('${uid}', '${admin}');
         DELETE FROM public.listings WHERE user_id IN ('${uid}', '${admin}');
         DELETE FROM public.user_roles WHERE user_id = '${admin}';
         DELETE FROM public.profiles WHERE id IN ('${uid}', '${admin}');
         DELETE FROM auth.users WHERE id IN ('${uid}', '${admin}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('lead_stats counts every lead the caller owns, and only those', () => {
  const out = [];
  const me = '00000000-dead-beef-0000-0000001ead51';
  const other = '00000000-dead-beef-0000-0000001ead52';
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${me}', 'stats1@example.test'), ('${other}', 'stats2@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.leads (user_id, lead_type, name, encrypted_email, status)
         SELECT '${me}', 'buyer', 'L' || g, 'enc', (ARRAY['new', 'contacted', 'converted'])[1 + g % 3]
           FROM generate_series(1, 120) g;
       INSERT INTO public.leads (user_id, lead_type, name, encrypted_email, status)
         SELECT '${other}', 'buyer', 'O' || g, 'enc', 'new' FROM generate_series(1, 7) g;`);
    const [raw] = q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${me}'; SELECT public.lead_stats()::text;`);
    const stats = JSON.parse(raw);
    if (stats.total !== 120) out.push(`total is ${stats.total}, expected 120 (more than one page of 50)`);
    for (const s of ['new', 'contacted', 'converted']) {
      if (stats.by_status?.[s] !== 40) out.push(`by_status.${s} is ${stats.by_status?.[s]}, expected 40`);
    }
    // US-534: the assignee filter narrows the counts the way the list does.
    // Hand 10 of my leads to `other`, then ask for theirs, mine unassigned,
    // and (as `other`) the leads assigned to them.
    q(`UPDATE public.leads SET assigned_to = '${other}'
         WHERE id IN (SELECT id FROM public.leads WHERE user_id = '${me}' ORDER BY name LIMIT 10);`);
    const asMe = (args) =>
      JSON.parse(q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${me}'; SELECT public.lead_stats(${args})::text;`)[0]);
    const held = asMe(`p_assignee => '${other}'`);
    if (held.total !== 10) out.push(`p_assignee => other counted ${held.total}, expected 10`);
    const unassigned = asMe(`p_assignee => 'unassigned'`);
    if (unassigned.total !== 110) out.push(`p_assignee => 'unassigned' counted ${unassigned.total}, expected 110`);
    const junk = asMe(`p_assignee => 'not-a-uuid'`);
    if (junk.total !== 0) out.push(`a malformed p_assignee counted ${junk.total}, expected 0`);
    if (asMe('').total !== 120) out.push('p_assignee left out no longer counts every owned lead');
    const [assignedRaw] = q(
      `SET ROLE authenticated; SET request.jwt.claim.sub = '${other}'; SELECT public.lead_stats(p_assignee => '${other}')::text;`
    );
    const assigned = JSON.parse(assignedRaw);
    if (assigned.total !== 10) out.push(`an assignee's "assigned to me" counted ${assigned.total}, expected 10`);
    // US-546: unfiltered, a teammate's list is their 7 plus the 10 they hold,
    // but only when asked: Analytics counts their own.
    const asOther = (args) =>
      JSON.parse(q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${other}'; SELECT public.lead_stats(${args})::text;`)[0]);
    if (asOther('').total !== 7) out.push(`a teammate's own count is ${asOther('').total}, expected 7`);
    const listed = asOther('p_include_assigned => true');
    if (listed.total !== 17) out.push(`p_include_assigned counted ${listed.total}, expected 17`);
    if (asMe('p_include_assigned => true').total !== 120) out.push('p_include_assigned changed the owner\'s own count');
    // US-557: the type filter and the name search narrow the counts too.
    // Names run L1..L120, so 'l11' (case-insensitive) matches L11 and L110-L119.
    q(`UPDATE public.leads SET lead_type = 'seller'
         WHERE id IN (SELECT id FROM public.leads WHERE user_id = '${me}' ORDER BY name DESC LIMIT 5);`);
    const sellers = asMe(`p_lead_type => 'seller'`);
    if (sellers.total !== 5) out.push(`p_lead_type => 'seller' counted ${sellers.total}, expected 5`);
    const named = asMe(`p_search => 'l11'`);
    if (named.total !== 11) out.push(`p_search => 'l11' counted ${named.total}, expected 11`);
    const blank = asMe(`p_search => '   '`);
    if (blank.total !== 120) out.push(`a blank p_search counted ${blank.total}, expected 120`);
    const both = asMe(`p_lead_type => 'buyer', p_search => 'l11'`);
    if (both.total !== 11) out.push(`p_lead_type => 'buyer' with p_search => 'l11' counted ${both.total}, expected 11`);
    try {
      q(`SET ROLE anon; SELECT public.lead_stats();`);
      out.push('anon can call lead_stats');
    } catch {
      /* expected */
    }
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.leads WHERE user_id IN ('${me}', '${other}');
         DELETE FROM public.profiles WHERE id IN ('${me}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${me}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('lead_listing_view_counts counts what the lead opened before asking (US-541)', () => {
  const out = [];
  const me = '00000000-dead-beef-0000-000000541001';
  const other = '00000000-dead-beef-0000-000000541002';
  const visitor = '00000000-dead-beef-0000-000000541003';
  const lead = '00000000-dead-beef-0000-000000541004';
  const noVisitor = '00000000-dead-beef-0000-000000541005';
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${me}', 'views1@example.test'), ('${other}', 'views2@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.leads (id, user_id, lead_type, name, encrypted_email, visitor_id, created_at) VALUES
         ('${lead}', '${me}', 'buyer', 'Looked', 'enc', '${visitor}', now() - interval '1 hour'),
         ('${noVisitor}', '${me}', 'buyer', 'Unknown', 'enc', NULL, now());
       INSERT INTO public.analytics_events (user_id, visitor_id, event_type, target_id, occurred_at) VALUES
         ('${me}', '${visitor}', 'listing_view', '00000000-dead-beef-0000-000000541101', now() - interval '3 hours'),
         ('${me}', '${visitor}', 'listing_view', '00000000-dead-beef-0000-000000541101', now() - interval '2 hours'),
         ('${me}', '${visitor}', 'listing_view', '00000000-dead-beef-0000-000000541102', now() - interval '2 hours'),
         ('${me}', '${visitor}', 'listing_view', '00000000-dead-beef-0000-000000541103', now()),
         ('${other}', '${visitor}', 'listing_view', '00000000-dead-beef-0000-000000541104', now() - interval '2 hours');`);
    const ask = (who) =>
      q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${who}';
         SELECT lead_id || '=' || listing_views FROM public.lead_listing_view_counts(ARRAY['${lead}', '${noVisitor}']::uuid[]);`);
    const mine = ask(me).join(',');
    if (mine !== `${lead}=2`) out.push(`the owner got '${mine}', expected one row of 2`);
    if (ask(other).length > 0) out.push('another agent can count this lead\'s views');
    try {
      q(`SET ROLE anon; SELECT * FROM public.lead_listing_view_counts(ARRAY['${lead}']::uuid[]);`);
      out.push('anon can call lead_listing_view_counts');
    } catch {
      /* expected */
    }
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.analytics_events WHERE user_id IN ('${me}', '${other}');
         DELETE FROM public.leads WHERE user_id IN ('${me}', '${other}');
         DELETE FROM public.profiles WHERE id IN ('${me}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${me}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('leads.status holds only the one vocabulary (US-428)', () => {
  const out = [];
  const me = '00000000-dead-beef-0000-000000428001';
  const refused = (sql) => {
    try {
      q(sql);
      return false;
    } catch {
      return true;
    }
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${me}', 'status428@example.test') ON CONFLICT (id) DO NOTHING;`);
    for (const s of ['new', 'contacted', 'qualified', 'nurturing', 'converted', 'closed', 'lost']) {
      if (refused(`INSERT INTO public.leads (user_id, lead_type, name, encrypted_email, status)
                     VALUES ('${me}', 'buyer', 'S', 'enc', '${s}');`)) {
        out.push(`status '${s}' is refused`);
      }
    }
    const [dflt] = q(`INSERT INTO public.leads (user_id, lead_type, name, encrypted_email)
                        VALUES ('${me}', 'buyer', 'D', 'enc') RETURNING status;`);
    if (dflt !== 'new') out.push(`an insert without a status stored '${dflt}', expected 'new'`);
    for (const [label, value] of [['spam', `'spam'`], ['Contacted', `'Contacted'`], ['NULL', 'NULL']]) {
      if (!refused(`INSERT INTO public.leads (user_id, lead_type, name, encrypted_email, status)
                      VALUES ('${me}', 'buyer', 'X', 'enc', ${value});`)) {
        out.push(`status ${label} is accepted`);
      }
    }
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.leads WHERE user_id = '${me}';
         DELETE FROM public.profiles WHERE id = '${me}';
         DELETE FROM auth.users WHERE id = '${me}';`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// US-420: an agent is on one team. An owner is on the team they own, a pending
// invitation is nothing, and whoever was on two before keeps both.
check('US-420: an agent joins one team, whichever way they try', () => {
  const out = [];
  const id = (n) => `00000000-dead-beef-0000-00000420a00${n}`;
  const [ann, bob, cat, dan] = [1, 2, 3, 4].map(id);
  const [annTeam, bobTeam] = [6, 7].map(id);
  const refused = (what, sql) => {
    try {
      q(sql);
      out.push(`${what} was allowed`);
    } catch (e) {
      if (!String(e.stderr || e.message).includes('already_on_a_team')) {
        out.push(`${what} failed for another reason: ${String(e.stderr || e.message).split('\n')[0]}`);
      }
    }
  };
  const allowed = (what, sql) => {
    try {
      q(sql);
    } catch (e) {
      out.push(`${what} was refused: ${String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR'))}`);
    }
  };
  const row = (team, user, accepted = 'now()') =>
    `INSERT INTO public.team_members (team_id, user_id, email, role, accepted_at)
       VALUES ('${team}', ${user ? `'${user}'` : 'NULL'}, 'x@example.test', 'member', ${accepted});`;
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ${[ann, bob, cat, dan]
      .map((u) => `('${u}', '${u.slice(-3)}@example.test')`)
      .join(', ')} ON CONFLICT (id) DO NOTHING;`);
    for (const [team, owner] of [[annTeam, ann], [bobTeam, bob]]) {
      allowed('creating a first team', `INSERT INTO public.teams (id, owner_id, name) VALUES ('${team}', '${owner}', 'T');`);
      allowed("the owner's own row", row(team, owner));
    }
    allowed('joining a first team', row(annTeam, cat));
    allowed('an invitation nobody has accepted', row(bobTeam, null, 'NULL'));
    refused('accepting a second invitation',
      `UPDATE public.team_members SET user_id = '${cat}', accepted_at = now() WHERE team_id = '${bobTeam}' AND user_id IS NULL;`);
    refused('an owner joining another team', row(bobTeam, ann));
    refused('a member creating a team', `INSERT INTO public.teams (owner_id, name) VALUES ('${cat}', 'T');`);
    refused('making a member of one team the owner of another',
      `UPDATE public.teams SET owner_id = '${cat}' WHERE id = '${bobTeam}';`);

    // On two since before the rule: both stay, and stay editable.
    q(`SET session_replication_role = replica;
       ${row(annTeam, dan)} ${row(bobTeam, dan)}
       SET session_replication_role = origin;`);
    allowed('changing the role of someone already on two teams',
      `UPDATE public.team_members SET role = 'admin', accepted_at = accepted_at WHERE user_id = '${dan}';`);
    allowed('leaving one of two', `DELETE FROM public.team_members WHERE user_id = '${dan}' AND team_id = '${bobTeam}';`);

    // Leaving makes room for the next.
    q(`DELETE FROM public.team_members WHERE user_id = '${cat}';`);
    allowed('joining after leaving',
      `UPDATE public.team_members SET user_id = '${cat}', accepted_at = now() WHERE team_id = '${bobTeam}' AND user_id IS NULL;`);
    const [locks] = q(`SELECT count(*)::text FROM pg_proc WHERE proname = 'assert_no_other_team'
      AND prosrc LIKE '%pg_advisory_xact_lock%';`);
    if (locks !== '1') out.push('two invitations accepted at the same moment are not serialised');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.team_members WHERE team_id IN ('${annTeam}', '${bobTeam}');
         DELETE FROM public.teams WHERE id IN ('${annTeam}', '${bobTeam}') OR owner_id = '${cat}';
         DELETE FROM public.profiles WHERE id IN ('${ann}', '${bob}', '${cat}', '${dan}');
         DELETE FROM auth.users WHERE id IN ('${ann}', '${bob}', '${cat}', '${dan}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('a routed lead reaches the accepted teammate, who can read it and is notified', () => {
  const out = [];
  const owner = '00000000-dead-beef-0000-00000007ea01';
  const mate = '00000000-dead-beef-0000-00000007ea02';
  const team = '00000000-dead-beef-0000-00000007ea03';
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${owner}', 'owner@example.test'), ('${mate}', 'mate@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.teams (id, name, owner_id) VALUES ('${team}', 'Verify Team', '${owner}');
       INSERT INTO public.team_members (team_id, user_id, email, role, accepted_at)
         VALUES ('${team}', '${mate}', 'mate@example.test', 'member', now());`);
    // The owner's own row is left out on purpose: round robin then has one member.
    q(`INSERT INTO public.leads (user_id, lead_type, name, encrypted_email)
         VALUES ('${owner}', 'buyer', 'Routed Lead', 'enc');`);
    const [assigned] = q(`SELECT assigned_to FROM public.leads WHERE user_id = '${owner}' AND name = 'Routed Lead';`);
    if (assigned !== mate) out.push(`the lead was assigned to "${assigned}", expected the accepted teammate`);
    const [visible] = q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${mate}';
      SELECT count(*) FROM public.leads WHERE user_id = '${owner}';`);
    if (visible !== '1') out.push(`the teammate can read ${visible} of the owner's leads, expected the 1 assigned`);
    const [notified] = q(`SELECT count(*) FROM public.notifications WHERE user_id = '${mate}' AND type = 'lead_assigned';`);
    if (notified !== '1') out.push(`the teammate has ${notified} lead_assigned notifications, expected 1`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.notifications WHERE user_id IN ('${owner}', '${mate}');
         DELETE FROM public.leads WHERE user_id = '${owner}';
         DELETE FROM public.team_round_robin WHERE team_id = '${team}';
         DELETE FROM public.team_members WHERE team_id = '${team}';
         DELETE FROM public.teams WHERE id = '${team}';
         DELETE FROM public.profiles WHERE id IN ('${owner}', '${mate}');
         DELETE FROM auth.users WHERE id IN ('${owner}', '${mate}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('funnel events are accepted from visitors and campaign_conversion reads them', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-0000000f0e11';
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'funnel@example.test') ON CONFLICT (id) DO NOTHING;
       UPDATE public.profiles SET is_published = true WHERE id = '${agent}';`);
    for (const type of ['form_open', 'form_submit', 'cta_click', 'social_click', 'listing_view']) {
      try {
        q(`SET ROLE anon; INSERT INTO public.analytics_events (user_id, visitor_id, event_type, utm_source)
             VALUES ('${agent}', 'v-${type}', '${type}', 'instagram');`);
      } catch (e) {
        out.push(`a visitor could not record ${type}: ${String(e.stderr || e.message).split('\n')[0]}`);
      }
    }
    q(`SET ROLE anon; INSERT INTO public.analytics_views (user_id, visitor_id, utm_source)
         VALUES ('${agent}', 'v1', 'instagram'), ('${agent}', 'v2', 'instagram'), ('${agent}', 'v3', NULL);`);
    q(`INSERT INTO public.leads (user_id, lead_type, name, encrypted_email, utm_source)
         VALUES ('${agent}', 'buyer', 'From IG', 'enc', 'instagram');`);
    const rows = q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${agent}';
      SELECT source || ':' || views || ':' || form_opens || ':' || leads FROM public.campaign_conversion() ORDER BY source;`);
    const expected = ['direct:1:0:0', 'instagram:2:1:1'];
    if (JSON.stringify(rows) !== JSON.stringify(expected)) {
      out.push(`campaign_conversion returned ${JSON.stringify(rows)}, expected ${JSON.stringify(expected)}`);
    }
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.analytics_events WHERE user_id = '${agent}';
         DELETE FROM public.analytics_views WHERE user_id = '${agent}';
         DELETE FROM public.leads WHERE user_id = '${agent}';
         DELETE FROM public.profiles WHERE id = '${agent}';
         DELETE FROM auth.users WHERE id = '${agent}';`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('a signup records who referred it, and the agent cannot rewrite it', () => {
  const out = [];
  const referrer = '00000000-dead-beef-0000-0000000ef001';
  const newbie = '00000000-dead-beef-0000-0000000ef002';
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${referrer}', 'referrer@example.test') ON CONFLICT (id) DO NOTHING;
       UPDATE public.profiles SET username = 'verifyreferrer' WHERE id = '${referrer}';
       INSERT INTO auth.users (id, email, raw_user_meta_data)
         VALUES ('${newbie}', 'newbie@example.test', '{"ref": "VerifyReferrer", "signup_source": "profile_badge"}');`);
    const [row] = q(`SELECT coalesce(referred_by, '-') || '|' || coalesce(signup_source, '-') FROM public.profiles WHERE id = '${newbie}';`);
    if (row !== 'verifyreferrer|profile_badge') out.push(`the new profile recorded "${row}", expected verifyreferrer|profile_badge`);
    q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${newbie}';
       UPDATE public.profiles SET referred_by = 'someoneelse' WHERE id = '${newbie}';`);
    const [after] = q(`SELECT referred_by FROM public.profiles WHERE id = '${newbie}';`);
    if (after !== 'verifyreferrer') out.push(`the agent rewrote their own referred_by to "${after}"`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.user_roles WHERE user_id IN ('${referrer}', '${newbie}');
         DELETE FROM public.profiles WHERE id IN ('${referrer}', '${newbie}');
         DELETE FROM auth.users WHERE id IN ('${referrer}', '${newbie}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// US-239: the Analytics totals were array lengths of pages capped at 1,000
// views and 500 leads. analytics_summary() counts in the database — past those
// caps — and must still stop at the plan's history window, and at the caller.
check('analytics_summary counts past the old row caps, inside the plan history window', () => {
  const out = [];
  const me = '00000000-dead-beef-0000-0000000a2391';
  const other = '00000000-dead-beef-0000-0000000a2392';
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${me}', 'sum1@example.test'), ('${other}', 'sum2@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.analytics_views (user_id, visitor_id, viewed_at)
         SELECT '${me}', 'v' || (g % 300), now() - make_interval(hours => g % 72)
           FROM generate_series(1, 1500) g;
       -- Older than the free plan's 30-day window: hidden, even when asked for.
       INSERT INTO public.analytics_views (user_id, visitor_id, viewed_at)
         SELECT '${me}', 'old', now() - interval '200 days' FROM generate_series(1, 10);
       INSERT INTO public.analytics_views (user_id, visitor_id, viewed_at)
         SELECT '${other}', 'x', now() FROM generate_series(1, 5);
       INSERT INTO public.leads (user_id, lead_type, name, encrypted_email, status)
         SELECT '${me}', (ARRAY['buyer', 'seller'])[1 + g % 2], 'S' || g, 'enc',
                CASE WHEN g % 10 = 0 THEN 'converted' ELSE 'new' END
           FROM generate_series(1, 600) g;
       -- One visitor each: throttle_analytics_events caps a single visitor's burst.
       INSERT INTO public.analytics_events (user_id, visitor_id, event_type, target_label)
         SELECT '${me}', 'e' || g, 'link_click', 'Zillow' FROM generate_series(1, 1200) g;`);
    const [raw] = q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${me}';
      SELECT public.analytics_summary(now() - interval '365 days', NULL, 'America/Chicago')::text;`);
    const s = JSON.parse(raw);
    if (s.views !== 1500) out.push(`views is ${s.views}, expected 1500 (past the old 1,000 cap, none older than the plan window)`);
    if (s.visitors !== 300) out.push(`visitors is ${s.visitors}, expected 300`);
    const dayTotal = (s.by_day ?? []).reduce((n, d) => n + d.views, 0);
    if (dayTotal !== 1500) out.push(`by_day sums to ${dayTotal}, expected 1500`);
    if (s.leads !== 600) out.push(`leads is ${s.leads}, expected 600 (past the old 500 cap)`);
    if (s.conversions !== 60) out.push(`conversions is ${s.conversions}, expected 60`);
    if (s.leads_by_type?.buyer !== 300) out.push(`leads_by_type.buyer is ${s.leads_by_type?.buyer}, expected 300`);
    const zillow = (s.events ?? []).find((e) => e.type === 'link_click' && e.label === 'Zillow');
    if (zillow?.count !== 1200) out.push(`Zillow link clicks are ${zillow?.count}, expected 1200`);
    const [prev] = q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${me}';
      SELECT public.analytics_summary(now() - interval '400 days', now() - interval '100 days')::text;`);
    const p = JSON.parse(prev);
    if (p.views !== 0) out.push(`a window behind the plan's history limit counted ${p.views} views, expected 0`);
    try {
      q(`SET ROLE anon; SELECT public.analytics_summary(now() - interval '1 day');`);
      out.push('anon can call analytics_summary');
    } catch {
      /* expected */
    }
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.analytics_events WHERE user_id IN ('${me}', '${other}');
         DELETE FROM public.analytics_views WHERE user_id IN ('${me}', '${other}');
         DELETE FROM public.leads WHERE user_id IN ('${me}', '${other}');
         DELETE FROM public.profiles WHERE id IN ('${me}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${me}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// US-263: listing_view events were recorded and never read back. The per-listing
// aggregate must count only the caller's own listings (a visitor can insert an
// event with any target_id), split 7 and 30 days, and refuse anon.
check('listing_view_stats counts views per own listing, and nothing else', () => {
  const out = [];
  const me = '00000000-dead-beef-0000-0000000a2631';
  const other = '00000000-dead-beef-0000-0000000a2632';
  const mine = '00000000-dead-beef-0000-00000a263a01';
  const quiet = '00000000-dead-beef-0000-00000a263a02';
  const theirs = '00000000-dead-beef-0000-00000a263a03';
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${me}', 'lvs1@example.test'), ('${other}', 'lvs2@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.listings (id, user_id, address, city, price, status) VALUES
         ('${mine}', '${me}', '1 Viewed St', 'Austin', '500000', 'active'),
         ('${quiet}', '${me}', '2 Quiet St', 'Austin', '400000', 'active'),
         ('${theirs}', '${other}', '3 Theirs St', 'Austin', '300000', 'active');
       -- One visitor per row: throttle_analytics_event caps a single visitor's burst.
       INSERT INTO public.analytics_events (user_id, visitor_id, event_type, target_id, occurred_at)
         SELECT '${me}', 'lv' || (g % 4), 'listing_view', '${mine}', now() - make_interval(hours => g)
           FROM generate_series(1, 3) g;
       INSERT INTO public.analytics_events (user_id, visitor_id, event_type, target_id, occurred_at)
         SELECT '${me}', 'lw' || g, 'listing_view', '${mine}', now() - interval '20 days'
           FROM generate_series(1, 2) g;
       -- Outside 30 days, another agent's listing filed under me, and a non-view event.
       INSERT INTO public.analytics_events (user_id, visitor_id, event_type, target_id, occurred_at) VALUES
         ('${me}', 'old', 'listing_view', '${mine}', now() - interval '45 days'),
         ('${me}', 'forged', 'listing_view', '${theirs}', now()),
         ('${other}', 'theirs', 'listing_view', '${theirs}', now()),
         ('${me}', 'click', 'link_click', '${mine}', now());`);
    const rows = q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${me}';
      SELECT listing_id || '|' || views_7d || '|' || views_30d || '|' || visitors_30d FROM public.listing_view_stats();`);
    if (rows.length !== 1) out.push(`returned ${rows.length} rows, expected 1 (only my viewed listing): ${rows.join(', ')}`);
    const [, v7, v30, vis] = (rows.find((r) => r.startsWith(mine)) ?? '').split('|');
    if (v7 !== '3') out.push(`views_7d is ${v7}, expected 3`);
    if (v30 !== '5') out.push(`views_30d is ${v30}, expected 5 (none older than 30 days, no link_click)`);
    if (vis !== '5') out.push(`visitors_30d is ${vis}, expected 5`);
    try {
      q(`SET ROLE anon; SELECT * FROM public.listing_view_stats();`);
      out.push('anon can call listing_view_stats');
    } catch {
      /* expected */
    }
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.analytics_events WHERE user_id IN ('${me}', '${other}');
         DELETE FROM public.listings WHERE user_id IN ('${me}', '${other}');
         DELETE FROM public.profiles WHERE id IN ('${me}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${me}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// US-325: top_listings ranks the caller's own listings by views since p_since.
// A 90-day request on the free plan's 30-day window must count 30 days only,
// a forged target_id and non-view events must not count, and anon is refused.
check('top_listings ranks own listings by range, inside the plan history window', () => {
  const out = [];
  const me = '00000000-dead-beef-0000-0000000a3251';
  const other = '00000000-dead-beef-0000-0000000a3252';
  const recent = '00000000-dead-beef-0000-00000a325a01';
  const steady = '00000000-dead-beef-0000-00000a325a02';
  const theirs = '00000000-dead-beef-0000-00000a325a03';
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${me}', 'top1@example.test'), ('${other}', 'top2@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.listings (id, user_id, address, city, price, status) VALUES
         ('${recent}', '${me}', '1 Recent St', 'Austin', '500000', 'active'),
         ('${steady}', '${me}', '2 Steady St', 'Austin', '400000', 'sold'),
         ('${theirs}', '${other}', '3 Theirs St', 'Austin', '300000', 'active');
       -- One visitor per row: throttle_analytics_event caps a single visitor's burst.
       -- recent: 3 views this week.  steady: 1 this week, 4 at 20 days.
       INSERT INTO public.analytics_events (user_id, visitor_id, event_type, target_id, occurred_at)
         SELECT '${me}', 'tr' || g, 'listing_view', '${recent}', now() - make_interval(days => g)
           FROM generate_series(1, 3) g;
       INSERT INTO public.analytics_events (user_id, visitor_id, event_type, target_id, occurred_at)
         VALUES ('${me}', 'ts0', 'listing_view', '${steady}', now() - interval '3 days');
       INSERT INTO public.analytics_events (user_id, visitor_id, event_type, target_id, occurred_at)
         SELECT '${me}', 'ts' || g, 'listing_view', '${steady}', now() - interval '20 days'
           FROM generate_series(1, 4) g;
       -- At 60 days (past the free plan's 30-day window, though inside a 90-day
       -- request), a forged id for another agent's listing, and a non-view event.
       INSERT INTO public.analytics_events (user_id, visitor_id, event_type, target_id, occurred_at)
         SELECT '${me}', 'told' || g, 'listing_view', '${recent}', now() - interval '60 days'
           FROM generate_series(1, 5) g;
       INSERT INTO public.analytics_events (user_id, visitor_id, event_type, target_id, occurred_at) VALUES
         ('${me}', 'tforged', 'listing_view', '${theirs}', now()),
         ('${other}', 'ttheirs', 'listing_view', '${theirs}', now()),
         ('${me}', 'tclick', 'link_click', '${recent}', now());`);
    const as = (sql) =>
      q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${me}'; ${sql}`);
    const week = as(`SELECT listing_id || '|' || views || '|' || visitors
      FROM public.top_listings(now() - interval '7 days');`);
    if (week.join(',') !== `${recent}|3|3,${steady}|1|1`) {
      out.push(`7 days returned [${week.join(', ')}]; expected recent 3 then steady 1`);
    }
    const quarter = as(`SELECT listing_id || '|' || views || '|' || status
      FROM public.top_listings(now() - interval '90 days', 5);`);
    if (quarter.join(',') !== `${steady}|5|sold,${recent}|3|active`) {
      out.push(
        `90 days on a 30-day plan returned [${quarter.join(', ')}]; expected steady 5 then recent 3 (the 60-day views hidden, no forged listing)`
      );
    }
    const one = as(`SELECT listing_id FROM public.top_listings(now() - interval '90 days', 1);`);
    if (one.length !== 1) out.push(`p_limit 1 returned ${one.length} rows`);
    const capped = as(`SELECT count(*) FROM public.top_listings(now() - interval '90 days', 100000);`);
    if (capped[0] !== '2') out.push(`a huge p_limit returned ${capped[0]} rows, expected 2`);
    try {
      q(`SET ROLE anon; SELECT * FROM public.top_listings(now() - interval '7 days');`);
      out.push('anon can call top_listings');
    } catch {
      /* expected */
    }
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.analytics_events WHERE user_id IN ('${me}', '${other}');
         DELETE FROM public.listings WHERE user_id IN ('${me}', '${other}');
         DELETE FROM public.profiles WHERE id IN ('${me}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${me}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-236: lead ownership and lead dates are not the agent's to rewrite.
//   * locked_lead_ids() ranks a month's leads by created_at, and plan_usage()
//     counts by it, so `UPDATE leads SET created_at = <last month>` moved a
//     locked lead into a month with room and unlocked it.
//   * "Users can update their own leads" let the assignee in (USING ... OR
//     auth.uid() = assigned_to) with no WITH CHECK, so an assignee could
//     `SET user_id = auth.uid()` and take the lead out of the owner's CRM.
//   * The US-074 anon INSERT policy on testimonials outlived the move to the
//     submit-review edge function (service role), and let anyone post a
//     pending review straight past its validation and notification.
// ---------------------------------------------------------------------------
check('a locked lead cannot be backdated, and lead/contact/open-house dates are frozen', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000236a01';
  const listing = '00000000-dead-beef-0000-000000236a02';
  const contact = '00000000-dead-beef-0000-000000236a03';
  const openHouse = '00000000-dead-beef-0000-000000236a04';
  const as = (sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${agent}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'backdate@example.test') ON CONFLICT (id) DO NOTHING;`);
    const [limit] = q(`SELECT public.plan_limit('${agent}', 'leads_per_month');`);
    if (Number(limit) < 0) {
      out.push(`the default plan has unlimited leads_per_month (${limit}); nothing to lock`);
      return out;
    }
    // One more lead this month than the plan allows; the last one is locked.
    q(`INSERT INTO public.leads (user_id, lead_type, name, encrypted_email, created_at)
         SELECT '${agent}', 'buyer', 'B' || g, 'enc', date_trunc('month', now()) + g * interval '1 second'
           FROM generate_series(1, ${Number(limit) + 1}) g;`);
    const [locked] = q(`SELECT id FROM public.leads WHERE user_id = '${agent}' ORDER BY created_at DESC LIMIT 1;`);
    const isLocked = () =>
      q(`SELECT count(*) FROM public.locked_lead_ids('${agent}', ARRAY['${locked}']::uuid[]);`)[0] === '1';
    if (!isLocked()) out.push('setup: the lead past the monthly allowance is not locked');

    // The exploit: move it into last month, where the allowance is untouched.
    if (!refused(() => as(`UPDATE public.leads SET created_at = now() - interval '45 days' WHERE id = '${locked}';`)))
      out.push("an agent changed a lead's created_at");
    if (!isLocked()) out.push('backdating created_at unlocked a locked lead');

    // The agent's ordinary edits still work, including on the locked lead.
    if (refused(() => as(`UPDATE public.leads SET status = 'contacted', timeline = 'asap' WHERE id = '${locked}';`)))
      out.push("an agent could not update their own lead's status and timeline");
    // Writing the unchanged value (a full-row PATCH) is not a change.
    if (refused(() => as(`UPDATE public.leads SET created_at = created_at, user_id = user_id WHERE id = '${locked}';`)))
      out.push('an agent was refused a write that left created_at and user_id unchanged');

    // contacts and open_houses carry created_at too; neither is the agent's to rewrite.
    q(`INSERT INTO public.listings (id, user_id, address, city, price, status)
         VALUES ('${listing}', '${agent}', '1 Frozen St', 'Testville', '1', 'active');
       INSERT INTO public.contacts (id, user_id, first_name, relationship)
         VALUES ('${contact}', '${agent}', 'C', 'past_client');
       INSERT INTO public.open_houses (id, user_id, listing_id, starts_at, ends_at)
         VALUES ('${openHouse}', '${agent}', '${listing}', now() + interval '1 day', now() + interval '1 day 2 hours');`);
    if (!refused(() => as(`UPDATE public.contacts SET created_at = now() - interval '1 year' WHERE id = '${contact}';`)))
      out.push("an agent changed a contact's created_at");
    if (!refused(() => as(`UPDATE public.open_houses SET created_at = now() - interval '1 year' WHERE id = '${openHouse}';`)))
      out.push("an agent changed an open house's created_at");
    if (refused(() => as(`UPDATE public.contacts SET notes = 'x' WHERE id = '${contact}';`)))
      out.push('an agent could not edit their own contact');
    if (refused(() => as(`UPDATE public.open_houses SET public_notes = 'x' WHERE id = '${openHouse}';`)))
      out.push('an agent could not edit their own open house');

    // The service role (backfills, admin repair) is not bound by it.
    if (refused(() => q(`SET ROLE service_role; UPDATE public.leads SET created_at = created_at - interval '1 second' WHERE id = '${locked}';`)))
      out.push("the service role could not correct a lead's created_at");
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.open_houses WHERE user_id = '${agent}';
         DELETE FROM public.contacts WHERE user_id = '${agent}';
         DELETE FROM public.listings WHERE user_id = '${agent}';
         DELETE FROM public.leads WHERE user_id = '${agent}';
         DELETE FROM public.profiles WHERE id = '${agent}';
         DELETE FROM auth.users WHERE id = '${agent}';`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-651: an open house cannot be scheduled in the past (20261108000651).
//   The scheduling form refused a start more than 30 minutes ago, but a direct
//   API call did not, and a past open house still used a slot of
//   open_houses_per_month and opened the kiosk. Editing one that already
//   happened, without moving its start, must keep working.
// ---------------------------------------------------------------------------
check('an open house cannot be scheduled in the past by a client role', () => {
  const out = [];
  const agent = '00000000-0651-4000-8000-0000000a6e01';
  const listing = '00000000-0651-4000-8000-0000000a6e02';
  const past = '00000000-0651-4000-8000-0000000a6e03';
  const as = (sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${agent}'; ${sql}`);
  /** 'ok', or the DETAIL / first ERROR line of the refusal. */
  const attempt = (fn) => {
    try {
      fn();
      return 'ok';
    } catch (e) {
      const text = String(e.stderr || e.message);
      const detail = /DETAIL:\s*(\S+)/.exec(text);
      return detail ? detail[1] : text.split('\n').find((l) => l.includes('ERROR')) || 'error';
    }
  };
  const insert = (id, startExpr) =>
    `INSERT INTO public.open_houses (id, user_id, listing_id, starts_at, ends_at)
       VALUES ('${id}', '${agent}', '${listing}', ${startExpr}, ${startExpr} + interval '2 hours');`;
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'pastopen@example.test') ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.profiles (id, username, full_name, is_published)
         VALUES ('${agent}', 'verifypastopen', 'Past Open', true) ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end)
         SELECT '${agent}', id, 'active', now() + interval '20 days'
           FROM public.subscription_plans WHERE name = 'enterprise';
       INSERT INTO public.listings (id, user_id, address, city, price, status)
         VALUES ('${listing}', '${agent}', '651 Past Ln', 'Testville', '1', 'active');`);

    const hourAgo = attempt(() => as(insert('00000000-0651-4000-8000-0000000a6e10', `now() - interval '1 hour'`)));
    if (hourAgo !== 'open_house:past_start')
      out.push(`an agent's open house starting an hour ago was "${hourAgo}", not refused with open_house:past_start`);

    const anon = attempt(() =>
      q(`SET ROLE anon; ${insert('00000000-0651-4000-8000-0000000a6e11', `now() - interval '1 day'`)}`)
    );
    if (anon === 'ok') out.push('anon inserted an open house that started yesterday');

    const onNow = attempt(() => as(insert('00000000-0651-4000-8000-0000000a6e12', `now() - interval '10 minutes'`)));
    if (onNow !== 'ok') out.push(`an open house that started 10 minutes ago (inside the grace) was "${onNow}"`);

    const ahead = attempt(() => as(insert('00000000-0651-4000-8000-0000000a6e13', `now() + interval '1 day'`)));
    if (ahead !== 'ok') out.push(`an open house tomorrow was "${ahead}"`);

    // One that already happened, written by the service role (exempt).
    const svc = attempt(() => q(`SET ROLE service_role; ${insert(past, `now() - interval '3 days'`)}`));
    if (svc !== 'ok') out.push(`the service role could not record a past open house ("${svc}")`);

    // Editing it without moving the start: notes, cancelling, a full-row PATCH.
    const notes = attempt(() => as(`UPDATE public.open_houses SET private_notes = 'went well' WHERE id = '${past}';`));
    if (notes !== 'ok') out.push(`an agent could not edit the notes of a past open house ("${notes}")`);
    const same = attempt(() => as(`UPDATE public.open_houses SET starts_at = starts_at, status = 'completed' WHERE id = '${past}';`));
    if (same !== 'ok') out.push(`a write that left a past starts_at unchanged was "${same}"`);

    // Moving it to another past time is a new past start.
    const moved = attempt(() =>
      as(`UPDATE public.open_houses SET starts_at = now() - interval '2 days', ends_at = now() - interval '2 days' + interval '2 hours' WHERE id = '${past}';`)
    );
    if (moved !== 'open_house:past_start') out.push(`moving a start to two days ago was "${moved}"`);

    // Moving it into the future is fine.
    const future = attempt(() =>
      as(`UPDATE public.open_houses SET starts_at = now() + interval '2 days', ends_at = now() + interval '2 days 2 hours' WHERE id = '${past}';`)
    );
    if (future !== 'ok') out.push(`moving a past open house to the day after tomorrow was "${future}"`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.open_houses WHERE user_id = '${agent}';
         DELETE FROM public.listings WHERE user_id = '${agent}';
         DELETE FROM public.user_subscriptions WHERE user_id = '${agent}';
         DELETE FROM public.profiles WHERE id = '${agent}';
         DELETE FROM auth.users WHERE id = '${agent}';`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-254: a locked lead's ciphertext is not the browser's to read.
//   anon and authenticated held table-wide SELECT on leads, so an agent over
//   the allowance could read a locked lead's encrypted_email, write it into a
//   contact, and have pii-crypto's decrypt_contacts open it. The ciphertext
//   columns are now unselectable; everything else still reads, and
//   locked_lead_ciphertexts() lets pii-crypto refuse a copy made before.
// ---------------------------------------------------------------------------
check("the browser cannot select a lead's ciphertext, and a copied one is recognised", () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000254a01';
  const as = (sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${agent}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'us254@example.test') ON CONFLICT (id) DO NOTHING;`);
    const [limit] = q(`SELECT public.plan_limit('${agent}', 'leads_per_month');`);
    if (Number(limit) < 0) {
      out.push(`the default plan has unlimited leads_per_month (${limit}); nothing to lock`);
      return out;
    }
    // One more lead this month than the plan allows; the last one is locked.
    q(`INSERT INTO public.leads (user_id, lead_type, name, encrypted_email, encrypted_phone, created_at)
         SELECT '${agent}', 'buyer', 'L' || g, 'enc:v1:email-' || g, 'enc:v1:phone-' || g,
                date_trunc('month', now()) + g * interval '1 second'
           FROM generate_series(1, ${Number(limit) + 1}) g;`);
    const lockedN = Number(limit) + 1;

    // The owner's own row: the ciphertext is refused, every other column reads.
    for (const col of ['encrypted_email', 'encrypted_phone', '*']) {
      if (!refused(() => as(`SELECT ${col} FROM public.leads WHERE user_id = '${agent}';`)))
        out.push(`authenticated could select leads.${col} on their own lead`);
    }
    if (!refused(() => q(`SET ROLE anon; SELECT encrypted_email FROM public.leads;`)))
      out.push('anon could select leads.encrypted_email');
    const [n] = as(`SELECT count(name) FROM public.leads WHERE user_id = '${agent}';`);
    if (n !== String(lockedN)) out.push(`the owner read ${n} of their ${lockedN} leads' names`);

    // Writes that ask only for readable columns back still work.
    if (
      refused(() =>
        as(`INSERT INTO public.contacts (user_id, first_name, relationship) VALUES ('${agent}', 'C', 'past_client') RETURNING id;`)
      )
    )
      out.push('setup: the owner could not add a contact');
    if (refused(() => as(`UPDATE public.leads SET timeline = 'asap', encrypted_phone = 'enc:v1:new' WHERE user_id = '${agent}' AND name = 'L1' RETURNING id, name;`)))
      out.push('the owner could not update a lead (including its ciphertext) and read back id, name');

    // locked_lead_ciphertexts: the locked lead's values, nobody else's.
    const asked = `ARRAY['enc:v1:email-${lockedN}', 'enc:v1:phone-${lockedN}', 'enc:v1:email-2', 'enc:v1:typed']`;
    const got = q(`SET ROLE service_role; SELECT v FROM public.locked_lead_ciphertexts('${agent}', ${asked}) v ORDER BY 1;`);
    if (got.join(',') !== `enc:v1:email-${lockedN},enc:v1:phone-${lockedN}`)
      out.push(`locked_lead_ciphertexts returned [${got.join(', ')}]; expected only the locked lead's two values`);
    const [otherOwner] = q(
      `SET ROLE service_role; SELECT count(*) FROM public.locked_lead_ciphertexts('00000000-dead-beef-0000-000000254a99', ${asked});`
    );
    if (otherOwner !== '0') out.push("locked_lead_ciphertexts matched another owner's leads");
    if (!refused(() => as(`SELECT public.locked_lead_ciphertexts('${agent}', ${asked});`)))
      out.push('authenticated could execute locked_lead_ciphertexts');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.contacts WHERE user_id = '${agent}';
         DELETE FROM public.leads WHERE user_id = '${agent}';
         DELETE FROM public.profiles WHERE id = '${agent}';
         DELETE FROM auth.users WHERE id = '${agent}';`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-700: importing clients from a spreadsheet.
//   import_contacts() runs as the service role, which the contacts plan-limit
//   trigger deliberately does not meter, so the limit, the duplicate check and
//   the safety of repeating a batch are all this one function's to keep.
// ---------------------------------------------------------------------------
check('import_contacts skips people already there, holds the plan limit and can be repeated', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000700a01';
  const other = '00000000-dead-beef-0000-000000700a02';
  const id = (n) => `00000000-dead-beef-0700-${String(n).padStart(12, '0')}`;
  const person = (n, extra = {}) => ({
    row: n,
    id: id(n),
    first_name: `P${n}`,
    last_name: 'Import',
    encrypted_email: `enc:v1:e${n}`,
    email_hash: `e${n}`,
    relationship: 'past_client',
    tags: ['a'],
    key_dates: [],
    ...extra,
  });
  const noDetails = { encrypted_email: null, email_hash: null };
  const run = (rows, user = agent) => {
    const [json] = q(
      `SET ROLE service_role; SELECT public.import_contacts('${user}', $j$${JSON.stringify(rows)}$j$::jsonb)::text;`
    );
    const result = JSON.parse(json);
    return result.ready ? result.results.map((r) => `${r.row}:${r.status}`).join(' ') : 'not ready';
  };
  const count = () => Number(q(`SELECT count(*) FROM public.contacts WHERE user_id = '${agent}';`)[0]);
  const expect = (label, got, want) => {
    if (got !== want) out.push(`${label}: got "${got}", expected "${want}"`);
  };
  try {
    for (const role of ['anon', 'authenticated']) {
      const [can] = q(
        `SELECT has_function_privilege('${role}', 'public.import_contacts(uuid, jsonb)', 'EXECUTE')::text;`
      );
      if (can !== 'false') out.push(`${role} can execute import_contacts`);
    }
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${agent}', 'us700@example.test'), ('${other}', 'us700b@example.test') ON CONFLICT (id) DO NOTHING;`);

    const first = [
      person(1, {
        phone_hash: 'p1',
        key_dates: [
          { kind: 'birthday', label: 'Birthday', event_date: '2000-05-14', year_known: false, recurs_annually: true },
          { kind: 'home_anniversary', label: 'Home anniversary', event_date: '2021-08-20', year_known: true, recurs_annually: true },
        ],
      }),
      person(2, { email_hash: 'other', phone_hash: 'p1' }), // same phone as row 1
      person(3, { ...noDetails, first_name: 'No', last_name: 'Details' }),
      person(4, { relationship: 'nonsense' }), // refused by a CHECK; must not lose the rest
      person(5),
    ];
    const firstAnswer = '1:added 2:duplicate 3:added 4:failed 5:added';
    expect('first batch', run(first), firstAnswer);
    const [dates] = q(
      `SELECT string_agg(kind || ' ' || event_date || ' ' || year_known || ' ' || user_id, ', ' ORDER BY kind)
         FROM public.contact_key_dates WHERE contact_id = '${id(1)}';`
    );
    expect('key dates', dates, `birthday 2000-05-14 false ${agent}, home_anniversary 2021-08-20 true ${agent}`);

    // The same request again (its answer was lost): the same answer, nobody new.
    expect('repeated batch', run(first), firstAnswer);
    // The same file imported another day carries new ids.
    const again = [
      person(11, { email_hash: 'e1' }),
      person(13, { ...noDetails, first_name: 'no', last_name: 'details' }),
      person(15, { email_hash: 'e5' }),
    ];
    expect('second import', run(again), '11:duplicate 13:duplicate 15:duplicate');
    expect('clients after three runs', String(count()), '3');
    // Another agent's clients are not this agent's duplicates, nor are their ids.
    expect('another agent', run([person(21, { email_hash: 'e1' })], other), '21:added');
    expect("another agent's id", run([person(1, { email_hash: 'x1' })], other), '1:failed');

    // A client typed in by hand and not yet fingerprinted stops the batch.
    q(`INSERT INTO public.contacts (user_id, first_name, encrypted_email) VALUES ('${agent}', 'Hand', 'enc:v1:hand');`);
    expect('an unhashed client', run([person(31)]), 'not ready');
    q(`UPDATE public.contacts SET email_hash = 'hand', lookup_hashed_at = now()
        WHERE user_id = '${agent}' AND first_name = 'Hand';`);
    expect('once hashed', run([person(31, { email_hash: 'hand' })]), '31:duplicate');

    // A client holding a locked lead's ciphertext must not confirm its address.
    q(`INSERT INTO public.leads (user_id, name, lead_type, encrypted_email, created_at)
         SELECT '${agent}', 'L' || g, 'contact', 'enc:v1:lead' || g, date_trunc('month', now()) + g * interval '1 second'
           FROM generate_series(1, public.plan_limit('${agent}', 'leads_per_month') + 1) g;
       INSERT INTO public.contacts (user_id, first_name, encrypted_email, email_hash, lookup_hashed_at)
         SELECT '${agent}', 'Copied', 'enc:v1:lead' || (public.plan_limit('${agent}', 'leads_per_month') + 1), 'locked', now();`);
    expect("a locked lead's copy", run([person(41, { email_hash: 'locked' })]), '41:added');

    // Free: 50 clients. A duplicate past the limit is still only a duplicate.
    const room = 50 - count();
    const result = run([
      ...Array.from({ length: 60 }, (_, i) => person(100 + i)),
      person(200, { email_hash: 'e1' }),
    ]);
    const tally = (status) => String(result.split(' ').filter((r) => r.endsWith(`:${status}`)).length);
    expect('added up to the limit', tally('added'), String(room));
    expect('left out past the limit', tally('over_limit'), String(60 - room));
    expect('duplicates past the limit', tally('duplicate'), '1');
    expect('clients at the limit', String(count()), '50');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.contacts WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.leads WHERE user_id = '${agent}';
         DELETE FROM auth.users WHERE id IN ('${agent}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-629: contact lookup fingerprints are the service role's alone.
//   contacts.email_hash / phone_hash let pii-crypto find the client a lead
//   already is. The browser cannot read them (column grant), cannot write them
//   (trigger), and a changed email or phone clears them so a stale hash never
//   matches.
// ---------------------------------------------------------------------------
check("contact lookup hashes are unreadable and unwritable by the browser, and reset on edit", () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000629a01';
  const contact = '00000000-dead-beef-0000-000000629c01';
  const as = (sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${agent}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  const hashes = () =>
    q(`SELECT coalesce(email_hash, '-') || ' ' || coalesce(phone_hash, '-') || ' ' ||
              (lookup_hashed_at IS NOT NULL)::text
         FROM public.contacts WHERE id = '${contact}';`)[0];
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'us629@example.test') ON CONFLICT (id) DO NOTHING;`);

    // The browser's own insert cannot plant a fingerprint.
    as(`INSERT INTO public.contacts (id, user_id, first_name, relationship, encrypted_email, email_hash, lookup_hashed_at)
          VALUES ('${contact}', '${agent}', 'C', 'past_client', 'enc:v1:a', 'planted', now()) RETURNING id;`);
    if (hashes() !== '- - false') out.push(`a browser insert stored fingerprints: ${hashes()}`);

    for (const col of ['email_hash', 'phone_hash', 'lookup_hashed_at', '*']) {
      if (!refused(() => as(`SELECT ${col} FROM public.contacts WHERE id = '${contact}';`)))
        out.push(`authenticated could select contacts.${col}`);
    }
    if (refused(() => as(`SELECT id, first_name, encrypted_email, next_touch_at FROM public.contacts WHERE id = '${contact}';`)))
      out.push('the owner could not read their own contact');
    if (!refused(() => q(`SET ROLE anon; SELECT id FROM public.contacts;`))) out.push('anon could select contacts');

    // The service role writes them; the browser cannot overwrite them.
    q(`SET ROLE service_role; UPDATE public.contacts SET email_hash = 'e1', phone_hash = 'p1', lookup_hashed_at = now() WHERE id = '${contact}';`);
    if (hashes() !== 'e1 p1 true') out.push(`the service role could not store fingerprints: ${hashes()}`);
    as(`UPDATE public.contacts SET email_hash = 'forged', notes = 'n' WHERE id = '${contact}';`);
    if (hashes() !== 'e1 p1 true') out.push(`a browser update changed the fingerprints: ${hashes()}`);

    // A new email clears them, so the contact is hashed again.
    as(`UPDATE public.contacts SET encrypted_email = 'enc:v1:b' WHERE id = '${contact}';`);
    if (hashes() !== '- - false') out.push(`changing the email left the fingerprints: ${hashes()}`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.contacts WHERE user_id = '${agent}';
         DELETE FROM auth.users WHERE id = '${agent}';`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-703: consent, opt-outs and the send log are evidence. The agent reads
//   their own and writes none: forged consent, or a deleted opt-out, would let
//   them mail someone who said no.
// ---------------------------------------------------------------------------
check('an agent reads their own email consent, opt-outs and sends, and can write none of them', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000703a01';
  const other = '00000000-dead-beef-0000-000000703a02';
  const as = (sub, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${sub}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  const TABLES = {
    client_email_consents: {
      insert: (u) => `(user_id, email_hash, source, origin, wording_version, wording, agreed_at)
                      VALUES ('${u}', 'h-${u}', 'agent', 'in_person', 'v', 'w', now())`,
      set: `agreed_at = now()`,
    },
    client_email_optouts: {
      insert: (u) => `(user_id, email_hash, agent_email_hash, method) VALUES ('${u}', 'h-${u}', 'a-${u}', 'link')`,
      set: `user_id = NULL`,
    },
    client_email_sends: {
      insert: (u) => `(user_id, idempotency_key, email_hash, agent_email_hash, category, purpose, subject)
                      VALUES ('${u}', 'verify-key', 'h-${u}', 'a-${u}', 'marketing', 'check_in', 'S')`,
      set: `status = 'failed'`,
    },
  };
  const address = (u) => `INSERT INTO public.client_email_settings (user_id, street, city, region, postal_code)
                            VALUES ('${u}', '1 Main St', 'Austin', 'TX', '78701')`;
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'us703a@example.test'), ('${other}', 'us703b@example.test')
         ON CONFLICT (id) DO NOTHING;`);
    for (const [table, { insert, set }] of Object.entries(TABLES)) {
      q(`SET ROLE service_role; INSERT INTO public.${table} ${insert(agent)}; INSERT INTO public.${table} ${insert(other)};`);
      if (as(agent, `SELECT user_id FROM public.${table};`).join() !== agent)
        out.push(`an agent does not see exactly their own ${table}`);
      for (const u of [agent, other]) {
        if (!refused(() => as(agent, `INSERT INTO public.${table} ${insert(u)};`)))
          out.push(`an agent could insert into ${table} for ${u === agent ? 'themselves' : 'another agent'}`);
      }
      if (!refused(() => as(agent, `UPDATE public.${table} SET ${set} WHERE user_id = '${agent}';`)))
        out.push(`an agent could update ${table}`);
      if (!refused(() => as(agent, `DELETE FROM public.${table} WHERE user_id = '${agent}';`)))
        out.push(`an agent could delete from ${table}`);
      if (!refused(() => as(agent, `SELECT email_hash FROM public.${table};`)))
        out.push(`an agent could read ${table}.email_hash`);
      if (!refused(() => q(`SET ROLE anon; SELECT id FROM public.${table};`))) out.push(`anon could read ${table}`);
    }
    if (!refused(() => as(agent, `DELETE FROM public.email_suppressions;`)))
      out.push('an agent could delete from email_suppressions');

    as(agent, `${address(agent)};`);
    if (!refused(() => as(agent, `${address(other)};`))) out.push("an agent could write another agent's postal address");
    q(`${address(other)};`);
    if (as(agent, `SELECT user_id FROM public.client_email_settings;`).join() !== agent)
      out.push('an agent does not see exactly their own postal address');
    if (!refused(() => q(`SET ROLE anon; SELECT city FROM public.client_email_settings;`)))
      out.push('anon could read postal addresses');
    if (!refused(() => as(agent, `UPDATE public.client_email_settings SET street = '   ';`)))
      out.push('a blank street was accepted');

    for (const fn of [
      'client_email_standing(uuid, text, text)',
      'begin_client_email_send(uuid, text, uuid, uuid, text, text, text, text, text, uuid, text, boolean)',
      'finish_client_email_send(uuid, integer, text, text, text)',
    ]) {
      for (const role of ['anon', 'authenticated']) {
        if (q(`SELECT has_function_privilege('${role}', 'public.${fn}', 'EXECUTE')::text;`)[0] !== 'false')
          out.push(`${role} can execute ${fn}`);
      }
    }

    // Closing the account takes everything but the opt-out, which keeps hashes only.
    q(`DELETE FROM auth.users WHERE id = '${agent}';`);
    const left = q(`SELECT
        (SELECT count(*) FROM public.client_email_settings WHERE user_id = '${agent}') || ' ' ||
        (SELECT count(*) FROM public.client_email_consents WHERE email_hash = 'h-${agent}') || ' ' ||
        (SELECT count(*) FROM public.client_email_sends WHERE email_hash = 'h-${agent}') || ' ' ||
        (SELECT count(*) FROM public.client_email_optouts
          WHERE email_hash = 'h-${agent}' AND num_nonnulls(user_id, contact_id, lead_id) = 0);`)[0];
    if (left !== '0 0 0 1') out.push(`after closing the account, rows left were ${left}, expected 0 0 0 1`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.client_email_optouts WHERE email_hash IN ('h-${agent}', 'h-${other}');
         DELETE FROM auth.users WHERE id IN ('${agent}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-727: an appointment email skips consent, so it must name an appointment
//   that exists: the agent's own, with this person, at this version, to come.
// ---------------------------------------------------------------------------
check('US-727: an appointment email needs the appointment, its version and its person', () => {
  const out = [];
  const id = (n) => `00000000-dead-beef-0000-0000007270${n}`;
  const [agent, other, contact, second, lead, appt, leadAppt, theirs] = ['01', '02', '11', '12', '21', '31', '32', '33'].map(id);
  const lit = (v) => (v === null ? 'NULL' : `'${v}'`);
  const begin = (o = {}) => {
    const a = { key: `appointment:${appt}:0:${contact}`, contact, lead: null, category: 'transactional', purpose: 'appointment', dry: false, ...o };
    const r = JSON.parse(
      q(`SET ROLE service_role; SELECT public.begin_client_email_send('${agent}', '${a.key}', ${lit(a.contact)}, ${lit(a.lead)},
           'enc:v1:${a.contact ?? a.lead}', 'h727', 'a727', '${a.category}', '${a.purpose}', NULL, 'Subject', ${a.dry})::text;`)[0]
    );
    return { ...r, short: r.reason ?? r.state };
  };
  const expect = (label, got, want) => {
    if (String(got) !== String(want)) out.push(`${label}: got "${got}", expected "${want}"`);
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'us727a@example.test'), ('${other}', 'us727b@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end)
         SELECT '${agent}', id, 'active', now() + interval '30 days' FROM public.subscription_plans WHERE name = 'starter';
       INSERT INTO public.contacts (id, user_id, first_name, relationship, encrypted_email)
         VALUES ('${contact}', '${agent}', 'C', 'active_buyer', 'enc:v1:${contact}'),
                ('${second}', '${agent}', 'D', 'active_buyer', 'enc:v1:${second}');
       INSERT INTO public.leads (id, user_id, lead_type, name, encrypted_email)
         VALUES ('${lead}', '${agent}', 'buyer', 'L', 'enc:v1:${lead}');
       INSERT INTO public.appointments (id, user_id, contact_id, lead_id, kind, starts_at, ends_at) VALUES
         ('${appt}', '${agent}', '${contact}', NULL, 'showing', now() + interval '1 day', now() + interval '25 hours'),
         ('${leadAppt}', '${agent}', NULL, '${lead}', 'showing', now() + interval '1 day', now() + interval '25 hours'),
         ('${theirs}', '${other}', NULL, NULL, 'showing', now() + interval '1 day', now() + interval '25 hours');`);

    expect('asking before it is saved', begin({ key: 'appointment:new', dry: true }).short, 'allowed');
    expect('sending before it is saved', begin({ key: 'appointment:new' }).short, 'invalid_request');
    expect('a key that names nothing', begin({ key: 'workflow:run:step' }).short, 'invalid_request');
    expect("a key for somebody else's name", begin({ contact: second }).short, 'invalid_request');
    expect('called marketing', begin({ category: 'marketing' }).short, 'invalid_request');
    expect('a client it is not with', begin({ key: `appointment:${appt}:0:${second}`, contact: second }).short, 'no_appointment');
    expect("another agent's appointment", begin({ key: `appointment:${theirs}:0:${contact}` }).short, 'no_appointment');
    expect('another version', begin({ key: `appointment:${appt}:1:${contact}` }).short, 'no_appointment');
    expect('nothing charged', q(`SELECT public.plan_usage('${agent}', 'emails_per_month');`)[0], 0);

    // No consent and no postal address are recorded for anyone here.
    const first = begin();
    expect('its own client', first.short, 'claimed');
    q(`SET ROLE service_role; SELECT public.finish_client_email_send('${first.send_id}', ${first.attempt ?? 1}, 'sent', 'p', NULL);`);
    expect('the same version again', begin().short, 'sent');
    expect('its own lead', begin({ key: `appointment:${leadAppt}:0:${lead}`, contact: null, lead }).short, 'claimed');

    q(`UPDATE public.appointments SET location = 'Elsewhere' WHERE id = '${appt}';`);
    expect('the moved version', begin({ key: `appointment:${appt}:1:${contact}`, dry: true }).short, 'allowed');
    q(`UPDATE public.appointments SET status = 'cancelled' WHERE id = '${appt}';`);
    expect('the cancelled version', begin({ key: `appointment:${appt}:2:${contact}`, dry: true }).short, 'allowed');

    q(`INSERT INTO public.email_suppressions (email_hash, source, method) VALUES ('h727', 'resend', 'bounce');`);
    expect('an address that bounced', begin({ key: `appointment:${appt}:2:${contact}` }).short, 'suppressed');
    q(`DELETE FROM public.email_suppressions WHERE email_hash = 'h727';`);

    q(`UPDATE public.appointments SET status = 'scheduled', starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour' WHERE id = '${leadAppt}';`);
    const version = q(`SELECT sequence FROM public.appointments WHERE id = '${leadAppt}';`)[0];
    expect('one that is over', begin({ key: `appointment:${leadAppt}:${version}:${lead}`, contact: null, lead }).short, 'no_appointment');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.email_suppressions WHERE email_hash = 'h727';
         DELETE FROM auth.users WHERE id IN ('${agent}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('begin_client_email_send refuses for free, charges once, and never sends one key twice', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000703b01';
  const again = '00000000-dead-beef-0000-000000703b02';
  const contact = '00000000-dead-beef-0000-000000703c01';
  const copy = '00000000-dead-beef-0000-000000703c02';
  const enquiry = '00000000-dead-beef-0000-000000703d01';
  const typed = '00000000-dead-beef-0000-000000703d02';
  const locked = '00000000-dead-beef-0000-000000703d03';
  const starterLimits = q(`SELECT limits::text FROM public.subscription_plans WHERE name = 'starter';`)[0] ?? '{}';
  const lit = (v) => (v === null ? 'NULL' : `'${v}'`);
  const begin = (o = {}) => {
    const a = {
      user: agent, key: 'verify-1', contact, lead: null, enc: 'enc:v1:c', hash: 'hc', agentHash: 'ha',
      category: 'marketing', purpose: 'check_in', answers: null, dry: false, ...o,
    };
    const r = JSON.parse(
      q(`SET ROLE service_role; SELECT public.begin_client_email_send('${a.user}', '${a.key}', ${lit(a.contact)}, ${lit(a.lead)},
           '${a.enc}', '${a.hash}', '${a.agentHash}', '${a.category}', '${a.purpose}', ${lit(a.answers)}, 'Subject', ${a.dry})::text;`)[0]
    );
    return { ...r, short: r.reason ?? (r.attempt ? `${r.state} ${r.attempt}` : r.state) };
  };
  const reply = (o = {}) => begin({ category: 'transactional', purpose: 'requested_reply', answers: enquiry, ...o });
  const finish = (r, outcome) =>
    q(`SET ROLE service_role; SELECT coalesce(public.finish_client_email_send('${r.send_id}', ${r.attempt}, '${outcome}', 'p', 'c'), 'nothing');`)[0];
  const used = () => q(`SELECT public.plan_usage('${agent}', 'emails_per_month');`)[0];
  const expect = (label, got, want) => {
    if (String(got) !== String(want)) out.push(`${label}: got "${got}", expected "${want}"`);
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'us703c@example.test'), ('${again}', 'us703d@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.contacts (id, user_id, first_name, relationship, encrypted_email)
         VALUES ('${contact}', '${agent}', 'C', 'past_client', 'enc:v1:c');`);

    // Each missing thing in turn, none of them charged.
    expect('no consent', begin().short, 'no_consent');
    q(`INSERT INTO public.client_email_consents (user_id, email_hash, source, origin, wording_version, wording, agreed_at)
         VALUES ('${agent}', 'hc', 'agent', 'in_person', 'v', 'w', now());`);
    expect('no postal address', begin().short, 'no_postal_address');
    q(`INSERT INTO public.client_email_settings (user_id, street, city, region, postal_code)
         VALUES ('${agent}', '1 Main St', 'Austin', 'TX', '78701');`);
    expect('a plan without email', begin().short, 'not_in_plan');
    q(`INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end)
         SELECT '${agent}', id, 'active', now() + interval '30 days' FROM public.subscription_plans WHERE name = 'starter';`);
    expect('allowed on asking', begin({ dry: true }).short, 'allowed');
    expect("another agent's client", begin({ user: again }).short, 'recipient_not_found');
    expect('an address changed since', begin({ enc: 'enc:v1:old' }).short, 'recipient_changed');
    expect('marketing called a reply', begin({ category: 'transactional' }).short, 'invalid_request');
    expect('a reply called marketing', begin({ purpose: 'requested_reply' }).short, 'invalid_request');
    expect('refusals and questions charged', used(), 0);
    expect('and recorded', q(`SELECT count(*) FROM public.client_email_sends WHERE user_id = '${agent}';`)[0], 0);

    // One key, one email, one charge, one line on the timeline.
    const first = begin();
    expect('first', first.short, 'claimed 1');
    expect('while it is being sent', begin().short, 'in_progress');
    expect('finish', finish(first, 'sent'), 'sent');
    expect('finish again', finish(first, 'failed'), 'nothing');
    expect('the same key later', begin().short, 'sent');
    expect('the key for somebody else', begin({ contact: null, lead: enquiry }).short, 'key_reused');
    expect('charged once', used(), 1);
    expect('timeline', q(`SELECT string_agg(kind || ': ' || summary, '|') FROM public.contact_interactions WHERE contact_id = '${contact}';`)[0],
      'email: Sent through AgentBio: Subject');

    // A definite failure is refunded and the key can be used again.
    const second = begin({ key: 'verify-2' });
    expect('failed', finish(second, 'failed'), 'failed');
    expect('refunded', used(), 1);
    const retry = begin({ key: 'verify-2' });
    expect('retry', retry.short, 'claimed 2');
    expect("the first attempt's late answer", finish(second, 'sent'), 'nothing');

    // No answer: kept, retried for free under the same attempt, then never again.
    expect('unknown', finish(retry, 'unknown'), 'unknown');
    expect('unknown stays charged', used(), 2);
    const resumed = begin({ key: 'verify-2' });
    expect('resumed', resumed.short, 'claimed 2');
    expect('a refusal of the repeat settles nothing', finish(resumed, 'failed'), 'unknown');
    expect('still charged once', used(), 2);
    expect('one line each', q(`SELECT count(*) FROM public.contact_interactions WHERE contact_id = '${contact}';`)[0], 2);
    q(`UPDATE public.client_email_sends SET attempted_at = now() - interval '24 hours' WHERE idempotency_key = 'verify-2';`);
    expect('a day later', begin({ key: 'verify-2' }).short, 'unknown');

    // A reply needs a real enquiry from the same address.
    q(`INSERT INTO public.leads (id, user_id, name, lead_type, encrypted_email, email_hash) VALUES
         ('${enquiry}', '${agent}', 'E', 'contact', 'enc:v1:e', 'he'),
         ('${typed}', '${agent}', 'T', 'contact', 'enc:v1:t', NULL);`);
    const toLead = { contact: null, lead: enquiry, enc: 'enc:v1:e', hash: 'he' };
    expect('marketing to an enquiry', begin({ key: 'verify-3', ...toLead }).short, 'no_consent');
    expect('a reply to it', reply({ key: 'verify-3', dry: true, ...toLead }).short, 'allowed');
    expect('a reply to somebody who did not ask', reply({ key: 'verify-3' }).short, 'no_enquiry');
    expect('a lead the agent typed in',
      reply({ key: 'verify-3', contact: null, lead: typed, enc: 'enc:v1:t', hash: 'ht', answers: typed }).short, 'no_enquiry');
    q(`UPDATE public.leads SET created_at = now() - interval '31 days' WHERE id = '${enquiry}';`);
    expect('a reply a month late', reply({ key: 'verify-3', ...toLead }).short, 'no_enquiry');
    q(`UPDATE public.leads SET created_at = now() WHERE id = '${enquiry}';`);

    // An opt-out outlives the client's record and stops marketing, not a reply.
    q(`INSERT INTO public.client_email_optouts (user_id, email_hash, agent_email_hash, method, contact_id)
         VALUES ('${agent}', 'hc', 'ha', 'link', '${contact}'), ('${agent}', 'he', 'ha', 'link', NULL);
       DELETE FROM public.contacts WHERE id = '${contact}';
       INSERT INTO public.contacts (id, user_id, first_name, relationship, encrypted_email)
         VALUES ('${contact}', '${agent}', 'C', 'past_client', 'enc:v1:c');`);
    expect('after re-importing the client', begin({ key: 'verify-4' }).short, 'unsubscribed');
    expect('a reply after opting out', reply({ key: 'verify-3', dry: true, ...toLead }).short, 'allowed');
    // Another account with the same sign-in address is the same agent; any other is not.
    const standing = (user, hash) =>
      q(`SET ROLE service_role; SELECT (public.client_email_standing('${user}', 'hc', '${hash}') ->> 'opted_out_at' IS NOT NULL)::text;`)[0];
    expect('the same agent on a new account', standing(again, 'ha'), 'true');
    expect('a different agent', standing(again, 'hz'), 'false');
    for (const method of ['bounce', 'complaint']) {
      q(`INSERT INTO public.email_suppressions (email_hash, source, method) VALUES ('he', 'resend', '${method}')
           ON CONFLICT (email_hash) DO UPDATE SET method = excluded.method;`);
      expect(`a reply after a ${method}`, reply({ key: 'verify-5', ...toLead }).short, 'suppressed');
    }

    // A lead over the allowance, and a client copied from one. Consent they
    // gave is not reported either: that would confirm a guessed address.
    q(`UPDATE public.subscription_plans SET limits = limits || '{"leads_per_month": 2}' WHERE name = 'starter';
       INSERT INTO public.leads (id, user_id, name, lead_type, encrypted_email, email_hash, created_at)
         VALUES ('${locked}', '${agent}', 'L', 'contact', 'enc:v1:l', 'hl', now() + interval '1 minute');
       INSERT INTO public.contacts (id, user_id, first_name, relationship, encrypted_email)
         VALUES ('${copy}', '${agent}', 'L', 'past_client', 'enc:v1:l');
       INSERT INTO public.client_email_consents (user_id, email_hash, source, origin, wording_version, wording, agreed_at, lead_id)
         VALUES ('${agent}', 'hl', 'form', 'contact_form', 'v', 'w', now(), '${locked}');`);
    const toLocked = { contact: null, lead: locked, enc: 'enc:v1:l', hash: 'hl', key: 'verify-6' };
    expect('a locked lead', begin(toLocked).short, 'lead_locked');
    expect('a reply to a locked lead', reply({ ...toLocked, answers: locked }).short, 'lead_locked');
    expect('a client copied from it', begin({ ...toLocked, lead: null, contact: copy }).short, 'lead_locked');
    expect("a locked lead's consent",
      q(`SET ROLE service_role; SELECT coalesce(public.client_email_standing('${agent}', 'hl', 'ha') ->> 'consent', 'hidden');`)[0], 'hidden');

    // The allowance itself.
    q(`UPDATE public.subscription_plans SET limits = limits || '{"emails_per_month": 2, "leads_per_month": -1}' WHERE name = 'starter';`);
    expect('unlocked after an upgrade', begin({ ...toLocked, dry: true }).short, 'quota_used');
    expect('over the allowance', begin(toLocked).short, 'quota_used');
    expect('never charged past it', used(), 2);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`UPDATE public.subscription_plans SET limits = '${starterLimits}'::jsonb WHERE name = 'starter';
         DELETE FROM public.email_suppressions WHERE email_hash = 'he';
         DELETE FROM public.client_email_optouts WHERE agent_email_hash = 'ha';
         DELETE FROM auth.users WHERE id IN ('${agent}', '${again}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-709: one listing goes to one address once, even when the person is two
//   client records or was deleted and added again with a new id.
// ---------------------------------------------------------------------------
check('a listing is emailed to one address once, whichever client record it is on', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000709a01';
  const [ann, bob, back] = ['b01', 'b02', 'b03'].map((n) => `00000000-dead-beef-0000-000000709${n}`);
  const [oak, elm] = ['c01', 'c02'].map((n) => `00000000-dead-beef-0000-000000709${n}`);
  const starterLimits = q(`SELECT limits::text FROM public.subscription_plans WHERE name = 'starter';`)[0] ?? '{}';
  const begin = (listing, contact, o = {}) => {
    const a = { key: `listing:${listing}:${contact}`, hash: 'h709', dry: false, purpose: 'listing_match', ...o };
    const r = JSON.parse(
      q(`SET ROLE service_role; SELECT public.begin_client_email_send('${agent}', '${a.key}', '${contact}', NULL,
           'enc:v1:${contact}', '${a.hash}', 'ha709', 'marketing', '${a.purpose}', NULL, 'Subject', ${a.dry})::text;`)[0]
    );
    return { ...r, short: r.reason ?? r.state };
  };
  const finish = (r, outcome) =>
    q(`SET ROLE service_role; SELECT public.finish_client_email_send('${r.send_id}', ${r.attempt}, '${outcome}');`);
  const add = (id) =>
    q(`INSERT INTO public.contacts (id, user_id, first_name, relationship, encrypted_email)
         VALUES ('${id}', '${agent}', 'C', 'active_buyer', 'enc:v1:${id}');`);
  const expect = (label, got, want) => {
    if (String(got) !== String(want)) out.push(`${label}: got "${got}", expected "${want}"`);
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'us709@example.test') ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.client_email_settings (user_id, street, city, region, postal_code)
         VALUES ('${agent}', '1 Main St', 'Austin', 'TX', '78701');
       INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end)
         SELECT '${agent}', id, 'active', now() + interval '30 days' FROM public.subscription_plans WHERE name = 'starter';
       UPDATE public.subscription_plans SET limits = limits || '{"emails_per_month": 50}' WHERE name = 'starter';`);
    add(ann);
    add(bob);
    expect('no consent comes first', begin(oak, ann).short, 'no_consent');
    q(`INSERT INTO public.client_email_consents (user_id, email_hash, source, origin, wording_version, wording, agreed_at)
         SELECT '${agent}', h, 'agent', 'in_person', 'v', 'w', now() FROM unnest(ARRAY['h709', 'h709b']) h;`);
    expect('a key that names no listing', begin(oak, ann, { key: 'listing:oak' }).short, 'invalid_request');

    const first = begin(oak, ann);
    expect('the first', first.short, 'claimed');
    expect('the same address while it is being sent', begin(oak, bob).short, 'same_address');
    finish(first, 'failed');
    const second = begin(oak, bob);
    expect('once the first has failed', second.short, 'claimed');
    expect('then the first again', begin(oak, ann).short, 'same_address');
    finish(second, 'unknown');
    expect('when it may have been sent', begin(oak, ann).short, 'same_address');
    expect('its own retry', begin(oak, bob).short, 'claimed');
    finish(second, 'sent');
    expect('its own key', begin(oak, bob).short, 'sent');
    expect('on asking', begin(oak, ann, { dry: true }).short, 'same_address');
    expect('a different address', begin(oak, ann, { hash: 'h709b', dry: true }).short, 'allowed');
    expect('another listing', begin(elm, ann, { dry: true }).short, 'allowed');
    expect('another kind of email', begin(oak, ann, { key: 'check-in-709', purpose: 'check_in', dry: true }).short, 'allowed');
    q(`DELETE FROM public.contacts WHERE id = '${bob}';`);
    add(back);
    expect('after the client is deleted and added again', begin(oak, back).short, 'same_address');
    expect('charged once', q(`SELECT public.plan_usage('${agent}', 'emails_per_month');`)[0], 1);

    let stopped = false;
    try {
      q(`INSERT INTO public.client_email_sends (user_id, idempotency_key, email_hash, agent_email_hash, category, purpose, subject)
           VALUES ('${agent}', 'listing:${oak}:${back}', 'h709', 'ha709', 'marketing', 'listing_match', 'S');`);
    } catch {
      stopped = true;
    }
    if (!stopped) out.push('the table itself accepted a second send of one listing to one address');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`UPDATE public.subscription_plans SET limits = '${starterLimits}'::jsonb WHERE name = 'starter';
         DELETE FROM auth.users WHERE id = '${agent}';`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-322: an agent marks their own notifications read, and changes nothing else.
//   "Users update own notifications" checked only the row, and UPDATE was
//   granted table-wide, so the owner could rewrite a system-written row —
//   including the lead_overdue row whose (type, data.lead_id) is the chaser's
//   once-only claim (US-309). Only read_at is now updatable by the browser.
// ---------------------------------------------------------------------------
check('an agent can mark a notification read but not rewrite it', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000322a01';
  const other = '00000000-dead-beef-0000-000000322a02';
  const note = '00000000-dead-beef-0000-000000322b01';
  const theirs = '00000000-dead-beef-0000-000000322b02';
  const as = (sub, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${sub}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${agent}', 'us322a@example.test'), ('${other}', 'us322b@example.test')
       ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.notifications (id, user_id, type, title, data) VALUES
         ('${note}', '${agent}', 'lead_overdue', 'Chase', '{"lead_id":"l-1"}'),
         ('${theirs}', '${other}', 'new_lead', 'New', '{"lead_id":"l-2"}');`);

    // What the dashboard does (useNotifications.markAsRead), including the
    // `.select('id')` read-back.
    if (refused(() => as(agent, `UPDATE public.notifications SET read_at = now() WHERE id = '${note}' RETURNING id;`)))
      out.push('the owner could not mark their notification read');
    const [readAt] = q(`SELECT read_at IS NOT NULL FROM public.notifications WHERE id = '${note}';`);
    if (readAt !== 't') out.push('marking read did not set read_at');

    for (const [col, val] of [
      ['type', `'system_alert'`],
      ['title', `'x'`],
      ['message', `'x'`],
      ['data', `'{"lead_id":"l-9"}'::jsonb`],
      ['user_id', `'${other}'`],
      ['created_at', 'now()'],
    ]) {
      if (!refused(() => as(agent, `UPDATE public.notifications SET ${col} = ${val} WHERE id = '${note}';`)))
        out.push(`the owner could update notifications.${col}`);
    }
    const [row] = q(`SELECT type || '|' || (data ->> 'lead_id') FROM public.notifications WHERE id = '${note}';`);
    if (row !== 'lead_overdue|l-1') out.push(`the system-written row changed to ${row}`);

    // Someone else's row is not reached at all, and anon may not update.
    as(agent, `UPDATE public.notifications SET read_at = now() WHERE id = '${theirs}';`);
    const [otherRead] = q(`SELECT read_at IS NULL FROM public.notifications WHERE id = '${theirs}';`);
    if (otherRead !== 't') out.push("an agent marked another agent's notification read");
    if (!refused(() => q(`SET ROLE anon; UPDATE public.notifications SET read_at = now();`)))
      out.push('anon could update notifications.read_at');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.notifications WHERE id IN ('${note}', '${theirs}');
         DELETE FROM public.profiles WHERE id IN ('${agent}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${agent}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-353: the deletion schedule and GDPR request rows are system-written.
//   "Users can cancel own deletion" let the owner rewrite a pending
//   account_deletion_scheduled row, including stripe_subscription_id — which
//   gdpr-deletion's cancel path hands to Stripe to switch renewal back on —
//   and gdpr_request_id, which the erasure marks completed. The owner could
//   also insert or rewrite their own gdpr_data_requests. The browser now
//   reads both tables and writes neither.
// ---------------------------------------------------------------------------
check('the deletion schedule and GDPR requests are not writable by their subject', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000353a01';
  const other = '00000000-dead-beef-0000-000000353a02';
  const theirReq = '00000000-dead-beef-0000-000000353b02';
  const as = (sub, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${sub}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${agent}', 'us353a@example.test'), ('${other}', 'us353b@example.test')
       ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.gdpr_data_requests (id, user_id, request_type, status)
         VALUES ('${theirReq}', '${other}', 'export', 'pending');
       SET request.jwt.claim.role = 'service_role';
       SELECT public.request_account_deletion('${agent}', 'leaving', NULL, NULL, 30);
       UPDATE public.account_deletion_scheduled
          SET stripe_subscription_id = 'sub_own_353', prior_cancel_at_period_end = false
        WHERE user_id = '${agent}';`);

    // The owner still reads their own schedule (gdpr-deletion's status read).
    const [seen] = as(agent, `SELECT count(*) FROM public.account_deletion_scheduled WHERE user_id = '${agent}';`);
    if (seen !== '1') out.push(`the owner saw ${seen} rows of their own deletion schedule`);

    for (const [col, val] of [
      ['stripe_subscription_id', `'sub_victim_353'`],
      ['prior_cancel_at_period_end', 'true'],
      ['gdpr_request_id', `'${theirReq}'`],
      ['scheduled_for', `now()`],
      ['cancelled', 'true'],
    ]) {
      if (!refused(() => as(agent, `UPDATE public.account_deletion_scheduled SET ${col} = ${val} WHERE user_id = '${agent}';`)))
        out.push(`the owner could update account_deletion_scheduled.${col}`);
    }
    const [row] = q(`SELECT stripe_subscription_id || '|' || cancelled FROM public.account_deletion_scheduled WHERE user_id = '${agent}';`);
    if (row !== 'sub_own_353|false') out.push(`the schedule row changed to ${row}`);
    if (!refused(() => as(agent, `DELETE FROM public.account_deletion_scheduled WHERE user_id = '${agent}';`)))
      out.push('the owner could delete their deletion schedule directly');
    if (!refused(() => as(agent, `INSERT INTO public.account_deletion_scheduled (user_id, scheduled_for) VALUES ('${agent}', now());`)))
      out.push('the owner could insert a deletion schedule directly');

    // GDPR requests: no direct insert (e.g. one born 'completed'), no rewrite.
    if (
      !refused(() =>
        as(agent, `INSERT INTO public.gdpr_data_requests (user_id, request_type, status, file_url)
                   VALUES ('${agent}', 'export', 'completed', 'https://example.test/x');`)
      )
    )
      out.push('the owner could insert a gdpr_data_requests row directly');
    if (!refused(() => as(agent, `UPDATE public.gdpr_data_requests SET file_url = 'https://example.test/x' WHERE user_id = '${agent}';`)))
      out.push('the owner could update their gdpr_data_requests');
    const [ownReqs] = as(agent, `SELECT count(*) FROM public.gdpr_data_requests WHERE user_id = '${agent}';`);
    if (ownReqs !== '1') out.push(`the owner saw ${ownReqs} of their own GDPR requests, expected the 1 the system wrote`);

    // Cancelling still works the supported way, through the definer function.
    q(`SET request.jwt.claim.role = 'service_role'; SELECT public.cancel_account_deletion('${agent}', 'stayed');`);
    const [cancelled] = q(`SELECT cancelled FROM public.account_deletion_scheduled WHERE user_id = '${agent}';`);
    if (cancelled !== 't') out.push('cancel_account_deletion no longer cancels the schedule');

    for (const t of ['account_deletion_scheduled', 'gdpr_data_requests']) {
      if (!refused(() => q(`SET ROLE anon; UPDATE public.${t} SET user_id = user_id;`))) out.push(`anon could update ${t}`);
    }
    const [theirStatus] = q(`SELECT status FROM public.gdpr_data_requests WHERE id = '${theirReq}';`);
    if (theirStatus !== 'pending') out.push(`another user's GDPR request became ${theirStatus}`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.account_deletion_scheduled WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.gdpr_data_requests WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.profiles WHERE id IN ('${agent}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${agent}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-377 (US-366): api_keys are written by the api-keys edge function only.
//   Owner INSERT/UPDATE/DELETE policies let an agent mint a key with a hash
//   they chose (past the 10-key cap and the audit event), clear revoked_at on
//   a revoked key, widen its permissions or delete it. The browser now reads
//   its own keys and writes none.
// ---------------------------------------------------------------------------
check('api keys cannot be minted, un-revoked or deleted by their owner', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000377a01';
  const other = '00000000-dead-beef-0000-000000377a02';
  const key = '00000000-dead-beef-0000-000000377b01';
  const as = (sub, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${sub}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${agent}', 'us377a@example.test'), ('${other}', 'us377b@example.test')
       ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.api_keys (id, user_id, name, key_hash, key_prefix, is_active, revoked_at)
         VALUES ('${key}', '${agent}', 'revoked', 'hash_us377_revoked', 'ab_us377', false, now());`);

    // The owner still reads their own keys.
    const [seen] = as(agent, `SELECT count(*) FROM public.api_keys WHERE user_id = '${agent}';`);
    if (seen !== '1') out.push(`the owner saw ${seen} of their own api keys, expected 1`);
    const [theirs] = as(other, `SELECT count(*) FROM public.api_keys WHERE user_id = '${agent}';`);
    if (theirs !== '0') out.push(`another user saw ${theirs} of the agent's api keys`);

    if (
      !refused(() =>
        as(agent, `INSERT INTO public.api_keys (user_id, name, key_hash, key_prefix)
                   VALUES ('${agent}', 'chosen', 'hash_us377_chosen', 'ab_chose');`)
      )
    )
      out.push('the owner could insert an api key with a hash they chose');
    for (const [col, val] of [
      ['revoked_at', 'NULL'],
      ['is_active', 'true'],
      ['permissions', `'{"read": true, "write": true}'::jsonb`],
      ['expires_at', `now() + interval '10 years'`],
      ['key_hash', `'hash_us377_swapped'`],
    ]) {
      if (!refused(() => as(agent, `UPDATE public.api_keys SET ${col} = ${val} WHERE id = '${key}';`)))
        out.push(`the owner could update api_keys.${col}`);
    }
    if (!refused(() => as(agent, `DELETE FROM public.api_keys WHERE id = '${key}';`)))
      out.push('the owner could delete an api key');
    if (!refused(() => q(`SET ROLE anon; UPDATE public.api_keys SET revoked_at = NULL;`)))
      out.push('anon could update api_keys');

    const [row] = q(
      `SELECT (revoked_at IS NOT NULL) || '|' || is_active || '|' || key_hash FROM public.api_keys WHERE id = '${key}';`
    );
    if (row !== 'true|false|hash_us377_revoked') out.push(`the revoked key changed to ${row}`);
    const [minted] = q(`SELECT count(*) FROM public.api_keys WHERE user_id = '${agent}';`);
    if (minted !== '1') out.push(`the agent ended with ${minted} api keys, expected 1`);

    // The service role (the edge function) still creates and revokes keys.
    q(`SET ROLE service_role;
       INSERT INTO public.api_keys (user_id, name, key_hash, key_prefix)
         VALUES ('${agent}', 'via function', 'hash_us377_fn', 'ab_fn377');
       UPDATE public.api_keys SET revoked_at = now(), is_active = false WHERE key_hash = 'hash_us377_fn';`);
    const [fnRow] = q(`SELECT is_active FROM public.api_keys WHERE key_hash = 'hash_us377_fn';`);
    if (fnRow !== 'f') out.push('the service role could not create and revoke an api key');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.api_keys WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.profiles WHERE id IN ('${agent}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${agent}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-499 (US-384): a revoked api key is never is_active. Keys revoked before
//   US-377 had revoked_at set and is_active = true; the partial indexes, the
//   GDPR export and any single-column reader disagreed with revocation.
// ---------------------------------------------------------------------------
check('a revoked api key is never is_active', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000499a01';
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  try {
    const [bad] = q(
      `SELECT count(*) FROM public.api_keys WHERE revoked_at IS NOT NULL AND is_active IS TRUE;`
    );
    if (bad !== '0') out.push(`${bad} api_keys rows have revoked_at set and is_active = true`);

    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'us499@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.api_keys (user_id, name, key_hash, key_prefix)
         VALUES ('${agent}', 'us499', 'hash_us499', 'ab_us499');`);

    // Even the service role cannot revoke a key and leave it active.
    if (
      !refused(() =>
        q(`SET ROLE service_role;
           UPDATE public.api_keys SET revoked_at = now() WHERE key_hash = 'hash_us499';`)
      )
    )
      out.push('a key could be revoked while is_active stayed true');
    if (
      !refused(() =>
        q(`SET ROLE service_role;
           INSERT INTO public.api_keys (user_id, name, key_hash, key_prefix, revoked_at)
             VALUES ('${agent}', 'us499b', 'hash_us499b', 'ab_us49b', now());`)
      )
    )
      out.push('a key could be inserted revoked but active');

    // The api-keys function's revoke (both columns) still works.
    q(`SET ROLE service_role;
       UPDATE public.api_keys SET revoked_at = now(), is_active = false WHERE key_hash = 'hash_us499';`);
    const [row] = q(
      `SELECT (revoked_at IS NOT NULL) || '|' || is_active FROM public.api_keys WHERE key_hash = 'hash_us499';`
    );
    if (row !== 'true|false') out.push(`the function's revoke left the key as ${row}`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.api_keys WHERE user_id = '${agent}';
         DELETE FROM public.profiles WHERE id = '${agent}';
         DELETE FROM auth.users WHERE id = '${agent}';`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-413 (US-367): user_mfa_settings and user_sessions are written by edge
//   functions only. With an aal1 JWT (a password is enough) the owner UPDATE
//   policies let anyone switch a legacy second factor off, plant backup codes,
//   reset the TOTP lockout, or un-revoke a session. The browser also no longer
//   reads totp_secret, backup_codes or session_token_hash.
// ---------------------------------------------------------------------------
check('MFA settings and sessions cannot be written by their owner, and their secrets are not browser-readable', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000413a01';
  const other = '00000000-dead-beef-0000-000000413a02';
  const sess = '00000000-dead-beef-0000-000000413b01';
  const as = (sub, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${sub}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${agent}', 'us413a@example.test'), ('${other}', 'us413b@example.test')
       ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.user_mfa_settings (user_id, mfa_enabled, mfa_method, totp_secret, backup_codes, verified_at, failed_attempts, locked_until)
         VALUES ('${agent}', true, 'totp', 'enc:v1:us413', ARRAY['h1','h2'], now(), 5, now() + interval '15 minutes');
       INSERT INTO public.user_sessions (id, user_id, session_token_hash, expires_at, revoked, revoked_at, ip_address)
         VALUES ('${sess}', '${agent}', 'hash_us413', now() + interval '1 day', true, now(), '203.0.113.7');`);

    // The reads the browser actually makes still work for the owner only.
    const [mfa] = as(agent, `SELECT mfa_enabled || '|' || (verified_at IS NOT NULL) FROM public.user_mfa_settings WHERE user_id = '${agent}';`);
    if (mfa !== 'true|true') out.push(`the owner read mfa_enabled/verified_at as ${mfa}`);
    const [theirs] = as(other, `SELECT count(*) FROM public.user_mfa_settings WHERE user_id = '${agent}';`);
    if (theirs !== '0') out.push(`another user saw ${theirs} of the agent's MFA rows`);
    const [sessions] = as(agent, `SELECT count(*) FROM public.user_sessions WHERE user_id = '${agent}';`);
    if (sessions !== '1') out.push(`the owner saw ${sessions} of their own sessions, expected 1`);

    for (const col of ['totp_secret', 'backup_codes', 'phone_number', 'failed_attempts', 'locked_until']) {
      if (!refused(() => as(agent, `SELECT ${col} FROM public.user_mfa_settings WHERE user_id = '${agent}';`)))
        out.push(`the owner could select user_mfa_settings.${col}`);
    }
    if (!refused(() => as(agent, `SELECT * FROM public.user_mfa_settings;`)))
      out.push('the owner could select * from user_mfa_settings');
    if (!refused(() => as(agent, `SELECT session_token_hash FROM public.user_sessions;`)))
      out.push('the owner could select user_sessions.session_token_hash');

    for (const [col, val] of [
      ['mfa_enabled', 'false'],
      ['backup_codes', `ARRAY['chosen']`],
      ['failed_attempts', '0'],
      ['locked_until', 'NULL'],
      ['totp_secret', `'enc:v1:chosen'`],
    ]) {
      if (!refused(() => as(agent, `UPDATE public.user_mfa_settings SET ${col} = ${val} WHERE user_id = '${agent}';`)))
        out.push(`the owner could update user_mfa_settings.${col}`);
    }
    if (!refused(() => as(agent, `DELETE FROM public.user_mfa_settings WHERE user_id = '${agent}';`)))
      out.push('the owner could delete their MFA row');
    if (
      !refused(() =>
        as(other, `INSERT INTO public.user_mfa_settings (user_id, mfa_enabled, verified_at) VALUES ('${other}', true, now());`)
      )
    )
      out.push('a user could insert their own MFA row');

    for (const [col, val] of [
      ['revoked', 'false'],
      ['revoked_at', 'NULL'],
      ['ip_address', `'198.51.100.1'`],
      ['expires_at', `now() + interval '10 years'`],
    ]) {
      if (!refused(() => as(agent, `UPDATE public.user_sessions SET ${col} = ${val} WHERE id = '${sess}';`)))
        out.push(`the owner could update user_sessions.${col}`);
    }
    if (!refused(() => as(agent, `DELETE FROM public.user_sessions WHERE id = '${sess}';`)))
      out.push('the owner could delete a session row');
    if (
      !refused(() =>
        as(agent, `INSERT INTO public.user_sessions (user_id, session_token_hash, expires_at) VALUES ('${agent}', 'x', now() + interval '1 day');`)
      )
    )
      out.push('the owner could insert a session row');
    if (!refused(() => q(`SET ROLE anon; UPDATE public.user_mfa_settings SET mfa_enabled = false;`)))
      out.push('anon could update user_mfa_settings');

    const [mfaRow] = q(
      `SELECT mfa_enabled || '|' || failed_attempts || '|' || array_to_string(backup_codes, ',') FROM public.user_mfa_settings WHERE user_id = '${agent}';`
    );
    if (mfaRow !== 'true|5|h1,h2') out.push(`the MFA row changed to ${mfaRow}`);
    const [sessRow] = q(`SELECT revoked || '|' || host(ip_address) FROM public.user_sessions WHERE id = '${sess}';`);
    if (sessRow !== 'true|203.0.113.7') out.push(`the revoked session changed to ${sessRow}`);

    // The service role (the edge functions) still writes both tables.
    q(`SET ROLE service_role;
       UPDATE public.user_mfa_settings SET failed_attempts = 0, locked_until = NULL WHERE user_id = '${agent}';
       INSERT INTO public.user_sessions (user_id, session_token_hash, expires_at)
         VALUES ('${agent}', 'hash_us413_fn', now() + interval '1 day');
       UPDATE public.user_sessions SET revoked = true, revoked_at = now() WHERE session_token_hash = 'hash_us413_fn';`);
    const [fnRow] = q(`SELECT revoked FROM public.user_sessions WHERE session_token_hash = 'hash_us413_fn';`);
    if (fnRow !== 't') out.push('the service role could not record and revoke a session');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.user_sessions WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.user_mfa_settings WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.profiles WHERE id IN ('${agent}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${agent}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('an assignee works a lead but cannot take it or hand it away', () => {
  const out = [];
  const owner = '00000000-dead-beef-0000-000000236b01';
  const mate = '00000000-dead-beef-0000-000000236b02';
  const third = '00000000-dead-beef-0000-000000236b03';
  const lead = '00000000-dead-beef-0000-000000236b04';
  const team = '00000000-dead-beef-0000-000000236b05';
  const as = (sub, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${sub}'; ${sql}`);
  const row = () => q(`SELECT user_id || '|' || coalesce(assigned_to::text, '-') FROM public.leads WHERE id = '${lead}';`)[0];
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${owner}', 'take-owner@example.test'), ('${mate}', 'take-mate@example.test'), ('${third}', 'take-third@example.test')
         ON CONFLICT (id) DO NOTHING;
       -- Both are accepted teammates of the owner: since US-497 a lead can only
       -- be handed to one (guard_lead_assignee), so the owner's reassignment to
       -- third below needs third on the owner's team.
       INSERT INTO public.teams (id, owner_id, name) VALUES ('${team}', '${owner}', 'Take Check Team');
       INSERT INTO public.team_members (team_id, user_id, email, role, accepted_at) VALUES
         ('${team}', '${mate}', 'take-mate@example.test', 'member', now()),
         ('${team}', '${third}', 'take-third@example.test', 'member', now());
       INSERT INTO public.leads (id, user_id, assigned_to, lead_type, name, encrypted_email)
         VALUES ('${lead}', '${owner}', '${mate}', 'buyer', 'Assigned Lead', 'enc');`);

    // The exploit: the assignee re-owns the lead.
    try {
      as(mate, `UPDATE public.leads SET user_id = '${mate}' WHERE id = '${lead}';`);
    } catch {
      /* refused is the fix */
    }
    if (row() !== `${owner}|${mate}`) out.push(`an assignee re-owned the lead (now ${row()})`);

    // Nor can the assignee give it to someone outside the owner's say.
    try {
      as(mate, `UPDATE public.leads SET assigned_to = '${third}' WHERE id = '${lead}';`);
    } catch {
      /* refused is the fix */
    }
    if (row() !== `${owner}|${mate}`) out.push(`an assignee reassigned the lead (now ${row()})`);

    // The assignee still works it.
    if (refused(() => as(mate, `UPDATE public.leads SET status = 'contacted' WHERE id = '${lead}';`)))
      out.push("an assignee could not update the status of a lead assigned to them");
    // The owner still reassigns it, and a stranger cannot touch it.
    if (refused(() => as(owner, `UPDATE public.leads SET assigned_to = '${third}' WHERE id = '${lead}';`)))
      out.push('the owner could not reassign their own lead');
    if (row() !== `${owner}|${third}`) out.push(`the owner's reassignment did not land (now ${row()})`);
    as(mate, `UPDATE public.leads SET status = 'lost' WHERE id = '${lead}';`);
    const [status] = q(`SELECT status FROM public.leads WHERE id = '${lead}';`);
    if (status !== 'contacted') out.push(`a former assignee still changed the lead's status to ${status}`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.notifications WHERE user_id IN ('${owner}', '${mate}', '${third}');
         DELETE FROM public.leads WHERE id = '${lead}';
         DELETE FROM public.team_members WHERE team_id = '${team}';
         DELETE FROM public.teams WHERE id = '${team}';
         DELETE FROM public.profiles WHERE id IN ('${owner}', '${mate}', '${third}');
         DELETE FROM auth.users WHERE id IN ('${owner}', '${mate}', '${third}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// US-326 (US-314): the assignee could read and update a routed lead but every
// note, call, email, follow-up and meeting they recorded was refused, because
// the log_lead_* RPCs and the lead_activities INSERT policy checked the owner
// only. The assignee must be able to record work, under their own name; a
// former assignee and a stranger must not.
check('an assignee can log calls, emails, notes and follow-ups on a routed lead', () => {
  const out = [];
  const owner = '00000000-dead-beef-0000-000000326a01';
  const mate = '00000000-dead-beef-0000-000000326a02';
  const third = '00000000-dead-beef-0000-000000326a03';
  const lead = '00000000-dead-beef-0000-000000326a04';
  const as = (sub, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${sub}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  const task = (sub, author) =>
    `INSERT INTO public.lead_activities (lead_id, user_id, activity_type, title, task_due_date)
       VALUES ('${lead}', '${author ?? sub}', 'task', 'Call back', now() + interval '1 day');`;
  try {
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${owner}', 'log-owner@example.test'), ('${mate}', 'log-mate@example.test'), ('${third}', 'log-third@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.leads (id, user_id, assigned_to, lead_type, name, encrypted_email)
         VALUES ('${lead}', '${owner}', '${mate}', 'buyer', 'Routed Log Lead', 'enc');`);

    if (refused(() => as(mate, `SELECT public.log_lead_call('${lead}', 'connected', 90, 'Talked budget');`)))
      out.push('an assignee could not log a call on a lead assigned to them');
    if (refused(() => as(mate, `SELECT public.log_lead_email('${lead}', 'Hi', 'lead@example.test', 'body');`)))
      out.push('an assignee could not log an email on a lead assigned to them');
    if (refused(() => as(mate, `SELECT public.log_lead_activity('${lead}', 'note', 'Prefers texts', 'Note added');`)))
      out.push('an assignee could not add a note to a lead assigned to them');
    if (refused(() => as(mate, task(mate))))
      out.push('an assignee could not add a follow-up to a lead assigned to them');

    const [authors] = q(`SELECT string_agg(DISTINCT user_id::text, ',') FROM public.lead_activities
                           WHERE lead_id = '${lead}' AND activity_type IN ('call', 'email', 'note', 'task');`);
    if (authors && authors !== mate) out.push(`the assignee's activity was attributed to ${authors}, not to them`);
    const [contacted] = q(`SELECT (contacted_at IS NOT NULL)::text FROM public.leads WHERE id = '${lead}';`);
    if (contacted !== 'true') out.push("an assignee's logged call did not set leads.contacted_at");

    // The assignee cannot write a row in the owner's name.
    if (!refused(() => as(mate, task(mate, owner))))
      out.push("an assignee inserted an activity attributed to the lead's owner");
    // A stranger cannot log anything.
    if (!refused(() => as(third, `SELECT public.log_lead_call('${lead}', 'connected', 10, 'x');`)))
      out.push('a user with no claim on the lead logged a call on it');
    if (!refused(() => as(third, task(third))))
      out.push('a user with no claim on the lead added a follow-up to it');
    // The owner still can; and once reassigned, the former assignee cannot.
    if (refused(() => as(owner, `SELECT public.log_lead_activity('${lead}', 'note', 'Owner note', 'Note added');`)))
      out.push('the owner could not add a note to their own lead');
    q(`UPDATE public.leads SET assigned_to = '${third}' WHERE id = '${lead}';`);
    if (!refused(() => as(mate, `SELECT public.log_lead_call('${lead}', 'connected', 10, 'x');`)))
      out.push('a former assignee still logged a call on the lead');
    if (!refused(() => as(mate, task(mate))))
      out.push('a former assignee still added a follow-up to the lead');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.notifications WHERE user_id IN ('${owner}', '${mate}', '${third}');
         DELETE FROM public.leads WHERE id = '${lead}';
         DELETE FROM public.profiles WHERE id IN ('${owner}', '${mate}', '${third}');
         DELETE FROM auth.users WHERE id IN ('${owner}', '${mate}', '${third}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// US-373 (US-336): the Log meeting form inserted into lead_activities
// directly, so a meeting never set leads.contacted_at and the lead stayed
// "never contacted". log_lead_meeting must set it once, keep the meeting
// details, write the row under the caller, and refuse an unknown type and a
// user with no claim on the lead.
check('log_lead_meeting records the meeting and first contact', () => {
  const out = [];
  const owner = '00000000-dead-beef-0000-000000373a01';
  const mate = '00000000-dead-beef-0000-000000373a02';
  const third = '00000000-dead-beef-0000-000000373a03';
  const lead = '00000000-dead-beef-0000-000000373a04';
  const as = (sub, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${sub}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  const contactedAt = () =>
    q(`SELECT coalesce(contacted_at::text, '') FROM public.leads WHERE id = '${lead}';`)[0] ?? '';
  try {
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${owner}', 'meet-owner@example.test'), ('${mate}', 'meet-mate@example.test'), ('${third}', 'meet-third@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.leads (id, user_id, assigned_to, lead_type, name, encrypted_email)
         VALUES ('${lead}', '${owner}', '${mate}', 'buyer', 'Meeting Lead', 'enc');`);

    if (!refused(() => as(owner, `SELECT public.log_lead_meeting('${lead}', 'lunch');`)))
      out.push('log_lead_meeting accepted an unknown meeting type');
    if (!refused(() => as(third, `SELECT public.log_lead_meeting('${lead}', 'video');`)))
      out.push('a user with no claim on the lead logged a meeting on it');
    if (contactedAt()) out.push('a refused meeting set leads.contacted_at');

    if (refused(() => as(mate, `SELECT public.log_lead_meeting('${lead}', 'in_person', '12 Oak St', now() - interval '1 hour', 'Walked the house');`)))
      out.push('an assignee could not log a meeting on a lead assigned to them');
    const first = contactedAt();
    if (!first) out.push('log_lead_meeting did not set leads.contacted_at');

    const [row] = q(`SELECT concat_ws('|', user_id, meeting_type, meeting_location, (meeting_scheduled_at IS NOT NULL)::text, content)
                       FROM public.lead_activities WHERE lead_id = '${lead}' AND activity_type = 'meeting';`);
    if (row !== `${mate}|in_person|12 Oak St|true|Walked the house`)
      out.push(`log_lead_meeting wrote an unexpected row: ${row ?? 'none'}`);

    if (refused(() => as(owner, `SELECT public.log_lead_meeting('${lead}', 'phone');`)))
      out.push('the owner could not log a meeting on their own lead');
    if (first && contactedAt() !== first) out.push('a later meeting moved leads.contacted_at');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.notifications WHERE user_id IN ('${owner}', '${mate}', '${third}');
         DELETE FROM public.leads WHERE id = '${lead}';
         DELETE FROM public.profiles WHERE id IN ('${owner}', '${mate}', '${third}');
         DELETE FROM auth.users WHERE id IN ('${owner}', '${mate}', '${third}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// US-349 (US-335, US-313): status_change and form_submission rows are the
// system's record of what happened to a lead. The owner could forge one
// through log_lead_activity or a direct insert, delete the real ones (they
// carry the owner's user_id), and rewrite any row on the lead through the
// UPDATE policy. Only the SECURITY DEFINER triggers may write them now, and the
// browser may update nothing but task_completed_at on a follow-up.
check("a lead's system timeline rows cannot be forged, rewritten or deleted", () => {
  const out = [];
  const owner = '00000000-dead-beef-0000-000000349a01';
  const mate = '00000000-dead-beef-0000-000000349a02';
  const lead = '00000000-dead-beef-0000-000000349a03';
  const as = (sub, sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${sub}'; ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  const count = (type) =>
    q(`SELECT count(*) FROM public.lead_activities WHERE lead_id = '${lead}' AND activity_type = '${type}';`)[0];
  try {
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${owner}', 'tl-owner@example.test'), ('${mate}', 'tl-mate@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.leads (id, user_id, assigned_to, lead_type, name, encrypted_email, status)
         VALUES ('${lead}', '${owner}', '${mate}', 'buyer', 'Timeline Lead', 'enc', 'new');`);
    // The triggers still write as definer when the owner changes the status.
    as(owner, `UPDATE public.leads SET status = 'contacted' WHERE id = '${lead}';`);
    if (count('form_submission') !== '1') out.push('auto_log_lead_creation no longer logged the lead');
    if (count('status_change') !== '1') out.push("the owner's status change was not logged by the trigger");

    // Forgery, by RPC and by direct insert, for the owner and the assignee.
    for (const who of [owner, mate]) {
      for (const type of ['status_change', 'form_submission']) {
        if (!refused(() => as(who, `SELECT public.log_lead_activity('${lead}', '${type}', 'x', 'Forged');`)))
          out.push(`log_lead_activity accepted a forged ${type}`);
        if (
          !refused(() =>
            as(who, `INSERT INTO public.lead_activities (lead_id, user_id, activity_type, title)
                       VALUES ('${lead}', '${who}', '${type}', 'Forged');`)
          )
        )
          out.push(`a direct insert of a forged ${type} was accepted`);
      }
    }
    if (count('status_change') !== '1' || count('form_submission') !== '1')
      out.push('a forged system row reached the timeline');

    // The owner cannot delete or rewrite the system rows.
    as(owner, `DELETE FROM public.lead_activities WHERE lead_id = '${lead}' AND activity_type IN ('status_change', 'form_submission');`);
    if (count('status_change') !== '1' || count('form_submission') !== '1')
      out.push('the owner deleted a system timeline row');
    for (const [col, val] of [
      ['new_status', `'won'`],
      ['activity_type', `'note'`],
      ['user_id', `'${mate}'`],
      ['content', `'rewritten'`],
    ]) {
      if (!refused(() => as(owner, `UPDATE public.lead_activities SET ${col} = ${val} WHERE lead_id = '${lead}';`)))
        out.push(`the owner could update lead_activities.${col}`);
    }

    // What the dashboard does still works: notes, a follow-up the assignee
    // completes, and deleting your own note.
    if (refused(() => as(owner, `SELECT public.log_lead_activity('${lead}', 'note', 'Real note', 'Note added');`)))
      out.push('the owner could not add a note');
    if (
      refused(() =>
        as(owner, `INSERT INTO public.lead_activities (lead_id, user_id, activity_type, title, task_due_date)
                     VALUES ('${lead}', '${owner}', 'task', 'Call back', now() + interval '1 day');`)
      )
    )
      out.push('the owner could not add a follow-up');
    if (
      refused(() =>
        as(mate, `UPDATE public.lead_activities SET task_completed_at = now()
                    WHERE lead_id = '${lead}' AND activity_type = 'task' RETURNING id;`)
      )
    )
      out.push('the assignee could not complete a follow-up on the lead');
    const [done] = q(`SELECT count(*) FROM public.lead_activities
                        WHERE lead_id = '${lead}' AND activity_type = 'task' AND task_completed_at IS NOT NULL;`);
    if (done !== '1') out.push('completing the follow-up did not set task_completed_at');
    as(mate, `UPDATE public.lead_activities SET task_completed_at = now() WHERE lead_id = '${lead}' AND activity_type = 'status_change';`);
    const [stamped] = q(`SELECT count(*) FROM public.lead_activities
                           WHERE lead_id = '${lead}' AND activity_type = 'status_change' AND task_completed_at IS NOT NULL;`);
    if (stamped !== '0') out.push('a system row was updated through the follow-up policy');
    as(owner, `DELETE FROM public.lead_activities WHERE lead_id = '${lead}' AND activity_type = 'note';`);
    if (count('note') !== '0') out.push('the owner could not delete their own note');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM public.notifications WHERE user_id IN ('${owner}', '${mate}');
         DELETE FROM public.leads WHERE id = '${lead}';
         DELETE FROM public.profiles WHERE id IN ('${owner}', '${mate}');
         DELETE FROM auth.users WHERE id IN ('${owner}', '${mate}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

check('reviews reach testimonials only through submit-review (service role)', () => {
  const out = [];
  const agent = '00000000-dead-beef-0000-000000236c01';
  const other = '00000000-dead-beef-0000-000000236c02';
  const insert = (who) => `INSERT INTO public.testimonials (user_id, client_name, review, rating, is_published)
                             VALUES ('${agent}', '${who}', 'Great agent', 5, false);`;
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${agent}', 'reviews@example.test'), ('${other}', 'reviews2@example.test')
         ON CONFLICT (id) DO NOTHING;
       UPDATE public.profiles SET is_published = true WHERE id = '${agent}';`);
    if (!refused(() => q(`SET ROLE anon; ${insert('Anon')}`)))
      out.push('a visitor inserted a testimonial directly, bypassing submit-review');
    if (!refused(() => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${other}'; ${insert('Other')}`)))
      out.push("a signed-in user inserted a testimonial on another agent's profile");
    // Clear anything that got through, so the plan's testimonial limit does not
    // decide the legitimate inserts below.
    q(`DELETE FROM public.testimonials WHERE user_id = '${agent}';`);
    if (refused(() => q(`SET ROLE service_role; ${insert('Edge')}`)))
      out.push('submit-review (service role) could not insert a testimonial');
    if (refused(() => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${agent}'; ${insert('Own')}`)))
      out.push('an agent could not add a testimonial to their own profile');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.testimonials WHERE user_id IN ('${agent}', '${other}');
         DELETE FROM public.profiles WHERE id IN ('${agent}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${agent}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 8c. A signed-in user must not read another agent's private profile columns
//     or plan (US-235). US-073 revoked table-wide SELECT on profiles from anon
//     and re-granted the public columns, but left authenticated with it — and
//     "Published profiles are publicly readable" reaches authenticated too, so
//     any free signup could read every published agent's zapier_webhook_url,
//     notification_preferences and referred_by, and call get_user_plan() with
//     anyone's id. Column grants are not row-aware, so the owner's own private
//     columns now come through get_own_profile().
// ---------------------------------------------------------------------------
check("a signed-in user cannot read another agent's private profile columns or plan", () => {
  const out = [];
  const owner = '00000000-dead-beef-0000-000000023501';
  const other = '00000000-dead-beef-0000-000000023502';
  const admin = '00000000-dead-beef-0000-000000023503';
  const as = (role, sub, sql) =>
    q(`SET ROLE ${role}; ${sub ? `SET request.jwt.claim.sub = '${sub}';` : ''} ${sql}`);
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  const PRIVATE = ['zapier_webhook_url', 'notification_preferences', 'referred_by', 'signup_source',
    'custom_domain', 'custom_css', 'onboarding_completed_at', 'view_count', 'lead_count', 'link_click_count'];
  try {
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${owner}', 'us235owner@example.test'), ('${other}', 'us235other@example.test'),
         ('${admin}', 'us235admin@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.profiles (id, username) VALUES
         ('${owner}', 'us235owner'), ('${other}', 'us235other'), ('${admin}', 'us235admin')
         ON CONFLICT (id) DO NOTHING;
       UPDATE public.profiles SET is_published = true, zapier_webhook_url = 'https://hooks.zapier.com/x',
         notification_preferences = '{"leads":"instant"}', referred_by = 'someone' WHERE id = '${owner}';
       INSERT INTO public.user_roles (user_id, role) VALUES ('${admin}', 'admin') ON CONFLICT DO NOTHING;`);

    // Another signed-in user: the published row is visible, its private columns are not.
    for (const col of PRIVATE) {
      if (!refused(() => as('authenticated', other, `SELECT ${col} FROM public.profiles WHERE id = '${owner}';`)))
        out.push(`authenticated could select another profile's ${col}`);
    }
    if (!refused(() => as('authenticated', other, `SELECT * FROM public.profiles WHERE id = '${owner}';`)))
      out.push('authenticated could select * from another profile');
    const [username] = as('authenticated', other, `SELECT username FROM public.profiles WHERE id = '${owner}';`);
    if (username !== 'us235owner') out.push('authenticated lost the public columns of a published profile');
    if (!refused(() => as('authenticated', other, `SELECT public.get_user_plan('${owner}');`)))
      out.push("authenticated could read another agent's plan through get_user_plan");
    if (!refused(() => as('anon', null, `SELECT public.get_user_plan('${owner}');`)))
      out.push("anon could read an agent's plan through get_user_plan");

    // The owner still reads and writes their whole row, and their own plan.
    const [own] = as(
      'authenticated',
      owner,
      `SELECT zapier_webhook_url || '|' || (notification_preferences ->> 'leads') FROM public.get_own_profile();`
    );
    if (own !== 'https://hooks.zapier.com/x|instant') out.push(`get_own_profile returned "${own}" to the owner`);
    const [none] = as('authenticated', other, `SELECT count(*) FROM public.get_own_profile() WHERE id = '${owner}';`);
    if (none !== '0') out.push("get_own_profile returned someone else's row");
    if (
      refused(() =>
        as('authenticated', owner, `UPDATE public.profiles SET bio = 'x', notification_preferences = '{}' WHERE id = '${owner}';`)
      )
    )
      out.push('the owner could not update their own profile');
    if (refused(() => as('authenticated', owner, `SELECT public.get_user_plan('${owner}');`)))
      out.push('the owner was refused their own plan');

    // Admins and the service role still read any plan, and a public page still
    // learns whether to show the badge: profile_shows_branding asks for the
    // plan of a profile that is not the visitor's.
    if (refused(() => as('authenticated', admin, `SELECT public.get_user_plan('${owner}');`)))
      out.push("an admin was refused another agent's plan");
    if (
      refused(() =>
        q(`SET request.jwt.claim.role = 'service_role'; SET ROLE service_role; SELECT public.get_user_plan('${owner}');`)
      )
    )
      out.push("the service role was refused an agent's plan");
    if (refused(() => as('anon', null, `SELECT public.profile_shows_branding('${owner}');`)))
      out.push('a visitor could no longer ask profile_shows_branding');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.user_roles WHERE user_id IN ('${owner}', '${other}', '${admin}');
         DELETE FROM public.profiles WHERE id IN ('${owner}', '${other}', '${admin}');
         DELETE FROM auth.users WHERE id IN ('${owner}', '${other}', '${admin}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 8d. Custom CSS reaches a published page on a plan that has it, and nowhere
//     else (US-514). The column stays private; public_profile_custom_css is the
//     visitor's only read, and the trigger keeps a free agent from setting it.
// ---------------------------------------------------------------------------
check('custom CSS is served only for published, entitled pages and only entitled owners can set it', () => {
  const out = [];
  const paid = '00000000-dead-beef-0000-000000051401';
  const free = '00000000-dead-beef-0000-000000051402';
  const as = (role, sub, sql) =>
    q(`SET ROLE ${role}; ${sub ? `SET request.jwt.claim.sub = '${sub}';` : ''} ${sql}`);
  const attempt = (fn) => {
    try {
      fn();
      return 'ok';
    } catch (e) {
      return String(e.stderr || e.message);
    }
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES
         ('${paid}', 'us514paid@example.test'), ('${free}', 'us514free@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.profiles (id, username, is_published) VALUES
         ('${paid}', 'us514paid', true), ('${free}', 'us514free', true)
         ON CONFLICT (id) DO UPDATE SET is_published = true;
       DELETE FROM public.user_subscriptions WHERE user_id IN ('${paid}', '${free}');
       INSERT INTO public.user_subscriptions (user_id, plan_id, status, current_period_end)
         SELECT '${paid}', id, 'active', now() + interval '20 days'
         FROM public.subscription_plans WHERE name = 'starter';`);

    const setPaid = attempt(() =>
      as('authenticated', paid, `UPDATE public.profiles SET custom_css = 'h1 { color: red }' WHERE id = '${paid}';`)
    );
    if (setPaid !== 'ok') out.push(`a starter agent could not save custom CSS: ${setPaid.split('\n')[0]}`);

    const setFree = attempt(() =>
      as('authenticated', free, `UPDATE public.profiles SET custom_css = 'h1 { color: red }' WHERE id = '${free}';`)
    );
    if (!setFree.includes('Custom CSS is part of the paid plans'))
      out.push('a free agent could save custom CSS');
    if (attempt(() => as('authenticated', free, `UPDATE public.profiles SET custom_css = '' WHERE id = '${free}';`)) !== 'ok')
      out.push('a free agent could not clear custom CSS');

    const tooLong = attempt(() =>
      as('authenticated', paid, `UPDATE public.profiles SET custom_css = repeat('a', 10001) WHERE id = '${paid}';`)
    );
    if (!tooLong.includes('limited to 10,000')) out.push('custom CSS over 10,000 characters was accepted');

    const [served] = as('anon', null, `SELECT coalesce(public.public_profile_custom_css('${paid}'), '<null>');`);
    if (served !== 'h1 { color: red }') out.push(`a visitor got "${served}" for a published starter page`);

    const [inPage] = as('anon', null, `SELECT coalesce(public.get_public_profile_page('us514paid') ->> 'customCss', '<null>');`);
    if (inPage !== 'h1 { color: red }') out.push(`get_public_profile_page returned customCss "${inPage}"`);

    // Stored CSS on a free plan (a downgrade) is not served.
    q(`UPDATE public.profiles SET custom_css = 'p { color: blue }' WHERE id = '${free}';`);
    const [freeServed] = as('anon', null, `SELECT coalesce(public.public_profile_custom_css('${free}'), '<null>');`);
    if (freeServed !== '<null>') out.push('custom CSS was served for an agent whose plan lacks customThemes');

    // Unpublished: not for visitors, still for the owner's preview.
    q(`UPDATE public.profiles SET is_published = false WHERE id = '${paid}';`);
    const [hidden] = as('anon', null, `SELECT coalesce(public.public_profile_custom_css('${paid}'), '<null>');`);
    if (hidden !== '<null>') out.push('custom CSS was served for an unpublished page');
    const [preview] = as('authenticated', paid, `SELECT coalesce(public.public_profile_custom_css('${paid}'), '<null>');`);
    if (preview !== 'h1 { color: red }') out.push("the owner's preview did not get their custom CSS");

    // The column itself stays private.
    if (attempt(() => as('anon', null, `SELECT custom_css FROM public.profiles WHERE id = '${free}';`)) === 'ok')
      out.push('anon could select profiles.custom_css directly');
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.user_subscriptions WHERE user_id IN ('${paid}', '${free}');
         DELETE FROM public.profiles WHERE id IN ('${paid}', '${free}');
         DELETE FROM auth.users WHERE id IN ('${paid}', '${free}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 9. Every column named in a .select('...') list must exist on the target table.
//    Check 4 above proves the TABLE exists; nothing proved the COLUMNS did, and
//    that gap is what shipped US-070 and US-083. Five edge functions selected
//    `profiles.email`, a column that has never existed — PostgREST rejects the
//    whole query for one unknown column, and because every one of those call
//    sites destructured the result without an error branch, the value came back
//    undefined and the path silently did nothing. That cost agent lead
//    notifications, Zapier webhook deliveries, contact-form alerts and Stripe
//    dunning email, all returning HTTP 200. generate-sitemap lost every article
//    and every listing the same way.
//
//    tsc catches this in src/ when types.ts is in sync, but it does not run over
//    supabase/functions/ (Deno, and CI's deno check does not know the schema),
//    and the tsc baseline is not blocking. This check covers both trees.
// ---------------------------------------------------------------------------
const columnsByTable = new Map();
for (const row of q(`
  SELECT table_name || '|' || string_agg(column_name, ',')
  FROM information_schema.columns
  WHERE table_schema = 'public'
  GROUP BY table_name;
`)) {
  const [t, cols] = row.split('|');
  columnsByTable.set(t, new Set(cols.split(',')));
}

/**
 * PostgREST select lists carry more than bare column names: embedded resources
 * `profiles(username)` / `profiles!inner(...)`, aliases `alias:column`, JSON
 * paths `col->>key`, casts `col::text` and aggregates `count(...)`. Strip all of
 * that and return the plain top-level column names.
 */
function selectedColumns(list) {
  if (list.includes('*')) return [];
  const withoutEmbeds = list.replace(/[a-z0-9_]+\s*(?:!\s*[a-z]+)?\s*\([^()]*\)/gi, '');
  return withoutEmbeds
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => c.replace(/^[a-z0-9_]+\s*:\s*/i, ''))
    .map((c) => c.split(/->>?|::/)[0].trim())
    .filter((c) => c && c !== '*' && /^[a-z0-9_]+$/.test(c));
}

check('every column referenced in a .select() exists', () => {
  const out = [];
  for (const file of sourceFiles(['src', 'supabase/functions'])) {
    if (file.endsWith('src/integrations/supabase/types.ts')) continue;
    const text = stripComments(readFileSync(file, 'utf8')).replace(
      /storage\s*\.\s*from\([^)]*\)/g,
      ''
    );
    // `.from('t')` followed by `.select('...')`, allowing whitespace/newlines
    // and template literals between them.
    for (const m of text.matchAll(
      /\.from\(\s*['"]([a-z0-9_]+)['"]\s*\)\s*\.select\(\s*[`'"]([^`'"]*)[`'"]/g
    )) {
      const [, table, list] = m;
      const cols = columnsByTable.get(table);
      if (!cols) continue; // check 4 owns unknown tables
      for (const col of selectedColumns(list)) {
        if (cols.has(col)) continue;
        out.push(`${table}.${col} <- ${file.replace(ROOT + '/', '')}`);
      }
    }
  }
  return [...new Set(out)].sort();
});

// ---------------------------------------------------------------------------
// 9b. US-729: the waiting two-step sign-in rules cover every table of clients'
//     details.
//
//     supabase/migrations/pending/20260901000002 is not applied, so nothing else
//     here looks at it. It named two kinds of table while clients, deals and
//     client email were added beside it, and the policies it replaced had since
//     been renamed, so it would have enforced nothing. It is applied here inside
//     a transaction that is rolled back.
//
//     A table counts when an agent can read it and it names, reaches or belongs
//     to a person: a column below, or a foreign key to a table that counts. One
//     that should stay readable goes in NOT_CLIENT_DETAILS with the reason.
// ---------------------------------------------------------------------------
const AAL2_FILE = '20260901000002_require_aal2_for_mfa_users.sql';
const PERSON_COLUMN =
  '^(email|phone|phone_number|first_name|last_name|email_hash|phone_hash|encrypted_(email|phone)|(lead|contact|deal)_id|(client|customer|visitor|buyer|seller|guest|attendee|person|contact|recipient)_(name|email|phone))$';
const NOT_CLIENT_DETAILS = new Map([
  ['profiles', "the agent's own page, public once published"],
  ['testimonials', 'reviews written to be shown on the public page'],
  ['team_members', 'colleagues, not clients'],
  ['user_mfa_settings', "the agent's own second factor, which they need before completing it"],
  ['login_attempts', "sign-ins to the agent's own account"],
  ['stripe_customers', "the agent's own billing record"],
  ['instagram_bio_email_captures', 'people who used a free tool; admins only'],
  ['listing_email_captures', 'people who used a free tool; admins only'],
]);

/** The pending file's SQL, or nothing once it has been moved up and applied. */
function pendingAal2() {
  const file = join(ROOT, 'supabase/migrations/pending', AAL2_FILE);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

check("US-729: the pending two-step rules cover every table of clients' details", () => {
  const out = [];
  const rows = q(`
    BEGIN;
    ${pendingAal2()}
    WITH RECURSIVE tables AS (
      SELECT c.oid, c.relname FROM pg_class c
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
    ), personal(oid) AS (
      SELECT t.oid FROM tables t
       WHERE t.relname <> ALL (ARRAY[${[...NOT_CLIENT_DETAILS.keys()].map((t) => `'${t}'`).join(', ')}])
         AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attnum > 0
                        AND NOT a.attisdropped AND a.attname ~ '${PERSON_COLUMN}')
      UNION
      SELECT t.oid FROM personal p
        JOIN pg_constraint f ON f.confrelid = p.oid AND f.contype = 'f'
        JOIN tables t ON t.oid = f.conrelid
       WHERE t.relname <> ALL (ARRAY[${[...NOT_CLIENT_DETAILS.keys()].map((t) => `'${t}'`).join(', ')}])
    ), reaches AS (
      SELECT p.polrelid, p.polcmd, p.polpermissive,
             pg_get_expr(p.polqual, p.polrelid) AS qual
        FROM pg_policy p
       WHERE p.polroles && ARRAY[0::oid, 'authenticated'::regrole::oid]
    )
    SELECT t.relname || '|' ||
           EXISTS (SELECT 1 FROM reaches r WHERE r.polrelid = t.oid AND NOT r.polpermissive
                      AND r.polcmd IN ('*', 'r') AND r.qual ILIKE '%mfa_satisfied()%')
      FROM tables t JOIN personal p ON p.oid = t.oid
     WHERE EXISTS (SELECT 1 FROM reaches r WHERE r.polrelid = t.oid AND r.polpermissive AND r.polcmd IN ('*', 'r'))
     ORDER BY 1;
    ROLLBACK;`);
  if (!rows.some((r) => r.startsWith('leads|'))) out.push('the check found no leads table, so it proves nothing');
  for (const row of rows) {
    const [table, covered] = row.split('|');
    if (covered !== 'true') {
      out.push(`${table} holds clients' details and is not in ${AAL2_FILE}: add it there, or to NOT_CLIENT_DETAILS with the reason`);
    }
  }
  return out;
});

check('US-729: with the pending rules, an enrolled agent sees clients only after the second factor', () => {
  const id = (n) => `00000000-dead-beef-0000-0000000729${n}`;
  const [enrolled, plain, half] = [id('a1'), id('b1'), id('e1')];
  const seed = (who, n) => `
    INSERT INTO public.contacts (id, user_id, first_name, relationship) VALUES ('${id(`c${n}`)}', '${who}', 'Pat', 'active_buyer');
    INSERT INTO public.leads (id, user_id, lead_type, name) VALUES ('${id(`1${n}`)}', '${who}', 'buyer', 'Pat');
    INSERT INTO public.contact_key_dates (user_id, contact_id, kind, label, event_date) VALUES ('${who}', '${id(`c${n}`)}', 'birthday', 'x', '2000-01-01');
    INSERT INTO public.contact_interactions (user_id, contact_id, kind) VALUES ('${who}', '${id(`c${n}`)}', 'call');
    INSERT INTO public.deals (id, user_id, contact_id, side, stage) VALUES ('${id(`d${n}`)}', '${who}', '${id(`c${n}`)}', 'buy', 'touring');
    INSERT INTO public.lead_activities (user_id, deal_id, activity_type, title) VALUES ('${who}', '${id(`d${n}`)}', 'task', 'x');
    INSERT INTO public.appointments (user_id, kind, starts_at, ends_at) VALUES ('${who}', 'showing', now(), now() + interval '1 hour');
    INSERT INTO public.mortgage_calculations (user_id, visitor_name, home_price, down_payment, loan_amount, interest_rate, loan_term_years, monthly_payment)
      VALUES ('${who}', 'Pat', 1, 1, 1, 1, 30, 1);
    INSERT INTO public.notifications (user_id, type, title) VALUES ('${who}', 'new_lead', 'Pat');
    INSERT INTO public.audit_logs (user_id, action, status) VALUES ('${who}', 'lead_view', 'success');`;
  const read = ['leads', 'contacts', 'contact_key_dates', 'contact_interactions', 'deals', 'deal_stage_history', 'appointments', 'lead_activities', 'mortgage_calculations', 'notifications', 'audit_logs'];
  const seen = (what, who, aal) => `
    SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claim.sub = '${who}';
    SET LOCAL request.jwt.claims = '${JSON.stringify({ sub: who, ...(aal && { aal }) })}';
    SELECT '${what}: ' || concat_ws(',', ${read.map((t) => `(SELECT least(count(*), 1) FROM public.${t})`).join(', ')});
    RESET ROLE;`;
  const touched = (what, sql) => `
    SET LOCAL ROLE authenticated;
    WITH x AS (${sql} RETURNING 1) SELECT '${what}: ' || count(*) FROM x;
    RESET ROLE;`;
  const got = q(`
    BEGIN;
    ${pendingAal2()}
    INSERT INTO auth.users (id, email) VALUES ('${enrolled}', 'aal-a@example.test'), ('${plain}', 'aal-b@example.test'), ('${half}', 'aal-c@example.test');
    INSERT INTO auth.mfa_factors (user_id, status) VALUES ('${enrolled}', 'verified'), ('${half}', 'unverified');
    ${seed(enrolled, 1)} ${seed(plain, 2)} ${seed(half, 3)}
    ${seen('enrolled, password only', enrolled, 'aal1')}
    ${touched('changed with the password only', "UPDATE public.contacts SET notes = 'x'")}
    ${touched('deleted with the password only', 'DELETE FROM public.deals')}
    ${seen('enrolled, token without a level', enrolled)}
    ${seen('enrolled, both steps', enrolled, 'aal2')}
    ${touched('changed after both steps', "UPDATE public.contacts SET notes = 'x'")}
    ${seen('never enrolled', plain, 'aal1')}
    ${touched('changed by one who never enrolled', "UPDATE public.contacts SET notes = 'x'")}
    ${seen('started enrolling and stopped', half, 'aal1')}
    ROLLBACK;`);
  const none = read.map(() => 0).join(',');
  const all = read.map(() => 1).join(',');
  const want = [
    `enrolled, password only: ${none}`,
    'changed with the password only: 0',
    'deleted with the password only: 0',
    `enrolled, token without a level: ${none}`,
    `enrolled, both steps: ${all}`,
    'changed after both steps: 1',
    `never enrolled: ${all}`,
    'changed by one who never enrolled: 1',
    `started enrolling and stopped: ${all}`,
  ];
  return want.flatMap((line, i) => (got[i] === line ? [] : [`got "${got[i]}", expected "${line}"`]));
});

// ---------------------------------------------------------------------------
// 10. Every trigger function defined in public must be attached to something.
//     handle_new_user() survived the US-060 squash but `on_auth_user_created`
//     did not — the baseline came from a public-schema dump and the trigger
//     lives on auth.users. Check 1 happily validated the orphaned function's
//     column references. Signup created no profile, no role and no default
//     subscription until US-068 restored it.
// ---------------------------------------------------------------------------
check('every trigger function is attached to a table', () =>
  q(`
    SELECT p.proname || '() returns trigger but no trigger references it'
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prorettype = 'trigger'::regtype
      AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgfoid = p.oid)
    ORDER BY 1;
  `)
);

// ---------------------------------------------------------------------------
// 11. A view granted to anon/authenticated must set security_invoker.
//     Without it a view runs with its OWNER's privileges and RLS on the base
//     tables does not apply, so the view is a hole straight through every
//     policy behind it. Twelve views were granted to anon this way:
//     user_subscription_details handed out stripe_customer_id and
//     stripe_subscription_id, lead_activity_summary handed out cross-tenant
//     lead activity. Fixed in US-071.
// ---------------------------------------------------------------------------
check('views granted to anon/authenticated set security_invoker', () =>
  q(`
    SELECT DISTINCT c.relname || ' is granted to ' || g.grantee || ' without security_invoker'
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN information_schema.role_table_grants g
      ON g.table_schema = n.nspname AND g.table_name = c.relname
    WHERE n.nspname = 'public'
      AND c.relkind IN ('v', 'm')
      AND g.grantee IN ('anon', 'authenticated')
      AND g.privilege_type = 'SELECT'
      AND NOT EXISTS (
        SELECT 1 FROM unnest(COALESCE(c.reloptions, '{}')) o
        WHERE o = 'security_invoker=on' OR o = 'security_invoker=true'
      )
    ORDER BY 1;
  `)
);

// ---------------------------------------------------------------------------
// 12. A secret-shaped column must not sit on a table anon can actually read.
//     RLS filters rows, not columns, so a policy cannot make a column private —
//     only a column privilege can. "Public can view limited profile info" was
//     row-scoped and published every agent's zapier_webhook_url, a bearer token
//     for their automations; enterprise_sso_config published oidc_client_secret
//     and saml_certificate. Neither tripped check 3, because both quals are
//     conditional (`is_published = true`, `active = true`) rather than a literal
//     `true`. Fixed in US-072 and US-073.
//
//     Reachability, not the grant, is what matters here. Supabase grants ALL on
//     every public table to anon by default, so a column privilege on its own
//     says nothing. The dangerous combination is: anon still holds the column
//     privilege AND the table has a SELECT policy anon can actually satisfy —
//     one whose qualifier does not depend on auth.uid() or has_role(), both of
//     which are empty for an anonymous caller.
// ---------------------------------------------------------------------------
check('no secret-shaped column is reachable by anon', () =>
  q(`
    WITH anon_readable AS (
      SELECT DISTINCT p.tablename
      FROM pg_policies p
      WHERE p.schemaname = 'public'
        AND p.cmd IN ('SELECT', 'ALL')
        AND ('anon' = ANY (p.roles) OR 'public' = ANY (p.roles))
        AND COALESCE(p.qual, 'true') NOT ILIKE '%auth.uid()%'
        AND COALESCE(p.qual, 'true') NOT ILIKE '%has_role%'
        AND COALESCE(p.qual, 'true') NOT ILIKE '%auth.role()%'
        AND COALESCE(p.qual, 'true') NOT ILIKE '%auth.jwt()%'
    )
    SELECT g.table_name || '.' || g.column_name
             || ' is reachable by ' || g.grantee
             || ' (table has an anon-satisfiable SELECT policy)'
    FROM information_schema.column_privileges g
    JOIN anon_readable a ON a.tablename = g.table_name
    WHERE g.table_schema = 'public'
      AND g.grantee = 'anon'
      AND g.privilege_type = 'SELECT'
      AND (
        g.column_name LIKE '%secret%'
        OR g.column_name LIKE '%webhook_url%'
        OR g.column_name LIKE '%certificate%'
        OR g.column_name LIKE '%refresh_token%'
        OR g.column_name LIKE '%access_token%'
        OR g.column_name LIKE '%password%'
        OR g.column_name LIKE '%api_key%'
      )
    ORDER BY 1;
  `)
);

// ---------------------------------------------------------------------------
// 12b. A team owner cannot raise their own seat cap or hand the team away, and
//      a team admin cannot write an accepted roster row (US-259).
//
//      "Owner modifies team" was FOR ALL with owner_id = auth.uid(), so an owner
//      could PATCH teams.max_seats to any number from the browser and skip the
//      plan's seat limit; "Admins manage roster" was FOR ALL too, so an admin
//      could INSERT a team_members row with accepted_at already set — a seat
//      nobody was invited to, past the cap the teams function enforces. Every
//      write to these tables goes through the teams edge function (service role).
// ---------------------------------------------------------------------------
check('team owners cannot change max_seats/owner_id and admins cannot insert accepted members', () => {
  const out = [];
  const owner = '00000000-dead-beef-0000-0000000e2591';
  const other = '00000000-dead-beef-0000-0000000e2592';
  const team = '00000000-dead-beef-0000-0000000e2593';
  const as = (sql) => q(`SET ROLE authenticated; SET request.jwt.claim.sub = '${owner}'; ${sql}`);
  const refused = (label, sql) => {
    try {
      as(sql);
    } catch {
      return; // an error is a refusal
    }
    return label;
  };
  try {
    q(`INSERT INTO auth.users (id, email) VALUES ('${owner}', 'teamown@example.test'), ('${other}', 'teamother@example.test')
         ON CONFLICT (id) DO NOTHING;
       INSERT INTO public.teams (id, owner_id, name, max_seats) VALUES ('${team}', '${owner}', 'Seat Check', 5);
       INSERT INTO public.team_members (team_id, user_id, email, role, accepted_at)
         VALUES ('${team}', '${owner}', 'teamown@example.test', 'owner', now());`);

    const [seen] = as(`SELECT count(*) FROM public.teams WHERE id = '${team}';`);
    if (seen !== '1') out.push('the owner can no longer read their own team');
    const [roster] = as(`SELECT count(*) FROM public.team_members WHERE team_id = '${team}';`);
    if (roster !== '1') out.push('the owner can no longer read their own roster');

    refused('', `UPDATE public.teams SET max_seats = 1000 WHERE id = '${team}';`);
    refused('', `UPDATE public.teams SET owner_id = '${other}' WHERE id = '${team}';`);
    const [after] = q(`SELECT max_seats || '|' || owner_id FROM public.teams WHERE id = '${team}';`);
    if (after !== `5|${owner}`) out.push(`the owner rewrote their team to max_seats|owner_id = ${after}`);

    const ins = refused(
      'the owner inserted a second team with max_seats 1000 directly',
      `INSERT INTO public.teams (owner_id, name, max_seats) VALUES ('${owner}', 'Bypass', 1000);`
    );
    if (ins) out.push(ins);

    const mem = refused(
      'a team admin inserted an already-accepted team_members row directly',
      `INSERT INTO public.team_members (team_id, user_id, email, role, accepted_at)
         VALUES ('${team}', '${other}', 'teamother@example.test', 'member', now());`
    );
    if (mem) out.push(mem);

    refused('', `UPDATE public.team_members SET role = 'admin', accepted_at = now() WHERE team_id = '${team}';`);
    const [roleNow] = q(`SELECT role FROM public.team_members WHERE team_id = '${team}' AND user_id = '${owner}';`);
    if (roleNow !== 'owner') out.push(`a team admin rewrote a roster row's role to ${roleNow}`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  } finally {
    try {
      q(`DELETE FROM public.team_members WHERE team_id IN (SELECT id FROM public.teams WHERE owner_id = '${owner}');
         DELETE FROM public.teams WHERE owner_id = '${owner}';
         DELETE FROM public.profiles WHERE id IN ('${owner}', '${other}');
         DELETE FROM auth.users WHERE id IN ('${owner}', '${other}');`);
    } catch {
      /* best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// 12b. The public media buckets are served by public URL, which never reads
//      storage.objects RLS. A SELECT policy on them only adds the list API, so
//      one reaching anon let any visitor enumerate every agent's user id and
//      every photo of an unpublished page or draft listing (US-592). anon must
//      list nothing; a signed-in agent lists their own folder and no other.
// ---------------------------------------------------------------------------
check('media buckets are not listable beyond the owner (US-592)', () => {
  const out = [];
  const a = '00000000-dead-beef-0000-0000000059a1';
  const b = '00000000-dead-beef-0000-0000000059b1';
  const buckets = [...STORAGE_BUCKETS].filter((id) =>
    q(`SELECT 1 FROM storage.buckets WHERE id = '${id}';`).length
  );
  try {
    q(`
      INSERT INTO auth.users (id, email) VALUES
        ('${a}', 'storage-a@example.test'), ('${b}', 'storage-b@example.test')
        ON CONFLICT (id) DO NOTHING;
      ${buckets
        .map(
          (id) => `INSERT INTO storage.objects (bucket_id, name) VALUES
            ('${id}', '${a}/us592-a.jpg'), ('${id}', '${b}/us592-b.jpg');`
        )
        .join('\n')}
    `);
    const mine = `name LIKE '%/us592-%'`;
    const [anonSees] = q(`SET ROLE anon; SELECT count(*) FROM storage.objects WHERE ${mine};`);
    if (anonSees !== '0') {
      out.push(`anon lists ${anonSees} media object(s); a public bucket needs no SELECT policy`);
    }
    const [ownerSees] = q(`
      SET ROLE authenticated;
      SET request.jwt.claim.sub = '${a}';
      SELECT count(*) FROM storage.objects WHERE ${mine} AND name LIKE '${a}/%';
    `);
    if (ownerSees !== String(buckets.length)) {
      out.push(`an agent lists ${ownerSees} of their own ${buckets.length} media object(s)`);
    }
    const [otherSees] = q(`
      SET ROLE authenticated;
      SET request.jwt.claim.sub = '${a}';
      SELECT count(*) FROM storage.objects WHERE ${mine} AND name LIKE '${b}/%';
    `);
    if (otherSees !== '0') {
      out.push(`an agent lists ${otherSees} media object(s) in another agent's folder`);
    }
  } catch (e) {
    const msg = String(e.stderr || e.message)
      .split('\n')
      .filter((l) => l.includes('ERROR'))
      .join('; ');
    out.push(msg || 'media listing check raised an error');
  } finally {
    try {
      q(`RESET ROLE;
         DELETE FROM storage.objects WHERE name LIKE '%/us592-%';
         DELETE FROM auth.users WHERE id IN ('${a}', '${b}');`);
    } catch {
      /* cleanup is best effort */
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-696: placeholder Stripe prices ('price_starter_monthly') never come back,
// and re-running the migration that clears them keeps a real id.
// ---------------------------------------------------------------------------
check('US-696: no placeholder Stripe price, and a yearly plan never answers with the monthly price', () => {
  const out = q(`
    SELECT name FROM public.subscription_plans
     WHERE concat_ws(' ', stripe_price_id, stripe_price_id_monthly, stripe_price_id_yearly) ~ '_(monthly|yearly)'
     ORDER BY 1;`).map((name) => `${name} holds a placeholder Stripe price`);
  const migration = readFileSync(
    'supabase/migrations/20261222000696_clear_placeholder_stripe_prices.sql',
    'utf8'
  );
  const rows = q(`
    BEGIN;
    UPDATE public.subscription_plans
       SET stripe_price_id = 'price_starter_monthly', stripe_price_id_monthly = 'price_1QmonthlyABCDEF',
           stripe_price_id_yearly = NULL WHERE name = 'starter';
    UPDATE public.subscription_plans
       SET stripe_price_id_monthly = 'price_team_monthly', stripe_price_id_yearly = 'price_team_yearly'
     WHERE name = 'team';
    ${migration}
    SELECT 'row:' || concat_ws('|', name, coalesce(stripe_price_id, '-'), coalesce(stripe_price_id_monthly, '-'),
             coalesce(stripe_price_id_yearly, '-'), coalesce(public.get_stripe_price_id(name, 'year'), '-'),
             coalesce(public.get_stripe_price_id(name), '-'))
      FROM public.subscription_plans WHERE name IN ('starter', 'team') ORDER BY name;
    ROLLBACK;`).filter((r) => r.startsWith('row:'));
  const expected = [
    'row:starter|-|price_1QmonthlyABCDEF|-|-|price_1QmonthlyABCDEF',
    'row:team|-|-|-|-|-',
  ];
  if (rows.join() !== expected.join()) out.push(`after clearing: ${rows.join(', ')}`);
  return out;
});

// ---------------------------------------------------------------------------
// US-701: activation steps are recorded once per agent, only by the database,
// and a step that cannot be recorded never stops the agent doing it. Production
// lags the migrations, so the second half takes the table away and signs up.
// ---------------------------------------------------------------------------
{
  const ids = ['a1', 'a2', 'a3'].map((s) => `00000000-dead-beef-0000-0000000701${s}`);
  const [a, b, admin] = ids;
  const anError = (e) => String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised';
  // Everything an agent does, in order, as the superuser the triggers ignore.
  const doEverything = (id) => `
    INSERT INTO auth.users (id, email) VALUES ('${id}', 'act-${id.slice(-2)}@example.test');
    UPDATE public.profiles SET onboarding_completed_at = clock_timestamp() WHERE id = '${id}';
    UPDATE public.profiles SET is_published = false WHERE id = '${id}';
    UPDATE public.profiles SET is_published = true WHERE id = '${id}';
    INSERT INTO public.listings (user_id, address, city, price) VALUES ('${id}', '1 Main', 'Austin', '100');
    INSERT INTO public.leads (user_id, lead_type, name) VALUES ('${id}', 'contact', 'Visitor');`;
  const claims = (sub) => `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${sub}';`;
  const refuses = (sql) => {
    try {
      q(`BEGIN; ${sql} ROLLBACK;`);
      return false;
    } catch {
      return true;
    }
  };

  check('US-701: each activation step is recorded once, and sample data is not a step', () => {
    try {
      const rows = q(`
        BEGIN;
        INSERT INTO auth.users (id, email) VALUES ('${b}', 'act-b@example.test');
        INSERT INTO public.listings (user_id, address, city, price, is_sample) VALUES ('${b}', '1 Main', 'Austin', '100', true);
        INSERT INTO public.leads (user_id, lead_type, name, is_sample) VALUES ('${b}', 'contact', 'Sample', true);
        UPDATE public.profiles SET onboarding_completed_at = created_at WHERE id = '${b}';
        ${doEverything(a)}
        INSERT INTO public.leads (user_id, lead_type, name) VALUES ('${a}', 'contact', 'Second visitor');
        SELECT 'row:' || right(user_id::text, 2) || ':' || string_agg(event || '=' || source, ',' ORDER BY event)
          FROM public.activation_events WHERE user_id IN ('${a}', '${b}') GROUP BY user_id ORDER BY 1;
        ROLLBACK;`).filter((r) => r.startsWith('row:'));
      const expected = [
        'row:a1:first_lead=live,first_listing=live,onboarding_completed=live,profile_published=live,signed_up=live',
        'row:a2:profile_published=live,signed_up=live',
      ];
      return rows.join('\n') === expected.join('\n') ? [] : [`recorded: ${rows.join(' ; ')}`];
    } catch (e) {
      return [anError(e)];
    }
  });

  check('US-701: signup, onboarding, publishing, a listing and a lead survive a missing activation table', () => {
    const out = [];
    for (const [what, breakIt] of [
      ['missing', 'DROP TABLE public.activation_events CASCADE;'],
      ['refusing every row', 'ALTER TABLE public.activation_events ADD CONSTRAINT verify_never CHECK (false) NOT VALID;'],
    ]) {
      try {
        const [row] = q(`
          BEGIN;
          SET LOCAL client_min_messages = error;
          ${breakIt}
          ${doEverything(a)}
          SELECT 'row:' || concat_ws('|', p.onboarding_completed_at IS NOT NULL, p.is_published,
                   (SELECT count(*) FROM public.listings WHERE user_id = p.id),
                   (SELECT count(*) FROM public.leads WHERE user_id = p.id))
            FROM public.profiles p WHERE p.id = '${a}';
          ROLLBACK;`).filter((r) => r.startsWith('row:'));
        if (row !== 'row:t|t|1|1') out.push(`with the table ${what}, the agent ended up with ${row}`);
      } catch (e) {
        out.push(`with the table ${what}: ${anError(e)}`);
      }
    }
    return out;
  });

  check('US-701: agents cannot read or write activation rows, and record only their own copied link', () => {
    const out = [];
    const setup = `INSERT INTO auth.users (id, email) VALUES ('${a}', 'act-a@example.test'), ('${b}', 'act-b@example.test');`;
    for (const [what, sql] of [
      ['read activation_events', 'SELECT count(*) FROM public.activation_events;'],
      ['insert a step', `INSERT INTO public.activation_events (user_id, event) VALUES ('${a}', 'first_lead');`],
      ['change a step', `UPDATE public.activation_events SET occurred_at = now();`],
      ['delete a step', `DELETE FROM public.activation_events;`],
      ['read the admin funnel', 'SELECT * FROM public.activation_funnel(12);'],
    ]) {
      if (!refuses(`${setup} ${claims(a)} ${sql}`)) out.push(`an agent could ${what}`);
    }
    if (!refuses('SET LOCAL ROLE anon; SELECT public.record_first_link_copied();')) out.push('anon could record a copied link');
    if (!refuses('SET LOCAL ROLE anon; SELECT public.has_copied_link();')) out.push('anon could ask about a copied link');
    if (!refuses('SET LOCAL ROLE anon; SELECT * FROM public.activation_funnel(12);')) out.push('anon could read the admin funnel');
    try {
      const [who] = q(`
        BEGIN; ${setup} ${claims(a)}
        SELECT public.record_first_link_copied(); SELECT public.record_first_link_copied();
        RESET ROLE;
        SELECT 'row:' || string_agg(right(user_id::text, 2), ',') FROM public.activation_events
         WHERE event = 'first_link_copied' AND user_id IN ('${a}', '${b}');
        ROLLBACK;`).filter((r) => r.startsWith('row:'));
      if (who !== 'row:a1') out.push(`copying recorded the step for ${who}`);
      // US-723: the checklist's own answer, for the caller alone.
      const told = q(`
        BEGIN; ${setup} ${claims(a)}
        SELECT 'row:' || public.has_copied_link();
        SELECT public.record_first_link_copied();
        SELECT 'row:' || public.has_copied_link();
        ${claims(b)}
        SELECT 'row:' || public.has_copied_link();
        ROLLBACK;`).filter((r) => r.startsWith('row:'));
      if (told.join() !== 'row:false,row:true,row:false') out.push(`has_copied_link before, after and for another agent: ${told.join()}`);
    } catch (e) {
      out.push(anError(e));
    }
    return out;
  });

  check('US-701: the funnel counts a cohort by signup week, and the backfill invents no time', () => {
    const out = [];
    const migration = readFileSync(join(ROOT, 'supabase/migrations/20261222000701_activation_events.sql'), 'utf8');
    try {
      const rows = q(`
        BEGIN;
        SET LOCAL client_min_messages = error;
        DELETE FROM auth.users;
        DELETE FROM public.profiles;
        INSERT INTO auth.users (id, email) VALUES
          ('${a}', 'act-a@example.test'), ('${b}', 'act-b@example.test'), ('${admin}', 'act-c@example.test');
        UPDATE public.profiles SET created_at = now() - interval '20 days', onboarding_completed_at = now() - interval '20 days';
        UPDATE public.profiles SET created_at = now() WHERE id = '${admin}';
        INSERT INTO public.listings (user_id, address, city, price, created_at)
          VALUES ('${a}', '1 Main', 'Austin', '100', now() - interval '2 days'), ('${a}', '2 Main', 'Austin', '100', now());
        INSERT INTO public.user_roles (user_id, role) VALUES ('${admin}', 'admin') ON CONFLICT DO NOTHING;
        DELETE FROM public.activation_events;
        ${migration}
        SELECT 'fill:' || event || ':' || count(*) || ':' || count(occurred_at) || ':' ||
               coalesce(max(round(extract(epoch FROM now() - occurred_at) / 86400))::text, '-')
          FROM public.activation_events WHERE user_id = '${a}' AND source = 'backfill' GROUP BY event ORDER BY event;
        ${claims(admin)}
        SELECT 'week:' || dense_rank() OVER (ORDER BY signup_week) || ':' || step || ':' || agents || ':' || also_did_previous
          FROM public.activation_funnel(12) ORDER BY signup_week, step_order;
        ROLLBACK;`).filter((r) => /^(fill|week):/.test(r));
      const expected = [
        // A setup time equal to created_at came from an earlier backfill: not proof.
        'fill:first_listing:1:1:2', 'fill:profile_published:1:0:-', 'fill:signed_up:1:1:20',
        'week:1:signed_up:2:2', 'week:1:onboarding_completed:0:0', 'week:1:profile_published:2:0',
        'week:1:first_listing:1:1', 'week:1:first_link_copied:0:0', 'week:1:first_lead:0:0',
        'week:2:signed_up:1:1', 'week:2:onboarding_completed:1:1', 'week:2:profile_published:1:1',
        'week:2:first_listing:0:0', 'week:2:first_link_copied:0:0', 'week:2:first_lead:0:0',
      ];
      if (rows.join('\n') !== expected.join('\n')) out.push(...rows.filter((r, i) => r !== expected[i]), 'does not match what was set up');
    } catch (e) {
      out.push(anError(e));
    }
    return out;
  });
}

// ---------------------------------------------------------------------------
// US-702: a setup email is claimed once, only by the job, and unsubscribing
// from one works.
// ---------------------------------------------------------------------------
check('US-702: a setup email is claimed at most once, and unsubscribing switches the setting off', () => {
  const id = '00000000-dead-beef-0000-0000000702a1';
  const out = [];
  const setup = `INSERT INTO auth.users (id, email) VALUES ('${id}', 'nudge@example.test');`;
  const claim = (n) => `INSERT INTO public.activation_nudges (user_id, nudge, step) VALUES ('${id}', ${n}, 'bio');`;
  const agent = `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${id}';`;
  for (const [what, sql] of [
    ['the same nudge could be claimed twice', `${claim(1)} ${claim(1)}`],
    ['a third nudge could be claimed', claim(3)],
    ['an agent could read activation_nudges', `${agent} SELECT count(*) FROM public.activation_nudges;`],
    ['an agent could write activation_nudges', `${agent} ${claim(1)}`],
    ['an agent could call turn_off_setup_tips', `${agent} SELECT public.turn_off_setup_tips('${id}');`],
  ]) {
    try {
      q(`BEGIN; ${setup} ${sql} ROLLBACK;`);
      out.push(what);
    } catch {
      // Refused, as it should be.
    }
  }
  try {
    const [row] = q(`
      BEGIN; ${setup}
      UPDATE public.profiles SET notification_preferences = '{"leads": "off"}' WHERE id = '${id}';
      SET LOCAL ROLE service_role;
      ${claim(1)} ${claim(2)}
      INSERT INTO public.email_suppressions (email_hash, source, method)
        SELECT 'us702-' || s, s, 'link' FROM unnest(ARRAY['listing', 'bio', 'activation']) AS s;
      SELECT public.turn_off_setup_tips('${id}');
      SELECT 'row:' || (notification_preferences ->> 'leads') || ':' || (notification_preferences ->> 'setup_tips')
        FROM public.profiles WHERE id = '${id}';
      ROLLBACK;`).filter((r) => r.startsWith('row:'));
    if (row !== 'row:off:off') out.push(`after unsubscribing the settings were ${row}`);
  } catch (e) {
    out.push(String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'check raised');
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-745: an agreement to setup emails is recorded only when it was given.
// ---------------------------------------------------------------------------
check('US-745: only an agent who agreed to setup emails is recorded as having done so', () => {
  const [a, b, c] = ['a1', 'b1', 'c1'].map((s) => `00000000-dead-beef-0745-0000000000${s}`);
  const out = [];
  const setup = `
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${a}', 'us745-a@example.test', '{"setup_tips_wording": " Email me tips. "}'),
      ('${b}', 'us745-b@example.test', '{}'),
      ('${c}', 'us745-c@example.test', jsonb_build_object('setup_tips_wording', repeat('x', 501)));`;
  const as = (id) => `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${id}';`;
  const see = (id) => `RESET ROLE; SELECT 'got:' || coalesce(setup_tips_wording, '-') || ':' ||
    (setup_tips_agreed_at IS NOT NULL) || ':' || coalesce(notification_preferences ->> 'setup_tips', '-') || ':' ||
    coalesce(notification_preferences ->> 'leads', '-') FROM public.profiles WHERE id = '${id}';`;
  const expectRow = (what, sql, want) => {
    try {
      const got = q(`BEGIN; ${setup} ${sql} ROLLBACK;`).find((r) => r.startsWith('got:'));
      if (got !== `got:${want}`) out.push(`${what}: ${got ?? 'nothing'}, expected ${want}`);
    } catch (e) {
      out.push(`${what}: ${String(e.stderr || e.message).split('\n').find((l) => l.includes('ERROR')) || 'raised'}`);
    }
  };
  expectRow('ticked at signup', see(a), 'Email me tips.:true:-:instant');
  expectRow('not ticked at signup', see(b), '-:false:-:instant');
  expectRow('an unusable answer', see(c), '-:false:-:instant');
  expectRow('switched on in Settings',
    `UPDATE public.profiles SET notification_preferences = '{"leads": "off"}' WHERE id = '${b}';
     ${as(b)} SELECT public.set_setup_tips(true, 'Yes please'); ${see(b)}`, 'Yes please:true:on:off');
  expectRow('switched off keeps the record', `${as(a)} SELECT public.set_setup_tips(false); ${see(a)}`, 'Email me tips.:true:off:instant');
  expectRow('written directly', `${as(b)} UPDATE public.profiles SET setup_tips_agreed_at = now(), setup_tips_wording = 'x' WHERE id = '${b}'; ${see(b)}`, '-:false:-:instant');
  expectRow("another agent's", `${as(b)} SELECT public.set_setup_tips(false); ${see(a)}`, 'Email me tips.:true:-:instant');
  for (const [what, sql] of [
    ['agreeing without the words was accepted', `${as(b)} SELECT public.set_setup_tips(true);`],
    ['a visitor could call set_setup_tips', `SET LOCAL ROLE anon; SELECT public.set_setup_tips(false);`],
    ['another agent could read the agreement', `${as(b)} SELECT setup_tips_agreed_at FROM public.profiles;`],
  ]) {
    try {
      q(`BEGIN; ${setup} ${sql} ROLLBACK;`);
      out.push(what);
    } catch {
      // Refused, as it should be.
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-717: a client with no reminder interval of their own follows the agent's
// default for the relationship, an import is spread out, and defaults are
// private to their agent.
// ---------------------------------------------------------------------------
check('US-717: imported clients come due by default, spread out, and "never" is kept', () => {
  const out = [];
  const a = '00000000-dead-beef-0717-0000000000a1';
  const b = '00000000-dead-beef-0717-0000000000b1';
  const asA = `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${a}';`;
  const setup = `
    INSERT INTO auth.users (id, email) VALUES
      ('${a}', 'us717-a@example.test'), ('${b}', 'us717-b@example.test') ON CONFLICT (id) DO NOTHING;`;
  const expectRow = (what, sql, want) => {
    try {
      const got = q(`BEGIN; ${setup} ${sql} ROLLBACK;`).find((r) => r.startsWith('got:'));
      if (got !== `got:${want}`) out.push(`${what}: ${got ?? 'nothing'}, expected ${want}`);
    } catch (e) {
      const msg = String(e.stderr || e.message)
        .split('\n')
        .find((l) => l.includes('ERROR'));
      out.push(`${what}: ${msg || 'raised'}`);
    }
  };
  const add = (cols, vals) =>
    `INSERT INTO public.contacts (user_id, first_name, ${cols}) VALUES ('${a}', 'Pat', ${vals});`;
  const due = `SELECT 'got:' || coalesce(string_agg(coalesce((next_touch_at::date - now()::date)::text, 'never'), ',' ORDER BY relationship), '') FROM public.contacts WHERE user_id = '${a}';`;

  expectRow(
    'a new client of each kind',
    `${asA} INSERT INTO public.contacts (user_id, first_name, relationship)
       SELECT '${a}', 'Pat', unnest(ARRAY['active_buyer', 'active_seller', 'past_client',
         'prospect', 'referral_partner', 'sphere', 'vendor']); ${due}`,
    '7,7,90,30,60,60,never'
  );
  expectRow(
    'their own number wins',
    add('relationship, touch_frequency_days', `'past_client', 14`) + due,
    '14'
  );
  expectRow(
    '"never" survives a changed default',
    `${asA} ${add('relationship, touch_never', `'past_client', true`)}
     INSERT INTO public.contact_touch_defaults (user_id, relationship, days) VALUES ('${a}', 'past_client', 30); ${due}`,
    'never'
  );
  expectRow(
    'picking a number again ends "never"',
    `${add('relationship, touch_never', `'past_client', true`)}
     UPDATE public.contacts SET touch_frequency_days = 30 WHERE user_id = '${a}'; ${due}`,
    '30'
  );

  // 800 people through the real import: all scheduled, none due in the first
  // day, no day with a crowd.
  const people = `
    SELECT public.import_contacts('${a}', (
      SELECT jsonb_agg(jsonb_build_object('id', md5('us717-' || (g * 100 + n))::uuid, 'row', n,
        'first_name', 'P' || (g * 100 + n), 'last_name', 'Import', 'relationship', 'past_client'))
      FROM generate_series(1, 100) n)) FROM generate_series(0, 7) g;`;
  // The plan limit is not what is being measured, and the rest is.
  const unlimited = `CREATE OR REPLACE FUNCTION public.plan_limit(_user_id uuid, _key text)
    RETURNS integer LANGUAGE sql AS 'SELECT -1';`;
  const crowd = (n) => `
    SELECT 'got:' || count(*) || ':' || (min(next_touch_at) > now() + interval '23 hours') || ':'
        || (max(next_touch_at) <= now() + interval '${n} days') || ':'
        || ((SELECT max(c) FROM (SELECT count(*) c FROM public.contacts WHERE user_id = '${a}'
              GROUP BY next_touch_at) d) < ${Math.ceil((800 / n) * 3)})
      FROM public.contacts WHERE user_id = '${a}' AND next_touch_at IS NOT NULL;`;
  expectRow('an import of 800', `${unlimited} ${people} ${crowd(90)}`, '800:true:true:true');
  expectRow(
    'a shorter default over 800 people added two years ago',
    `${unlimited} ${people}
     UPDATE public.contacts SET created_at = now() - interval '730 days', last_contacted_at = now() - interval '700 days'
      WHERE user_id = '${a}';
     ${asA} INSERT INTO public.contact_touch_defaults (user_id, relationship, days) VALUES ('${a}', 'past_client', 30); ${crowd(30)}`,
    '800:true:true:true'
  );
  expectRow(
    'after a call, an imported client follows the interval',
    `${add('id, relationship, source', `'${b}', 'past_client', 'Spreadsheet import'`)}
     UPDATE public.contacts SET last_contacted_at = now() + interval '1 minute' WHERE id = '${b}'; ${due}`,
    '90'
  );
  expectRow(
    'a client already due stays due when the default is shortened',
    `${add('relationship, created_at', `'past_client', now() - interval '100 days'`)}
     ${asA} INSERT INTO public.contact_touch_defaults (user_id, relationship, days) VALUES ('${a}', 'past_client', 60); ${due}`,
    '-40'
  );
  expectRow(
    'turning a relationship off, by update',
    `${asA} ${add('relationship', `'sphere'`)}
     INSERT INTO public.contact_touch_defaults (user_id, relationship, days) VALUES ('${a}', 'sphere', 30);
     UPDATE public.contact_touch_defaults SET days = NULL WHERE relationship = 'sphere'; ${due}`,
    'never'
  );
  expectRow(
    "another agent's defaults",
    `INSERT INTO public.contact_touch_defaults (user_id, relationship, days) VALUES ('${b}', 'sphere', 5);
     ${asA} UPDATE public.contact_touch_defaults SET days = 9;
     SELECT 'got:' || count(*) FROM public.contact_touch_defaults;`,
    '0'
  );
  for (const [what, sql] of [
    [
      'an agent wrote a default for another agent',
      `${asA} INSERT INTO public.contact_touch_defaults (user_id, relationship, days) VALUES ('${b}', 'sphere', 5);`,
    ],
    [
      'a visitor read the defaults',
      `SET LOCAL ROLE anon; SELECT 1 FROM public.contact_touch_defaults;`,
    ],
  ]) {
    try {
      q(`BEGIN; ${setup} ${sql} ROLLBACK;`);
      out.push(what);
    } catch {
      // Refused, as it should be.
    }
  }
  return out;
});

// ---------------------------------------------------------------------------
// US-724: contacts.referred_by_contact_id points at one of the same agent's
//   clients, never at the client itself, goes when that client goes, and
//   follows them through a merge.
// ---------------------------------------------------------------------------
check('US-724: a client can only be referred by another client of the same agent, and a merge keeps it', () => {
  const out = [];
  const id = (n) => `00000000-0000-4000-8000-0000007240${n}`;
  const [a, b] = [id('0a'), id('0b')];
  const [ann, bob, cat, dee, theirs] = ['c1', 'c2', 'c3', 'c4', 'c5'].map(id);
  const setup = `
    INSERT INTO auth.users (id, email) VALUES ('${a}', 'refer-a@example.test'), ('${b}', 'refer-b@example.test');
    INSERT INTO public.contacts (id, user_id, first_name, referred_by) VALUES
      ('${ann}', '${a}', 'Ann', 'met at church'), ('${bob}', '${a}', 'Bob', NULL), ('${cat}', '${a}', 'Cat', NULL),
      ('${dee}', '${a}', 'Dee', NULL), ('${theirs}', '${b}', 'Not yours', NULL);
    SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${a}';`;
  const refer = (client, by) =>
    `UPDATE public.contacts SET referred_by_contact_id = ${by ? `'${by}'` : 'NULL'} WHERE id = '${client}';`;
  const run = (sql) => q(`BEGIN; ${setup} ${sql} ROLLBACK;`);
  /** "Bob<Ann": Bob was referred by Ann. */
  const expectLinks = (what, sql, want) => {
    let got;
    try {
      got = run(`${sql}
        SELECT 'got:' || coalesce(string_agg(c.first_name || '<' || r.first_name, ',' ORDER BY c.first_name), '')
          FROM public.contacts c JOIN public.contacts r ON r.id = c.referred_by_contact_id;`)
        .find((line) => line.startsWith('got:'))
        ?.slice(4);
    } catch (e) {
      got = String(e.stderr || e.message);
    }
    if (got !== want) out.push(`${what}: got "${got}", expected "${want}"`);
  };
  const merge = (keep, remove, take = '') => `SELECT public.merge_contacts('${keep}', '${remove}', '{${take}}');`;

  expectLinks('two people Ann sent', refer(bob, ann) + refer(cat, ann), 'Bob<Ann,Cat<Ann');
  expectLinks('one of them unlinked', refer(bob, ann) + refer(bob, null), '');
  expectLinks('the referrer deleted', `${refer(bob, ann)} DELETE FROM public.contacts WHERE id = '${ann}';`, '');
  for (const [what, sql] of [
    ['a client was referred by themselves', refer(bob, bob)],
    ["a client was referred by another agent's client", refer(bob, theirs)],
    [
      "a new client was referred by another agent's client",
      `INSERT INTO public.contacts (user_id, first_name, referred_by_contact_id) VALUES ('${a}', 'New', '${theirs}');`,
    ],
  ]) {
    try {
      run(sql);
      out.push(what);
    } catch {
      // Refused, as it should be.
    }
  }

  expectLinks('those the removed record sent', refer(cat, bob) + merge(ann, bob), 'Cat<Ann');
  expectLinks('who sent the removed record', refer(bob, dee) + merge(ann, bob), 'Ann<Dee');
  expectLinks('the kept record wins', refer(ann, cat) + refer(bob, dee) + merge(ann, bob), 'Ann<Cat');
  expectLinks(
    'the other one chosen',
    refer(ann, cat) + refer(bob, dee) + merge(ann, bob, 'referred_by_contact_id'),
    'Ann<Dee'
  );
  expectLinks('the removed record sent the kept one', refer(ann, bob) + merge(ann, bob), '');
  expectLinks('the kept record sent the removed one', refer(bob, ann) + merge(ann, bob, 'referred_by_contact_id'), '');
  expectLinks('each sent the other', refer(ann, bob) + refer(bob, ann) + merge(ann, bob), '');
  const text = run(`${refer(ann, cat)} SELECT 'got:' || referred_by FROM public.contacts WHERE id = '${ann}';`);
  if (!text.includes('got:met at church')) out.push('linking a client lost what was typed under referred by');
  return out;
});

// ---------------------------------------------------------------------------
// US-715: contact_leads (20261223000715).
//
//     Asserted: linking a second enquiry detaches nothing, by the new table or
//     by contacts.lead_id as an older app writes it; one client per lead for
//     each agent, so an owner and their teammate may each have one; nobody
//     links a lead or a client that is not theirs; deleting a lead takes only
//     its own link; and linking copies nothing from the lead, so a locked one
//     stays sealed.
// ---------------------------------------------------------------------------
check('US-715: a client keeps every enquiry linked to them, and a link opens nothing', () => {
  const out = [];
  const id = (n) => `00000000-0000-4000-8000-0000007150${n}`;
  const [a, b] = [id('0a'), id('0b')];
  const [first, second, third, routed, theirs] = ['d1', 'd2', 'd3', 'd4', 'd5'].map(id);
  const [ann, bob, other] = ['c1', 'c2', 'c3'].map(id);
  const setup = `
    INSERT INTO auth.users (id, email) VALUES ('${a}', 'enq-a@example.test'), ('${b}', 'enq-b@example.test');
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.leads (id, user_id, assigned_to, name, lead_type, encrypted_email) VALUES
      ('${first}', '${a}', NULL, 'Ann', 'buyer', 'sealed-1'), ('${second}', '${a}', NULL, 'Ann', 'seller', 'sealed-2'),
      ('${third}', '${a}', NULL, 'Ann', 'contact', 'sealed-3'), ('${routed}', '${b}', '${a}', 'Rob', 'buyer', NULL),
      ('${theirs}', '${b}', NULL, 'Not yours', 'buyer', NULL);
    SET LOCAL session_replication_role = origin;
    INSERT INTO public.contacts (id, user_id, first_name, lead_id) VALUES
      ('${ann}', '${a}', 'Ann', '${first}'), ('${bob}', '${a}', 'Bob', NULL), ('${other}', '${b}', 'Rob', '${routed}');
    SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${a}';`;
  const link = (contact, lead) =>
    `INSERT INTO public.contact_leads (user_id, contact_id, lead_id) VALUES ('${a}', '${contact}', '${lead}');`;
  const column = (contact, lead) => `UPDATE public.contacts SET lead_id = '${lead}' WHERE id = '${contact}';`;
  const run = (sql) => q(`BEGIN; ${setup} ${sql} ROLLBACK;`);
  const links = `SELECT 'got:' || coalesce(string_agg(right(c.id::text, 2) || right(l.lead_id::text, 2), ',' ORDER BY l.lead_id), '')
      || '|' || (SELECT coalesce(right(lead_id::text, 2), '-') FROM public.contacts WHERE id = '${ann}')
      || '|' || coalesce((SELECT coalesce(right(lead_id::text, 2), '-') FROM public.contacts WHERE id = '${bob}'), 'gone')
    FROM public.contact_leads l JOIN public.contacts c ON c.id = l.contact_id;`;
  const expectLinks = (what, sql, want) => {
    let got;
    try {
      got = run(sql + links).find((line) => line.startsWith('got:'))?.slice(4);
    } catch (e) {
      got = String(e.stderr || e.message);
    }
    if (got !== want) out.push(`${what}: got "${got}", expected "${want}"`);
  };
  expectLinks('a client made from a lead', '', 'c1d1|d1|-');
  expectLinks('three enquiries on one client', link(ann, second) + link(ann, third), 'c1d1,c1d2,c1d3|d1|-');
  expectLinks('an older app linking the second', column(ann, second), 'c1d1,c1d2|d2|-');
  expectLinks('the first enquiry of a client typed in by hand', link(bob, second), 'c1d1,c2d2|d1|d2');
  expectLinks("a teammate's own client from a lead assigned to them", link(bob, routed), 'c1d1,c2d4|d1|d4');
  expectLinks(
    'one enquiry deleted',
    `${link(ann, second)} DELETE FROM public.leads WHERE id = '${first}';`,
    'c1d2|-|-'
  );
  expectLinks(
    'a client merged after their lead was handed to someone else',
    `${link(bob, routed)} RESET ROLE; UPDATE public.leads SET assigned_to = NULL WHERE id = '${routed}';
     SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${a}';
     SELECT public.merge_contacts('${ann}', '${bob}', '{}');`,
    'c1d1,c1d4|d1|gone'
  );

  for (const [what, sql] of [
    ['a lead was linked to two clients of one agent', link(bob, first)],
    ['an older app linked a lead to a second client', column(bob, first)],
    ["another agent's lead was linked", link(ann, theirs)],
    ["another agent's client was linked", link(other, second)],
    ['a link was written in another name', link(ann, second).replace(`('${a}'`, `('${b}'`)],
    ['the lead of a link was changed', `UPDATE public.contact_leads SET lead_id = '${second}';`],
    ["a link was moved to another agent's client", `UPDATE public.contact_leads SET contact_id = '${other}';`],
  ]) {
    try {
      run(sql);
      out.push(what);
    } catch {
      // Refused, as it should be.
    }
  }
  const copied = run(`${link(bob, second)} SELECT 'got:' || count(*) FROM public.contacts WHERE encrypted_email IS NOT NULL OR encrypted_phone IS NOT NULL;`);
  if (!copied.includes('got:0')) out.push("linking a lead copied its contact details to the client");
  const [anon] = q("SELECT has_table_privilege('anon', 'public.contact_leads', 'SELECT')::text;");
  if (anon !== 'false') out.push('anon can read contact_leads');
  return out;
});

// ---------------------------------------------------------------------------
// US-716: enquiry touches move the client (20261223000716).
//
//     Asserted: a call, text, email or meeting the agent logs on a linked
//     enquiry moves last_contacted_at forward and never back; a note, what the
//     visitor sent, the "new lead" email to the agent and a teammate's call do
//     not; an error in it never costs the activity; taking an entry back takes
//     the date back, whichever log it is in, but deleting the lead does not;
//     and linking an enquiry already called brings that call with it.
// ---------------------------------------------------------------------------
check("US-716: being in touch about an enquiry moves its client's last contact", () => {
  const out = [];
  const id = (n) => `00000000-0000-4000-8000-0000007160${n}`;
  const [a, b, client, lead, spare] = ['0a', '0b', 'c1', 'd1', 'd2'].map(id);
  const day = (n) => `2026-05-${String(n).padStart(2, '0')} 12:00+00`;
  const setup = `
    INSERT INTO auth.users (id, email) VALUES ('${a}', 'tch-a@example.test'), ('${b}', 'tch-b@example.test');
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.leads (id, user_id, assigned_to, name, lead_type) VALUES
      ('${lead}', '${a}', '${b}', 'Ann', 'buyer'), ('${spare}', '${a}', NULL, 'Ann', 'seller');
    SET LOCAL session_replication_role = origin;
    INSERT INTO public.contacts (id, user_id, first_name, lead_id, last_contacted_at) VALUES
      ('${client}', '${a}', 'Ann', '${lead}', '${day(10)}');`;
  const as = (user) => `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${user}';`;
  const log = (type, at, { on = lead, by = a, metadata = '{}' } = {}) =>
    `INSERT INTO public.lead_activities (lead_id, user_id, activity_type, activity_at, metadata)
     VALUES ('${on}', '${by}', '${type}', '${day(at)}', '${metadata}');`;
  const touch = (at) =>
    `INSERT INTO public.contact_interactions (user_id, contact_id, kind, occurred_at) VALUES ('${a}', '${client}', 'call', '${day(at)}');`;
  const expect = (what, sql, want) => {
    let got;
    try {
      got = q(`BEGIN; ${setup} ${sql} RESET ROLE;
        SELECT 'got:' || coalesce(extract(day FROM last_contacted_at AT TIME ZONE 'UTC')::int::text, 'none')
          || '/' || (SELECT count(*) FROM public.lead_activities WHERE lead_id IN ('${lead}', '${spare}') AND activity_at >= '${day(1)}' AND activity_at < '${day(31)}')
          FROM public.contacts WHERE id = '${client}'; ROLLBACK;`)
        .find((line) => line.startsWith('got:'))
        ?.slice(4);
    } catch (e) {
      got = String(e.stderr || e.message);
    }
    if (got !== want) out.push(`${what}: got "${got}", expected "${want}"`);
  };
  for (const type of ['call', 'sms', 'email', 'meeting']) expect(`a ${type}`, as(a) + log(type, 20), '20/1');
  expect('an earlier call', as(a) + log('call', 5), '10/1');
  expect('a note', as(a) + log('note', 20), '10/1');
  expect('what the visitor sent', log('form_submission', 20), '10/1');
  expect('the email that told the agent about the lead', log('email', 20, { metadata: '{"source":"notify-lead"}' }), '10/1');
  expect("a teammate's call", log('call', 20, { by: b }), '10/1');
  expect('a call undone', `${as(a)} ${log('call', 20)} DELETE FROM public.lead_activities WHERE activity_at = '${day(20)}';`, 'none/0');
  expect(
    'a call undone, with an earlier one in each log',
    `${as(a)} ${log('call', 12)} ${touch(14)} ${log('call', 20)} DELETE FROM public.lead_activities WHERE activity_at = '${day(20)}';`,
    '14/1'
  );
  expect(
    'a touch undone, with an earlier call on the enquiry',
    `${as(a)} ${log('call', 12)} ${touch(14)} DELETE FROM public.contact_interactions WHERE contact_id = '${client}';`,
    '12/1'
  );
  expect('an entry that did not set the date undone', `${as(a)} ${log('call', 5)} DELETE FROM public.lead_activities;`, '10/0');
  expect('the enquiry deleted', `${as(a)} ${log('call', 20)} DELETE FROM public.leads WHERE id = '${lead}';`, '20/0');
  expect(
    'an enquiry linked after a call on it',
    `${as(a)} ${log('call', 20, { on: spare })} INSERT INTO public.contact_leads (user_id, contact_id, lead_id) VALUES ('${a}', '${client}', '${spare}');`,
    '20/1'
  );
  expect(
    'a client whose record cannot be updated',
    `ALTER TABLE public.contacts ADD CONSTRAINT us716_stuck CHECK (last_contacted_at < '${day(15)}'); ${as(a)} ${log('call', 20)}`,
    '10/1'
  );
  return out;
});

// ---------------------------------------------------------------------------
// US-743: unlink_client_enquiry() (20261223000743).
//
//     Asserted: only the enquiry named leaves; contacts.lead_id moves to the
//     earliest other one or to nothing; last contact goes back only when the
//     enquiry set it; its appointments and the meeting one logged go with it,
//     but not a deal's; nobody unlinks another agent's.
// ---------------------------------------------------------------------------
check('US-743: an enquiry linked to the wrong client can be unlinked', () => {
  const out = [];
  const id = (n) => `00000000-0000-4000-8000-0000007430${n}`;
  const [a, b, client, first, second, deal] = ['0a', '0b', 'c1', 'd1', 'd2', 'e1'].map(id);
  const day = (n) => `2026-05-${String(n).padStart(2, '0')} 12:00+00`;
  const as = (user) => `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${user}';`;
  const setup = `
    INSERT INTO auth.users (id, email) VALUES ('${a}', 'unl-a@example.test'), ('${b}', 'unl-b@example.test');
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.leads (id, user_id, name, lead_type) VALUES
      ('${first}', '${a}', 'Ann', 'buyer'), ('${second}', '${a}', 'Bea', 'seller');
    SET LOCAL session_replication_role = origin;
    INSERT INTO public.contacts (id, user_id, first_name, lead_id, last_contacted_at) VALUES
      ('${client}', '${a}', 'Ann', '${first}', '${day(2)}');
    INSERT INTO public.deals (id, user_id, side, stage, contact_id) VALUES
      ('${deal}', '${a}', 'buy', 'touring', '${client}');
    ${as(a)}
    INSERT INTO public.contact_leads (user_id, contact_id, lead_id) VALUES ('${a}', '${client}', '${second}');`;
  const call = (lead, at) =>
    `INSERT INTO public.lead_activities (lead_id, user_id, activity_type, activity_at) VALUES ('${lead}', '${a}', 'call', '${day(at)}');`;
  const touch = (at) =>
    `INSERT INTO public.contact_interactions (user_id, contact_id, kind, occurred_at) VALUES ('${a}', '${client}', 'call', '${day(at)}');`;
  const showing = (lead, onDeal = 'NULL') =>
    `INSERT INTO public.appointments (user_id, lead_id, contact_id, deal_id, kind, starts_at, ends_at, status)
     VALUES ('${a}', '${lead}', '${client}', ${onDeal}, 'showing', '${day(20)}', '2026-05-20 13:00+00', 'completed');`;
  const unlink = (lead) => `SELECT public.unlink_client_enquiry('${client}', '${lead}');`;
  // links | lead_id | last contact | client's meetings | leads' meetings | client's appointments
  const expect = (what, sql, want) => {
    let got;
    try {
      got = q(`BEGIN; ${setup} ${sql} RESET ROLE;
        SELECT 'got:' || concat_ws('|',
          (SELECT string_agg(right(lead_id::text, 2), ',' ORDER BY lead_id) FROM public.contact_leads WHERE contact_id = c.id),
          coalesce(right(c.lead_id::text, 2), '-'),
          coalesce(extract(day FROM c.last_contacted_at AT TIME ZONE 'UTC')::int::text, 'none'),
          (SELECT count(*) FROM public.contact_interactions WHERE contact_id = c.id AND kind = 'meeting'),
          (SELECT count(*) FROM public.lead_activities WHERE lead_id IN ('${first}', '${second}') AND activity_type = 'meeting'),
          (SELECT count(*) FROM public.appointments WHERE contact_id = c.id))
          FROM public.contacts c WHERE c.id = '${client}'; ROLLBACK;`)
        .find((line) => line.startsWith('got:'))
        ?.slice(4);
    } catch (e) {
      got = String(e.stderr || e.message);
    }
    if (got !== want) out.push(`${what}: got "${got}", expected "${want}"`);
  };
  expect('the later enquiry', unlink(second), 'd1|d1|2|0|0|0');
  expect('the first enquiry', unlink(first), 'd2|d2|2|0|0|0');
  expect('both', unlink(first) + unlink(second), '-|2|0|0|0');
  expect('one that set last contact', call(second, 20) + touch(10) + unlink(second), 'd1|d1|10|0|0|0');
  expect('one called before a later touch', call(second, 10) + touch(20) + unlink(second), 'd1|d1|20|0|0|0');
  expect('a completed showing on it', touch(10) + showing(second) + unlink(second), 'd1|d1|10|0|1|0');
  expect('a completed showing on the other enquiry', showing(first) + unlink(second), 'd1|d1|20|1|0|1');
  expect("a deal's appointment", showing(second, `'${deal}'`) + unlink(second), 'd1|d1|20|1|0|1');
  expect(
    'the showing linked again',
    `${showing(second)} ${unlink(second)} INSERT INTO public.contact_leads (user_id, contact_id, lead_id) VALUES ('${a}', '${client}', '${second}');`,
    'd1,d2|d1|20|0|1|1'
  );
  expect("another agent's", `RESET ROLE; ${as(b)} ${unlink(second)} DELETE FROM public.contact_leads;`, 'd1,d2|d1|2|0|0|0');
  const [anon] = q("SELECT has_function_privilege('anon', 'public.unlink_client_enquiry(uuid, uuid)', 'EXECUTE')::text;");
  if (anon !== 'false') out.push('anon can call unlink_client_enquiry');
  return out;
});

check('US-161: a new agent starts on Street Sign, and an existing theme is not rewritten', () => {
  const out = [];
  const [before, after] = ['161a1610-0000-4000-8000-000000000001', '161a1610-0000-4000-8000-000000000002'];
  const rows = q(`BEGIN;
    ALTER TABLE public.profiles ALTER COLUMN theme SET DEFAULT 'default';
    INSERT INTO auth.users (id, email) VALUES ('${before}', 'before161@example.test');
    ${readFileSync('supabase/migrations/20261224000161_new_agents_start_with_street_sign.sql', 'utf8')}
    INSERT INTO auth.users (id, email) VALUES ('${after}', 'after161@example.test');
    SELECT 'r:' || theme FROM public.profiles WHERE id IN ('${before}', '${after}') ORDER BY id;
    ROLLBACK;`).filter((r) => r.startsWith('r:'));
  if (rows.join() !== 'r:default,r:street-sign') out.push(`got ${rows.join()}`);
  return out;
});

// US-124: nothing read the feature flags, so the table went with their panel.
check('The feature flags table is gone', () =>
  q("SELECT 'public.feature_flags still exists' WHERE to_regclass('public.feature_flags') IS NOT NULL;")
);

// ---------------------------------------------------------------------------
// 13. Every bucket named in storage.from() must be created by a migration.
//     There are no storage.buckets rows and no storage.objects policies in the
//     applied schema at all — bucket creation lives only in the unapplied
//     archive, another US-060 casualty. Three different names are in use for
//     listing photos ('listings', 'listing-images', archived 'listing-photos'),
//     so at least one upload path writes to a bucket that does not exist.
//     US-075 owns the fix; this check is a NOTE until then so it can land
//     blocking the moment that story does.
// ---------------------------------------------------------------------------
{
  const declared = new Set(q(`SELECT id FROM storage.buckets;`));
  const referenced = new Set();
  for (const file of sourceFiles(['src', 'supabase/functions'])) {
    const text = stripComments(readFileSync(file, 'utf8'));
    for (const m of text.matchAll(/storage\s*\.\s*from\(\s*['"]([a-z0-9_-]+)['"]/g)) {
      referenced.add(m[1]);
    }
  }
  const missing = [...referenced].filter((b) => !declared.has(b)).sort();
  if (missing.length) {
    notes.push(
      `US-075: ${missing.length} storage bucket(s) referenced in code but created by no migration: ${missing.join(', ')}`
    );
  }
}

console.log();
for (const n of notes) console.log(`note  ${n}`);

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll schema checks passed.');
