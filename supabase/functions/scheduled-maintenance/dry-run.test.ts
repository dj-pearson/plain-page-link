/**
 * US-698: a dry run reports the hourly job's work and does none of it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { dryRunReads, readOnlyFetch, runDryRun, withoutPeople, type DryRunOptions, type DryRunReads } from './dry-run.ts';
import { CLEANUP_FUNCTIONS, parseMaintenanceRequest } from './request.ts';
import { chaseOverdueLeads } from './overdue.ts';
import { supabaseOverdueStore } from './overdue-store.ts';
import { nudgeReadiness } from './nudges.ts';

const NOW = new Date('2026-12-21T14:17:00Z');
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OPTIONS: DryRunOptions = {
  now: NOW,
  siteUrl: 'https://agentbio.net',
  digestTimes: { hourUtc: NaN, catchUpHours: NaN, force: false },
  stripeConfigured: true,
  hashKeyConfigured: true,
  nudges: { ready: true, switchedOff: false, reason: '' },
  clientEmailConfigured: true,
  drips: { ready: true, switchedOff: false, reason: '' },
};

type Row = Record<string, unknown>;
/** An agent as the setup emails read them (US-702): only the signup, so every step is open. */
const signup = (n: number, days: number): Row => ({ id: uuid(500 + n), user_id: uuid(n), occurred_at: ago(days * 24) });
const lead = (n: number, agent: number, hours: number): Row => ({
  id: uuid(n), user_id: uuid(agent), name: `Jane Secret ${n}`, created_at: ago(hours), lead_type: 'buyer',
});

/** A run waiting at the trigger of a workflow that emails, waits, and emails again. */
const workflowStep = (hours: number): Row => {
  const nodes = [
    { id: 't', type: 'trigger', subtype: 'lead_created', config: {} },
    { id: 'a', type: 'action', subtype: 'send_email', config: { subject: 'Secret', body: 'Secret' } },
    { id: 'w', type: 'delay', subtype: 'wait', config: { duration: 1, unit: 'days' } },
    { id: 'b', type: 'action', subtype: 'send_email', config: { subject: 'Secret', body: 'Secret' } },
  ];
  const edges = nodes.slice(1).map((n, i) => ({ source: nodes[i].id, target: n.id }));
  return { node_id: 't', scheduled_for: ago(hours), workflow_executions: { status: 'pending', workflows: { nodes, edges } } };
};

/** The tables a first run in production would find, months behind. */
const TABLES: Record<string, Row[]> = {
  leads: [lead(101, 1, 5), lead(102, 1, 6), lead(103, 2, 7)],
  notifications: [],
  profiles: [
    { id: uuid(1), full_name: 'Alice Agent', notification_preferences: null, timezone: null, setup_tips_agreed_at: ago(200) },
    // 14:17 UTC is 23:17 in Tokyo: chased, but the email waits for morning.
    { id: uuid(2), full_name: 'Bob Broker', notification_preferences: null, timezone: 'Asia/Tokyo', setup_tips_agreed_at: ago(200) },
    { id: uuid(3), full_name: 'Cy Quiet', notification_preferences: { digest: 'off' }, timezone: null, setup_tips_agreed_at: ago(200) },
  ],
  account_deletion_scheduled: [
    { user_id: uuid(8), gdpr_request_id: null, scheduled_for: ago(24 * 90), created_at: ago(24 * 120) },
    { user_id: uuid(9), gdpr_request_id: null, scheduled_for: ago(24 * 2), created_at: ago(24 * 32) },
  ],
  user_subscriptions: [{ user_id: uuid(8), stripe_subscription_id: 'sub_1', status: 'active' }],
  gdpr_data_requests: [
    { id: uuid(20), user_id: uuid(1), status: 'pending', created_at: ago(900), processed_at: null },
    { id: uuid(21), user_id: uuid(2), status: 'pending', created_at: ago(800), processed_at: null },
  ],
  // One account erased earlier, its files still there (US-732).
  account_deletion_log: [{ id: uuid(70), user_id: uuid(7), deleted_at: ago(24 * 9) }],
  contacts: [{ id: uuid(30) }, { id: uuid(31) }],
  digest_log: [],
  digest_runs: [],
  lead_activities: [],
  contact_key_dates: [],
  appointments: [],
  analytics_views: [],
  analytics_events: [],
  // At 14:17 UTC: agent 1 has no zone, so waits for the US daytime; 2 is asleep
  // in Tokyo; 3 has no zone either.
  activation_events: [signup(1, 4), signup(2, 4), signup(3, 8)],
  activation_nudges: [],
  listings: [],
  testimonials: [],
  links: [],
  // One run about to email, one whose email is four days late (US-705).
  workflow_execution_queue: [workflowStep(1), workflowStep(96)],
  // Two people used a free tool: one yesterday, one before the cut-off (US-126).
  instagram_bio_email_captures: [
    { id: uuid(80), email: 'jane@x.test', created_at: ago(30), email_sequence_completed: false },
    { id: uuid(81), email: 'sam@x.test', created_at: ago(24 * 6), email_sequence_completed: false },
  ],
  instagram_bio_email_sequences: [80, 81].map((n) => ({ email_capture_id: uuid(n), sequence_number: 1, sent_at: ago(30) })),
  listing_email_captures: [],
  listing_email_sequences: [],
};

/** Files per account folder and bucket; agent 1 is not being erased. */
const FILES: Record<string, Record<string, string[]>> = {
  avatars: { [uuid(8)]: ['avatar-1.jpg', 'avatar-1-256.webp'], [uuid(1)]: ['avatar-1.jpg'] },
  'listing-photos': { [uuid(9)]: ['1.jpg'], [uuid(7)]: ['1.jpg', '2.jpg', '3.jpg'] },
};

/**
 * A PostgREST good enough for these reads, and storage's folder listing. Any
 * request that is not a read throws, as does a table nobody listed.
 */
function fakePostgrest(tables: Record<string, Row[]> = TABLES, broken: Record<string, string> = {}) {
  const requests: { method: string; url: URL }[] = [];
  const fetchImpl = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    requests.push({ method, url });
    const bucket = /^\/storage\/v1\/object\/list\/([a-z-]+)$/.exec(url.pathname)?.[1];
    if (bucket && method === 'POST') {
      const { prefix, offset } = JSON.parse(String(init?.body)) as { prefix: string; offset: number };
      if (broken[bucket]) return Promise.resolve(new Response(JSON.stringify({ message: broken[bucket] }), { status: 500 }));
      const names = offset === 0 ? (FILES[bucket]?.[prefix] ?? []) : [];
      return Promise.resolve(new Response(JSON.stringify(names.map((name) => ({ name, id: name, metadata: { size: 1 } }))), { status: 200 }));
    }
    if (method !== 'GET' && method !== 'HEAD') throw new Error(`WRITE REACHED THE DATABASE: ${method} ${url}`);
    const table = url.pathname.split('/').pop()!;
    if (broken[table]) {
      return Promise.resolve(new Response(JSON.stringify({ code: '42P01', message: broken[table] }), { status: 404 }));
    }
    let rows = tables[table];
    if (!rows) throw new Error(`unexpected table ${table}`);
    if (table === 'gdpr_data_requests' && url.searchParams.get('status') === 'eq.completed') rows = [];
    for (const [key, filter] of url.searchParams) {
      if (key === 'user_id' || key === 'id') {
        const ids = filter.startsWith('eq.') ? [filter.slice(3)] : /^in\.\((.*)\)$/.exec(filter)?.[1].split(',');
        if (ids) rows = rows.filter((r) => ids.includes(String(r[key])));
      }
    }
    const total = rows.length;
    return Promise.resolve(
      new Response(method === 'HEAD' ? null : JSON.stringify(rows), {
        status: 200,
        headers: { 'content-type': 'application/json', 'content-range': `0-${Math.max(0, total - 1)}/${total}` },
      })
    );
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, requests };
}

function readsOver(fetchImpl: typeof fetch): DryRunReads {
  const db = createClient('http://db.test', 'service-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: readOnlyFetch(fetchImpl) },
  });
  return dryRunReads(db as unknown as Parameters<typeof dryRunReads>[0]);
}

const byTask = (report: Awaited<ReturnType<typeof runDryRun>>) => Object.fromEntries(report.results.map((r) => [r.task, r]));

afterEach(() => vi.unstubAllGlobals());

describe('a dry run over the real stores', () => {
  it('counts every task and makes no request but table reads and folder listings', async () => {
    // Resend and Stripe are reached through the global fetch.
    const outside = vi.fn(() => Promise.reject(new Error('A SENDER WAS CALLED')));
    vi.stubGlobal('fetch', outside);
    const db = fakePostgrest();
    const report = await runDryRun(readsOver(db.fetchImpl), OPTIONS);
    const tasks = byTask(report);

    expect(report).toMatchObject({ dry_run: true, failed: 0 });
    expect(tasks.overdue_leads.counts).toEqual({ overdue_leads: 3, agents_emailed: 1, held_until_morning: 1, already_chased: 0 });
    expect(tasks.account_deletions.counts).toEqual({
      deletions_due: 2, with_live_subscription: 1, oldest_overdue_days: 90, files_to_remove: 3, files_of_erased_accounts: 3,
    });
    expect(tasks.account_deletions.detail).toMatch(/permanently erase 2 accounts, the longest overdue by 90 days, with 3 uploaded files;.*3 files of accounts already erased would also be removed/);
    expect(tasks.data_exports.counts).toEqual({ exports_queued: 2, expired_files: 0 });
    expect(tasks.contact_lookup_hashes.counts).toEqual({ contacts_waiting: 2 });
    // Alice's edition is due (UTC, 13:00 plus catch-up); Bob's was this morning in Tokyo; Cy opted out.
    expect(tasks.digests.counts).toEqual({ digests_due_now: 1, digests_due_today: 2, agents: 3 });
    expect(tasks.activation_nudges.counts).toEqual({
      nudges_due_now: 0, first_nudges: 0, second_nudges: 0, waiting_for_daytime: 3, not_agreed: 0, left_for_next_run: 0, recent_signups: 3,
    });
    expect(tasks.workflow_steps.counts).toEqual({ workflow_steps_due: 2, client_emails: 1, tasks_and_lead_changes: 0, too_late: 1 });
    expect(tasks.workflow_steps.detail).toMatch(/would send up to 1 client email.*stop 1 whose step is more than 3 days late/);
    expect(tasks.free_tool_emails.counts).toEqual({ drips_due: 1, drips_now: 0, recent_captures: 2 });
    for (const fn of CLEANUP_FUNCTIONS) expect(tasks[fn]).toMatchObject({ ok: true, detail: expect.stringMatching(/^would run/) });

    expect(db.requests.length).toBeGreaterThan(10);
    for (const { method, url } of db.requests) {
      if (method === 'POST') {
        expect(url.pathname).toMatch(/^\/storage\/v1\/object\/list\/[a-z-]+$/);
        continue;
      }
      expect(['GET', 'HEAD']).toContain(method);
      expect(url.pathname).toMatch(/^\/rest\/v1\/[a-z_]+$/);
    }
    expect(outside).not.toHaveBeenCalled();
  });

  it('names nobody', async () => {
    const report = JSON.stringify(await runDryRun(readsOver(fakePostgrest().fetchImpl), OPTIONS));
    expect(report).not.toMatch(/Jane|Alice|Bob|Cy|Secret|@|sub_1/);
    expect(report).not.toMatch(/00000000-0000/);
  });

  it('does not ask for an email address', async () => {
    const db = fakePostgrest();
    await runDryRun(readsOver(db.fetchImpl), OPTIONS);
    // Two columns of the free tools' tables have the word in their name and hold no address.
    const columns = (r: { url: URL }) =>
      (r.url.searchParams.get('select') ?? '').replace(/email_capture_id|email_sequence_completed/g, '');
    expect(db.requests.filter((r) => /email/i.test(columns(r)))).toEqual([]);
  });

  it('reports a missing table against its task and still counts the rest', async () => {
    const db = fakePostgrest(TABLES, { digest_log: 'relation "public.digest_log" does not exist' });
    const report = await runDryRun(readsOver(db.fetchImpl), OPTIONS);
    const tasks = byTask(report);
    expect(report.failed).toBe(1);
    expect(tasks.digests).toMatchObject({ ok: false, detail: expect.stringContaining('digest_log" does not exist') });
    expect(tasks.digests.detail).not.toMatch(/00000000/);
    expect(tasks.account_deletions.ok).toBe(true);
  });

  it('says a paying account would be held back when Stripe is not configured', async () => {
    const report = await runDryRun(readsOver(fakePostgrest().fetchImpl), { ...OPTIONS, stripeConfigured: false });
    expect(byTask(report).account_deletions.detail).toMatch(/erase 1 account,.*1 would be held back/);
    // The held account keeps its two files.
    expect(byTask(report).account_deletions.counts.files_to_remove).toBe(1);
  });

  it('is marked for checking, and still counts the rest, when a bucket cannot be read', async () => {
    const db = fakePostgrest(TABLES, { avatars: `storage is down for ${uuid(8)}` });
    const task = byTask(await runDryRun(readsOver(db.fetchImpl), OPTIONS)).account_deletions;
    expect(task).toMatchObject({ ok: false, detail: expect.stringContaining('storage is down'), counts: { deletions_due: 2 } });
    expect(task.detail).not.toMatch(/00000000/);
  });

  it('would chase exactly the leads the real run then chases', async () => {
    const inserted: string[] = [];
    const store = supabaseOverdueStore(
      createClient('http://db.test', 'k', { global: { fetch: fakePostgrest().fetchImpl } }) as unknown as Parameters<typeof supabaseOverdueStore>[0],
      () => Promise.resolve({ ok: true })
    );
    const settings = readsOver(fakePostgrest().fetchImpl);
    const real = await chaseOverdueLeads(
      {
        ...store,
        getAgents: async (ids) => new Map([...(await settings.agentSettings(ids))].map(([id, s]) => [id, { ...s, email: 'a@b.c' }])),
        claim: (n) => { inserted.push(n.data.lead_id); return Promise.resolve('claimed'); },
      },
      { now: NOW, siteUrl: OPTIONS.siteUrl }
    );
    const dry = byTask(await runDryRun(readsOver(fakePostgrest().fetchImpl), OPTIONS)).overdue_leads.counts;
    expect(dry.overdue_leads).toBe(inserted.length);
    expect(dry.agents_emailed).toBe(real.agentsEmailed);
    expect(dry.held_until_morning).toBe(real.held);
  });
});

describe('setup emails in a dry run (US-702)', () => {
  /** 18:17 UTC, daytime in the US, so the agents without a zone are due. */
  const DAY: DryRunOptions = { ...OPTIONS, now: new Date(NOW.getTime() + 4 * HOUR) };
  const nudges = async (opts: DryRunOptions, db = fakePostgrest()) =>
    byTask(await runDryRun(readsOver(db.fetchImpl), opts)).activation_nudges;

  it('counts first and second nudges with the real rules', async () => {
    const task = await nudges(DAY);
    expect(task).toMatchObject({ ok: true, counts: { nudges_due_now: 2, first_nudges: 1, second_nudges: 1, waiting_for_daytime: 1 } });
    expect(task.detail).toMatch(/^would send up to 2 setup emails if run now \(1 first, 1 second\)/);
  });

  it('leaves out agents who did not agree, and says how many (US-745)', async () => {
    const profiles = TABLES.profiles.map((p) => ({ ...p, setup_tips_agreed_at: null }));
    const task = await nudges(DAY, fakePostgrest({ ...TABLES, profiles }));
    expect(task).toMatchObject({ ok: true, counts: { nudges_due_now: 0, not_agreed: 3 } });
    expect(task.detail).toContain('3 agents left out for not agreeing');
  });

  it('counts them while switched off, and says none would go', async () => {
    const task = await nudges({ ...DAY, nudges: nudgeReadiness({ enabled: undefined, address: undefined, secret: 'k', resendKey: 'r' }) });
    expect(task).toMatchObject({ ok: true, counts: { nudges_due_now: 2 } });
    expect(task.detail).toMatch(/^would send nothing, because ACTIVATION_NUDGES_ENABLED is not 'true'/);
  });

  it('is marked for checking when switched on without a postal address', async () => {
    const task = await nudges({ ...DAY, nudges: nudgeReadiness({ enabled: 'true', address: undefined, secret: 'k', resendKey: 'r' }) });
    expect(task).toMatchObject({ ok: false, detail: expect.stringContaining('COMPANY_POSTAL_ADDRESS not set') });
  });

  it.each(['activation_events', 'activation_nudges'])('reports a missing %s and still counts the rest', async (table) => {
    const db = fakePostgrest(TABLES, { [table]: `relation "public.${table}" does not exist` });
    const report = await runDryRun(readsOver(db.fetchImpl), DAY);
    expect(report.failed).toBe(1);
    expect(byTask(report).activation_nudges).toMatchObject({
      ok: false, detail: expect.stringMatching(new RegExp(`${table}.*is a migration missing`)),
    });
  });
});

describe('workflow steps in a dry run (US-705)', () => {
  it('is marked for checking when an email is due and could not be sent', async () => {
    const report = await runDryRun(readsOver(fakePostgrest().fetchImpl), { ...OPTIONS, clientEmailConfigured: false });
    expect(byTask(report).workflow_steps).toMatchObject({ ok: false, detail: expect.stringContaining('RESEND_API_KEY') });
  });

  it('reports a missing migration', async () => {
    const db = fakePostgrest(TABLES, { workflow_execution_queue: 'relation "public.workflow_execution_queue" does not exist' });
    expect(byTask(await runDryRun(readsOver(db.fetchImpl), OPTIONS)).workflow_steps).toMatchObject({
      ok: false, detail: expect.stringContaining('is a migration missing'),
    });
  });
});

describe('a dry run handed stores that can write', () => {
  /** A full store: the reads work, everything else throws and is recorded. */
  function armed<T extends object>(reads: T, touched: string[]): T {
    return new Proxy(reads, {
      get(target, key) {
        if (key in target) return target[key as keyof T];
        return () => { touched.push(String(key)); throw new Error(`${String(key)} was called in a dry run`); };
      },
    });
  }

  it('never reaches a write, a send or a delete', async () => {
    const touched: string[] = [];
    const real = readsOver(fakePostgrest().fetchImpl);
    const report = await runDryRun(
      {
        ...real,
        overdue: armed(real.overdue, touched),
        digests: armed(real.digests, touched),
        deletions: armed(real.deletions, touched),
        files: armed(real.files, touched),
        exports: armed(real.exports, touched),
        nudges: armed(real.nudges, touched),
        workflows: armed(real.workflows, touched),
        drips: armed(real.drips, touched),
      },
      { ...OPTIONS, digestTimes: { ...OPTIONS.digestTimes, force: true } }
    );
    expect(report.failed).toBe(0);
    // Work was there to do, so a write would have happened if it could.
    expect(byTask(report).digests.counts.digests_due_now).toBeGreaterThan(0);
    expect(touched).toEqual([]);
  });

  it('exposes no writing method on the real reads', () => {
    const reads = readsOver(fakePostgrest().fetchImpl);
    const methods = [reads, reads.overdue, reads.digests, reads.deletions, reads.files, reads.exports, reads.nudges, reads.workflows, reads.drips].flatMap((o) => Object.keys(o));
    expect(methods.filter((m) => !/^(list|has|count|weeklyStats|due|live|agentSettings|overdue|digests|deletions|files$|exports|nudges$|workflows$|drips$)/.test(m))).toEqual([]);
  });
});

describe('readOnlyFetch', () => {
  const inner = vi.fn(() => Promise.resolve(new Response('[]')));
  const guarded = readOnlyFetch(inner as unknown as typeof fetch);

  it.each(['POST', 'PATCH', 'PUT', 'DELETE', 'delete'])('refuses %s', async (method) => {
    await expect(guarded('http://db.test/rest/v1/leads', { method })).rejects.toThrow(/dry run refused/);
    await expect(guarded(new Request('http://db.test/rest/v1/leads', { method }))).rejects.toThrow(/dry run refused/);
    expect(inner).not.toHaveBeenCalled();
  });

  it.each([
    'http://db.test/rest/v1/rpc/cleanup_rate_limits',
    'http://db.test/rest/v1/rpc/process_scheduled_account_deletions',
    'http://db.test/storage/v1/object/gdpr-exports/a',
    'http://db.test/storage/v1/object/list/avatars',
    'http://db.test/auth/v1/admin/users/1',
    'https://api.resend.com/emails',
  ])('refuses a GET of %s', async (url) => {
    await expect(guarded(url)).rejects.toThrow(/dry run refused/);
    expect(inner).not.toHaveBeenCalled();
  });

  it.each([
    ['POST', 'http://db.test/storage/v1/object/avatars/a.jpg'],
    ['DELETE', 'http://db.test/storage/v1/object/avatars'],
    ['DELETE', 'http://db.test/storage/v1/object/list/avatars'],
    ['POST', 'http://db.test/storage/v1/object/list/avatars/../../avatars/a.jpg'],
    ['POST', 'http://db.test/storage/v1/object/sign/gdpr-exports/a.json'],
  ])('refuses %s of %s', async (method, url) => {
    await expect(guarded(url, { method })).rejects.toThrow(/dry run refused/);
    expect(inner).not.toHaveBeenCalled();
  });

  it('stops every way supabase-js has of writing', async () => {
    const reached = vi.fn();
    const db = createClient('http://db.test', 'k', { global: { fetch: readOnlyFetch(reached as unknown as typeof fetch) } });
    const outcomes = await Promise.all([
      db.from('leads').insert({}),
      db.from('leads').update({}).eq('id', 1),
      db.from('leads').upsert({}),
      db.from('leads').delete().eq('id', 1),
      db.rpc('cleanup_rate_limits'),
      db.storage.from('gdpr-exports').remove(['a']).catch((error: unknown) => ({ error })),
    ]);
    for (const { error } of outcomes) expect(error).toBeTruthy();
    expect(reached).not.toHaveBeenCalled();
  });
});

describe('withoutPeople', () => {
  it('removes addresses and ids, and keeps the reason', () => {
    expect(withoutPeople(`agent 1a2b3c4d: duplicate for jane@x.test (${uuid(4)}): column "timezone" does not exist`)).toBe(
      'agent [id]: duplicate for [address] ([id]): column "timezone" does not exist'
    );
  });
});

describe('what was asked for', () => {
  const parse = (method: string, body = '', query = '') =>
    parseMaintenanceRequest(method, new URL(`http://f.test/scheduled-maintenance${query}`), body);

  it('runs for real only for a POST that does not mention a dry run', () => {
    expect(parse('POST')).toEqual({ dryRun: false, forceDigest: false });
    expect(parse('POST', '{}')).toEqual({ dryRun: false, forceDigest: false });
    expect(parse('POST', '{"force_digest":true}')).toEqual({ dryRun: false, forceDigest: true });
  });

  it('accepts a dry run as POST dry_run: true or as GET', () => {
    expect(parse('POST', '{"dry_run":true}')).toEqual({ dryRun: true, forceDigest: false });
    expect(parse('GET', '', '?dry_run=true')).toEqual({ dryRun: true, forceDigest: false });
  });

  it.each([
    ['a quoted true', '{"dry_run":"true"}'],
    ['a number', '{"dry_run":1}'],
    ['null', '{"dry_run":null}'],
    ['a misspelling', '{"dryRun":true}'],
    ['broken JSON', '{dry_run: true}'],
    ['an array', '[]'],
    ['a bare true', 'true'],
  ])('refuses %s rather than running for real', (_name, body) => {
    expect(parse('POST', body)).toMatchObject({ status: 400 });
  });

  it('refuses the query on a POST, and a GET without it', () => {
    expect(parse('POST', '', '?dry_run=true')).toMatchObject({ status: 400 });
    expect(parse('GET')).toMatchObject({ status: 405 });
    expect(parse('GET', '', '?dry_run=yes')).toMatchObject({ status: 405 });
  });
});

describe('index.ts', () => {
  it('leaves for a dry run before a client that can write exists', () => {
    const source = readFileSync(resolve('supabase/functions/scheduled-maintenance/index.ts'), 'utf8');
    const handler = source.slice(source.indexOf('serve(async'));
    const branch = handler.indexOf('if (asked.dryRun) {');
    const done = handler.indexOf('return successResponse(report', branch);
    const writable = handler.indexOf('const supabase = createClient(');
    expect(handler.slice(0, branch)).not.toMatch(/createClient\(/);
    expect(handler.slice(branch, done)).toMatch(/global: \{ fetch: readOnlyFetch\(\) \}/);
    expect(branch).toBeGreaterThan(-1);
    expect(done).toBeGreaterThan(branch);
    expect(writable).toBeGreaterThan(done);
  });
});

describe('the workflow', () => {
  const yaml = readFileSync(resolve('.github/workflows/scheduled-maintenance.yml'), 'utf8');
  const script = yaml.slice(yaml.indexOf('        run: |\n') + '        run: |\n'.length).replace(/^ {10}/gm, '');
  const old = JSON.stringify({ success: false });
  const report = JSON.stringify({
    success: true,
    data: { dry_run: true, failed: 0, results: [{ task: 'digests', ok: true, detail: 'would send 2 morning emails', counts: {} }] },
  });

  /** Runs the step's own shell against a local stand-in for the functions app. */
  async function step(env: Record<string, string>, answer: (method: string) => { status: number; body: string }) {
    const calls: string[] = [];
    const server = createServer((req, res) => {
      calls.push(`${req.method} ${req.url}`);
      const { status, body } = answer(req.method!);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body);
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    const cwd = mkdtempSync(join(tmpdir(), 'maintenance-'));
    try {
      const child = spawn('bash', ['-c', script], {
        cwd,
        env: {
          PATH: process.env.PATH, NO_PROXY: '*', SERVICE_ROLE_KEY: 'k',
          FUNCTIONS_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ...env,
        } as unknown as NodeJS.ProcessEnv,
      });
      let output = '';
      child.stdout.on('data', (d) => (output += d));
      child.stderr.on('data', (d) => (output += d));
      const status = await new Promise<number | null>((done) => child.on('close', done));
      return { status, output, calls };
    } finally {
      server.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  }
  const current = (method: string) => (method === 'GET' ? { status: 200, body: report } : { status: 200, body: '{}' });
  const DRY = 'GET /scheduled-maintenance?dry_run=true';
  const LIVE = 'POST /scheduled-maintenance';

  it('offers a dry run, ticked by default', () => {
    expect(yaml).toMatch(/workflow_dispatch:[\s\S]*?dry_run:[\s\S]*?type: boolean\n\s+default: true/);
  });

  it('by hand: dry unless the box is unticked', async () => {
    const dry = await step({ EVENT_NAME: 'workflow_dispatch', ASKED_DRY_RUN: 'true' }, current);
    expect(dry).toMatchObject({ status: 0, calls: [DRY] });
    expect(dry.output).toContain('digests: would send 2 morning emails');
    expect((await step({ EVENT_NAME: 'workflow_dispatch', ASKED_DRY_RUN: 'true', LIVE: 'true' }, current)).calls).toEqual([DRY]);
    expect(await step({ EVENT_NAME: 'workflow_dispatch', ASKED_DRY_RUN: 'false' }, current)).toMatchObject({ status: 0, calls: [LIVE] });
  });

  it('on the clock: dry, and red, until it is switched on', async () => {
    const off = await step({ EVENT_NAME: 'schedule', ASKED_DRY_RUN: '', LIVE: '' }, current);
    expect(off).toMatchObject({ status: 1, calls: [DRY] });
    expect(off.output).toMatch(/not switched on/);
    expect(await step({ EVENT_NAME: 'schedule', ASKED_DRY_RUN: '', LIVE: 'true' }, current)).toMatchObject({ status: 0, calls: [LIVE] });
  });

  it('cannot set off a real run on a functions app from before the dry run', async () => {
    const out = await step({ EVENT_NAME: 'workflow_dispatch', ASKED_DRY_RUN: 'true' }, (m) =>
      m === 'POST' ? { status: 200, body: '{}' } : { status: 405, body: old }
    );
    expect(out).toMatchObject({ status: 1, calls: [DRY] });
    expect(out.output).toMatch(/older than the dry run/);
  });
});
