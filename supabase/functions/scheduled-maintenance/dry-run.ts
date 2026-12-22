/**
 * What the hourly job would do, without doing it (US-698).
 *
 * The job failed on every run it ever had, so its first success also handles
 * everything that has been waiting: digests, unanswered leads, account
 * deletions that came due months ago. This lets the owner see the size of that
 * first.
 *
 * Nothing here can write, send or delete, for three separate reasons:
 *
 *  1. The tasks' own rules (chaseOverdueLeads, runDigests) run over a store
 *     whose claims and sends are counters defined in this file. The counts
 *     are therefore what a real run would have done, not an estimate.
 *  2. Only named reads are taken from the real stores (pick), so their writes
 *     are not reachable from the store the rules are given.
 *  3. The database client is built with {@link readOnlyFetch}, which refuses
 *     every request that is not a GET or HEAD of a table, or the one storage
 *     request that lists a folder. That also rules out database functions,
 *     reading or changing a stored file, and the auth API.
 *
 * Email addresses are never read, and the report is counts: no name, address
 * or id. It is printed in a workflow log.
 *
 * No Deno globals here, so it runs under vitest.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { supabaseDeletionStore, type DeletionStore } from '../_shared/account-deletion.ts';
import { countAccountFiles, supabaseAccountFileStore, type AccountFileStore } from '../_shared/account-files.ts';
import {
  MAX_EXPORTS_PER_RUN,
  STALE_PROCESSING_MS,
  supabaseExportQueueStore,
  type ExportQueueStore,
} from '../_shared/gdpr-export-queue.ts';
import { MAINTENANCE_HASH_LIMIT } from '../_shared/contact-lookup-hashes.ts';
import { isMissingColumn, supabaseDigestStore } from './digest-store.ts';
import { digestSchedule, runDigests, type DigestStore } from './digests.ts';
import { chaseOverdueLeads, type OverdueStore } from './overdue.ts';
import { supabaseOverdueStore } from './overdue-store.ts';
import { sendNudges, type NudgeReadiness, type NudgeStore } from './nudges.ts';
import { supabaseNudgeStore } from './nudge-store.ts';
import { previewDrips, type DripReadiness, type DripReads } from './drips.ts';
import { supabaseDripReads } from './drip-store.ts';
import { supabaseDueStepReads } from './workflow-store.ts';
import { previewDueSteps, type DueStepReads } from './workflow-preview.ts';
import { CLEANUP_FUNCTIONS, type TaskResult } from './request.ts';

const OVERDUE_READS = ['listCandidates', 'listChasedLeadIds', 'listHeldChases', 'listStillWaiting'] as const;
const DIGEST_READS = [
  'listProfiles',
  'listClaimed',
  'listNewLeads',
  'listDueTasks',
  'listKeyDates',
  'listDueClients',
  'listAppointments',
  'weeklyStats',
  'hasCompletedRun',
] as const;
const NUDGE_READS = ['listSignups', 'listNudges', 'listProfiles', 'listPendingDeletions', 'countContent'] as const;

export interface AgentSettings {
  preferences: Record<string, unknown> | null;
  timeZone: string | null;
}

/** Everything a dry run reads. */
export interface DryRunReads {
  overdue: Pick<OverdueStore, (typeof OVERDUE_READS)[number]>;
  digests: Pick<DigestStore, (typeof DIGEST_READS)[number]>;
  deletions: Pick<DeletionStore, 'dueDeletions' | 'liveSubscriptionIds'>;
  files: Pick<AccountFileStore, 'listErasedAccounts' | 'listFiles'>;
  exports: Pick<ExportQueueStore, 'listQueued' | 'listExpired'>;
  nudges: Pick<NudgeStore, (typeof NUDGE_READS)[number]>;
  workflows: DueStepReads;
  drips: DripReads;
  /** Notification settings and zone, without the address. */
  agentSettings(userIds: string[]): Promise<Map<string, AgentSettings>>;
  countUnhashedContacts(): Promise<number>;
}

export interface DryRunOptions {
  now: Date;
  siteUrl: string;
  digestTimes: { hourUtc: number; catchUpHours: number; force: boolean };
  stripeConfigured: boolean;
  hashKeyConfigured: boolean;
  nudges: NudgeReadiness;
  drips: DripReadiness;
  /** RESEND_API_KEY and PII_ENCRYPTION_KEY are both set. */
  clientEmailConfigured: boolean;
}

export interface DryRunTask extends TaskResult {
  counts: Record<string, number>;
}

export interface DryRunReport {
  dry_run: true;
  results: DryRunTask[];
  failed: number;
}

/** Rows read when counting a queue; a longer one is reported as "at least". */
const COUNT_LIMIT = 1000;

/** Reserved by RFC 2606, so it can never be somebody's address. */
const PLACEHOLDER = 'dry-run@example.invalid';

function pick<T, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const key of keys) out[key] = source[key];
  return out;
}

/**
 * A fetch that can only read a table through PostgREST, or list a storage
 * folder (a POST, though it only reads). Everything else rejects before a
 * connection is made.
 */
export function readOnlyFetch(fetchImpl: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : null;
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const url = new URL(request ? request.url : String(input));
    const readsTable = (method === 'GET' || method === 'HEAD') && /\/rest\/v1\/[a-z0-9_]+$/.test(url.pathname);
    const listsFolder = method === 'POST' && /\/storage\/v1\/object\/list\/[a-z0-9-]+$/.test(url.pathname);
    if (!readsTable && !listsFolder) {
      throw new Error(`dry run refused ${method} ${url.pathname}`);
    }
    return await fetchImpl(input, init);
  };
}

const refuseToSend = () => Promise.reject(new Error('dry run refused to send an email'));
const refuseToDecrypt = () => Promise.reject(new Error('dry run refused to decrypt'));

/** The real reads, over a client built with {@link readOnlyFetch}. */
export function dryRunReads(db: SupabaseClient): DryRunReads {
  let hasTimezone = true;
  return {
    overdue: pick(supabaseOverdueStore(db, refuseToSend), OVERDUE_READS),
    digests: pick(supabaseDigestStore(db, refuseToSend), DIGEST_READS),
    deletions: pick(supabaseDeletionStore(db), ['dueDeletions', 'liveSubscriptionIds']),
    files: pick(supabaseAccountFileStore(db), ['listErasedAccounts', 'listFiles']),
    exports: pick(supabaseExportQueueStore(db, { decrypt: refuseToDecrypt, sendEmail: refuseToSend }), [
      'listQueued',
      'listExpired',
    ]),
    nudges: pick(
      // The settings are only used to compose an email, which this never does.
      supabaseNudgeStore(db, { siteUrl: '', functionsUrl: '', secret: '', address: '' }, refuseToSend),
      NUDGE_READS
    ),
    workflows: supabaseDueStepReads(db),
    drips: supabaseDripReads(db, { addresses: false }),
    async agentSettings(userIds) {
      const read = (columns: string) => db.from('profiles').select(columns).in('id', userIds);
      let result = hasTimezone ? await read('id, notification_preferences, timezone') : null;
      if (result?.error && isMissingColumn(result.error)) hasTimezone = false;
      if (!hasTimezone) result = await read('id, notification_preferences');
      if (result!.error) throw new Error(result!.error.message);
      const out = new Map<string, AgentSettings>();
      const rows = (result!.data ?? []) as unknown as {
        id: string;
        notification_preferences: Record<string, unknown> | null;
        timezone?: string | null;
      }[];
      for (const row of rows) {
        out.set(row.id, { preferences: row.notification_preferences, timeZone: row.timezone ?? null });
      }
      return out;
    },
    async countUnhashedContacts() {
      // Not a HEAD request: those come back without the error message.
      const { count, error } = await db
        .from('contacts')
        .select('id', { count: 'exact' })
        .is('lookup_hashed_at', null)
        .limit(1);
      if (error) throw new Error(error.message);
      return count ?? 0;
    },
  };
}

/** An error message with anything that points at a person taken out. */
export function withoutPeople(message: string): string {
  return message
    .replace(/[^\s@<>"']+@[^\s@<>"']+/g, '[address]')
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, '[id]')
    .replace(/\b(agent|lead|profiles after|held lead) [0-9a-f]{8}\b/gi, '$1 [id]')
    .slice(0, 300);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const atLeast = (n: number) => (n >= COUNT_LIMIT ? 'at least ' : '');

type Outcome = { detail: string; counts: Record<string, number>; errors?: string[] };

async function overdueLeads(reads: DryRunReads, opts: DryRunOptions): Promise<Outcome> {
  const r = await chaseOverdueLeads(
    {
      ...pick(reads.overdue, OVERDUE_READS),
      async getAgents(userIds) {
        const settings = await reads.agentSettings(userIds);
        return new Map([...settings].map(([id, s]) => [id, { ...s, email: PLACEHOLDER }]));
      },
      claim: () => Promise.resolve('claimed'),
      releaseHeld: () => Promise.resolve(true),
      sendEmail: () => Promise.resolve({ ok: true }),
    },
    { now: opts.now, siteUrl: opts.siteUrl }
  );
  return {
    detail:
      `would email ${plural(r.agentsEmailed, 'agent')} about ${plural(r.claimed - r.held + r.released, 'unanswered lead')}` +
      `, and hold ${r.held} until the agent's morning`,
    counts: {
      overdue_leads: r.claimed,
      agents_emailed: r.agentsEmailed,
      held_until_morning: r.held,
      already_chased: r.alreadyChased,
    },
    errors: r.errors,
  };
}

async function accountDeletions(reads: DryRunReads, opts: DryRunOptions): Promise<Outcome> {
  const due = await reads.deletions.dueDeletions();
  let paying = 0;
  const erasable: string[] = [];
  for (const deletion of due) {
    const pays = (await reads.deletions.liveSubscriptionIds(deletion.userId)).length > 0;
    if (pays) paying++;
    if (!pays || opts.stripeConfigured) erasable.push(deletion.userId);
  }
  const errors: string[] = [];
  /** A file count, with what could not be counted reported rather than left out quietly. */
  const countFiles = async (userIds: string[]) => {
    let files = 0;
    for (const userId of userIds) {
      try {
        files += await countAccountFiles(reads.files, userId);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    return files;
  };
  const files = await countFiles(erasable);
  let left = 0;
  try {
    left = await countFiles((await reads.files.listErasedAccounts()).map((account) => account.userId));
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  const leftovers = left ? `; ${plural(left, 'file')} of accounts already erased would also be removed` : '';
  const oldestDays = Math.max(
    0,
    ...due.map((d) => Math.floor((opts.now.getTime() - new Date(d.scheduledFor).getTime()) / 86_400_000))
  );
  const billing = !paying
    ? ''
    : opts.stripeConfigured
      ? `; ${plural(paying, 'live subscription')} would be cancelled at Stripe first`
      : `; ${paying} would be held back, because STRIPE_SECRET_KEY is not set and their subscription cannot be cancelled`;
  return {
    detail: due.length
      ? `would permanently erase ${atLeast(due.length)}${plural(due.length - (opts.stripeConfigured ? 0 : paying), 'account')}` +
        `, the longest overdue by ${plural(oldestDays, 'day')}, with ${plural(files, 'uploaded file')}${billing}${leftovers}`
      : `no account deletion is due${leftovers}`,
    counts: {
      deletions_due: due.length,
      with_live_subscription: paying,
      oldest_overdue_days: oldestDays,
      files_to_remove: files,
      files_of_erased_accounts: left,
    },
    errors,
  };
}

async function dataExports(reads: DryRunReads, opts: DryRunOptions): Promise<Outcome> {
  const stale = new Date(opts.now.getTime() - STALE_PROCESSING_MS).toISOString();
  const queued = (await reads.exports.listQueued(stale, COUNT_LIMIT)).length;
  const expired = (await reads.exports.listExpired(opts.now.toISOString(), COUNT_LIMIT)).length;
  return {
    detail:
      `${atLeast(queued)}${plural(queued, 'export')} queued; this run would build and email ${Math.min(queued, MAX_EXPORTS_PER_RUN)}` +
      `, and delete ${atLeast(expired)}${plural(expired, 'expired file')}`,
    counts: { exports_queued: queued, expired_files: expired },
  };
}

async function contactHashes(reads: DryRunReads, opts: DryRunOptions): Promise<Outcome> {
  if (!opts.hashKeyConfigured) return { detail: 'would be skipped: PII_ENCRYPTION_KEY is not set', counts: {} };
  const waiting = await reads.countUnhashedContacts();
  return {
    detail: `${plural(waiting, 'contact')} waiting; this run would index ${Math.min(waiting, MAINTENANCE_HASH_LIMIT)}`,
    counts: { contacts_waiting: waiting },
  };
}

async function digests(reads: DryRunReads, opts: DryRunOptions): Promise<Outcome> {
  const { hourUtc, catchUpHours } = opts.digestTimes;
  const count = async (force: boolean) =>
    await runDigests(
      {
        ...pick(reads.digests, DIGEST_READS),
        getAgents: (userIds) =>
          Promise.resolve(new Map(userIds.map((id) => [id, { email: PLACEHOLDER, fullName: null }]))),
        // Asking needs the addresses, so it is not checked.
        isRefused: () => Promise.resolve(false),
        claim: () => Promise.resolve('claimed'),
        release: () => Promise.resolve(),
        markRunCompleted: () => Promise.resolve(),
        sendEmail: () => Promise.resolve({ ok: true }),
      },
      {
        schedule: digestSchedule(opts.now, { hour: hourUtc, catchUpHours, force }),
        scheduleFor: (timeZone, hour) =>
          digestSchedule(opts.now, { hour, catchUpHours, force, timeZone }),
        siteUrl: opts.siteUrl,
        useRunMarker: !force,
      }
    );
  // Most hours have few digests due, so one hour's number would mislead: also
  // count everyone who would get today's when their hour comes.
  const now = await count(opts.digestTimes.force);
  const today = await count(true);
  return {
    detail:
      `would send ${plural(now.sent, 'morning email')} if run now, and ${today.sent} over the whole day ` +
      `(${plural(today.profiles, 'agent')} in total). A real run also leaves out bounced addresses and spam complaints`,
    counts: { digests_due_now: now.sent, digests_due_today: today.sent, agents: today.profiles },
    errors: [...new Set([...now.errors, ...today.errors])],
  };
}

async function activationNudges(reads: DryRunReads, opts: DryRunOptions): Promise<Outcome> {
  const r = await sendNudges(
    {
      ...pick(reads.nudges, NUDGE_READS),
      // Reading the opt-outs needs the addresses, so those are not checked.
      reachableEmail: () => Promise.resolve(PLACEHOLDER),
      claim: () => Promise.resolve('claimed'),
      send: () => Promise.resolve({ ok: true }),
      markSent: () => Promise.resolve(),
    },
    { now: opts.now }
  );
  const due = r.first + r.second;
  const start = opts.nudges.ready
    ? 'would send'
    : `would send nothing, because ${opts.nudges.reason}. Otherwise it would send`;
  return {
    detail:
      `${start} up to ${plural(due, 'setup email')} if run now (${r.first} first, ${r.second} second), ` +
      `with ${r.waitingForDaytime} waiting for the agent's daytime and ${r.leftForNextRun} for the next run, ` +
      `and ${plural(r.notAgreed, 'agent')} left out for not agreeing to them. ` +
      'A real run also leaves out unsubscribed, bounced and unconfirmed addresses',
    counts: {
      nudges_due_now: due,
      first_nudges: r.first,
      second_nudges: r.second,
      waiting_for_daytime: r.waitingForDaytime,
      not_agreed: r.notAgreed,
      left_for_next_run: r.leftForNextRun,
      recent_signups: r.recentSignups,
    },
    errors:
      opts.nudges.ready || opts.nudges.switchedOff ? r.errors : [...r.errors, `switched on, but ${opts.nudges.reason}`],
  };
}

async function workflowSteps(reads: DryRunReads, opts: DryRunOptions): Promise<Outcome> {
  const rows = await reads.workflows.listDueSteps(opts.now.toISOString(), COUNT_LIMIT);
  const p = previewDueSteps(rows, opts.now);
  const start = opts.clientEmailConfigured
    ? 'would send'
    : 'would run nothing, because RESEND_API_KEY or PII_ENCRYPTION_KEY is not set. Otherwise it would send';
  return {
    detail: p.due
      ? `${atLeast(p.due)}${plural(p.due, 'workflow')} with a step due; ${start} up to ${plural(p.emails, 'client email')}, ` +
        `add or change ${plural(p.tasksAndUpdates, 'task or lead', 'tasks and leads')}, and stop ${p.tooLate} whose step is more ` +
        "than 3 days late. A real run also holds emails until the agent's daytime, and stops for anyone who unsubscribed, " +
        'never agreed to email, or whose lead is closed'
      : 'no workflow step is due',
    counts: {
      workflow_steps_due: p.due,
      client_emails: p.emails,
      tasks_and_lead_changes: p.tasksAndUpdates,
      too_late: p.tooLate,
    },
    errors: p.due && !opts.clientEmailConfigured ? ['RESEND_API_KEY or PII_ENCRYPTION_KEY is not set'] : [],
  };
}

async function dryTask(task: string, fn: () => Promise<Outcome>): Promise<DryRunTask> {
  try {
    const { detail, counts, errors = [] } = await fn();
    if (errors.length === 0) return { task, ok: true, detail, counts };
    const reasons = [...new Set(errors.map(withoutPeople))].slice(0, 3).join('; ');
    return { task, ok: false, detail: `${detail}. Could not read everything: ${reasons}`, counts };
  } catch (error) {
    const reason = withoutPeople(error instanceof Error ? error.message : String(error));
    return { task, ok: false, detail: `could not be worked out: ${reason}`, counts: {} };
  }
}

/** Counts what every task of a run at `opts.now` would do. */
export async function runDryRun(reads: DryRunReads, opts: DryRunOptions): Promise<DryRunReport> {
  const results = [
    await dryTask('overdue_leads', () => overdueLeads(reads, opts)),
    await dryTask('account_deletions', () => accountDeletions(reads, opts)),
    await dryTask('data_exports', () => dataExports(reads, opts)),
    await dryTask('contact_lookup_hashes', () => contactHashes(reads, opts)),
    ...CLEANUP_FUNCTIONS.map((task) => ({
      task,
      ok: true,
      detail: 'would run (deletes expired security and usage records)',
      counts: {},
    })),
    await dryTask('digests', () => digests(reads, opts)),
    await dryTask('activation_nudges', () => activationNudges(reads, opts)),
    await dryTask('workflow_steps', () => workflowSteps(reads, opts)),
    await dryTask('free_tool_emails', () => previewDrips(reads.drips, { now: opts.now, readiness: opts.drips })),
  ];
  return { dry_run: true, results, failed: results.filter((r) => !r.ok).length };
}
