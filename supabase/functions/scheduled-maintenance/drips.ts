/**
 * The free tools' follow-up emails (US-126). Someone who gives their address to
 * the Instagram Bio Analyzer or the listing description generator gets one
 * email on the spot and agreed to tips after it; the six that follow, over a
 * week, had never been sent because nothing ran them.
 *
 * Off until COMPANY_POSTAL_ADDRESS is set: marketing email must carry it.
 *
 * Who gets one:
 *  - Only someone whose first email went out, going by a row that only the
 *    server can write.
 *  - A series starts within {@link START_WITHIN_DAYS} days of using the tool or
 *    never. So the first run after this is switched on, or after an outage,
 *    emails nobody who used a tool long ago. A series under way goes on until
 *    the capture is two weeks old (dripLookbackDays), then stops where it is.
 *  - One email a day at most, so a late start catches up without a burst.
 *  - One series per address in those two weeks, whichever tool and however many
 *    times it was used.
 *  - Never to an address in email_suppressions (unsubscribed, bounced,
 *    complained); its series is ended.
 *  - In the US daytime, because we do not know where they are.
 *
 * Exactly once. The email is claimed by setting its row's sent_at before the
 * send, in one UPDATE that matches only an unsent row, so overlapping runs
 * cannot both send. If the send then fails the claim is kept and that email is
 * not tried again, as with the setup emails (nudges.ts): a lost tip costs less
 * than the same one twice. After {@link MAX_FAILURES_IN_A_ROW} failures in a
 * row the run stops and the rest wait an hour.
 *
 * No Deno globals here, so it runs under vitest.
 */
import {
  dripLookbackDays,
  isFinalDripEmail,
  isPastDripWindow,
  nextDueDripEmail,
  wholeDaysSince,
} from '../_shared/drip-schedule.ts';
import type { EmailOptions } from '../_shared/email.ts';
import { DRIPS, type DripList } from '../_shared/free-tool-drip.ts';
import { isDaytime } from './nudges.ts';

const DAY_MS = 86_400_000;
const LISTS = Object.keys(DRIPS) as DripList[];

/** A series that has not begun by this many days after the capture never does. */
export const START_WITHIN_DAYS = 3;
/** Under a day, so an hourly job that runs a little early still sends daily. */
const MIN_GAP_MS = 20 * 3_600_000;
export const MAX_PER_RUN = 100;
export const MAX_FAILURES_IN_A_ROW = 3;
/** Each capture can have some 14 sequence rows, and one read returns at most 1,000. */
export const PAGE_SIZE = 50;

export interface DripCapture {
  id: string;
  created_at: string;
  completed: boolean;
  /** Null in a dry run, which reads no addresses. */
  email: string | null;
}

export interface SentDripEmail {
  captureId: string;
  number: number;
  sentAt: string;
}

export interface DripReads {
  /** Captures created since `since`, after `afterId`, in id order. */
  listCaptures(list: DripList, since: string, afterId: string | null, limit: number): Promise<DripCapture[]>;
  listSent(list: DripList, captureIds: string[]): Promise<SentDripEmail[]>;
}

/** Every method throws on error; a failed read must never look like "none". */
export interface DripStore extends DripReads {
  mayEmail(email: string): Promise<boolean>;
  prepare(list: DripList, number: number, captureId: string, email: string): Promise<EmailOptions>;
  /** 'taken' when another run already has this email. */
  claim(list: DripList, captureId: string, number: number, subject: string): Promise<'claimed' | 'taken'>;
  send(email: EmailOptions): Promise<{ ok: boolean; error?: string }>;
  /** Ends a capture's series. */
  finish(list: DripList, captureId: string): Promise<void>;
}

export interface DripReadiness {
  ready: boolean;
  /** Not ready because no address is set, which is normal, not a fault. */
  switchedOff: boolean;
  reason: string;
}

export function dripReadiness(env: {
  address: string | undefined;
  secret: string | undefined;
  resendKey: string | undefined;
}): DripReadiness {
  if (!env.address) return { ready: false, switchedOff: true, reason: 'COMPANY_POSTAL_ADDRESS is not set' };
  const missing = [!env.secret && 'PII_ENCRYPTION_KEY', !env.resendKey && 'RESEND_API_KEY'].filter(Boolean);
  return missing.length === 0
    ? { ready: true, switchedOff: false, reason: '' }
    : { ready: false, switchedOff: false, reason: `${missing.join(' and ')} not set` };
}

export interface DueDrip {
  list: DripList;
  captureId: string;
  createdAt: string;
  email: string | null;
  number: number;
}

interface Candidate extends DripCapture {
  list: DripList;
  sent: SentDripEmail[];
}

/** The one email this address is due now, if any. */
function dueForAddress(captures: Candidate[], now: Date): DueDrip | null {
  const followUps = (c: Candidate) => c.sent.filter((s) => s.number !== DRIPS[c.list].firstEmail);
  const lastSent = Math.max(0, ...captures.flatMap(followUps).map((s) => new Date(s.sentAt).getTime()));
  if (now.getTime() - lastSent < MIN_GAP_MS) return null;

  const begun = captures.filter((c) => followUps(c).length > 0);
  const age = (c: Candidate) => (now.getTime() - new Date(c.created_at).getTime()) / DAY_MS;
  const capture = begun.length
    ? begun.find((c) => !c.completed)
    : captures.find(
        (c) =>
          !c.completed &&
          c.sent.some((s) => s.number === DRIPS[c.list].firstEmail) &&
          age(c) >= 1 &&
          age(c) < START_WITHIN_DAYS
      );
  if (!capture) return null;
  const { schedule } = DRIPS[capture.list];
  const days = wholeDaysSince(capture.created_at, now);
  if (isPastDripWindow(schedule, days)) return null;
  const number = nextDueDripEmail(schedule, days, capture.sent.map((s) => s.number));
  return number === undefined
    ? null
    : { list: capture.list, captureId: capture.id, createdAt: capture.created_at, email: capture.email, number };
}

/** Every email due now, oldest capture first, and how many captures were looked at. */
export async function dueDrips(store: DripReads, now: Date): Promise<{ due: DueDrip[]; recent: number }> {
  const byAddress = new Map<string, Candidate[]>();
  let recent = 0;
  for (const list of LISTS) {
    const since = new Date(now.getTime() - dripLookbackDays(DRIPS[list].schedule) * DAY_MS).toISOString();
    let after: string | null = null;
    let more = true;
    while (more) {
      const page: DripCapture[] = await store.listCaptures(list, since, after, PAGE_SIZE);
      more = page.length === PAGE_SIZE;
      if (page.length === 0) break;
      after = page[page.length - 1].id;
      recent += page.length;
      const sent = await store.listSent(list, page.map((c) => c.id));
      for (const capture of page) {
        const key = capture.email?.trim().toLowerCase() || `id:${capture.id}`;
        const group = byAddress.get(key) ?? [];
        group.push({ ...capture, list, sent: sent.filter((s) => s.captureId === capture.id) });
        byAddress.set(key, group);
      }
    }
  }
  const oldestFirst = (a: string, b: string) => new Date(a).getTime() - new Date(b).getTime();
  const due = [...byAddress.values()]
    .map((group) => dueForAddress(group.sort((a, b) => oldestFirst(a.created_at, b.created_at)), now))
    .filter((d): d is DueDrip => d !== null)
    .sort((a, b) => oldestFirst(a.createdAt, b.createdAt));
  return { due, recent };
}

export interface DripReport {
  due: number;
  sent: number;
  /** Unsubscribed, bounced or complained. */
  optedOut: number;
  waitingForDaytime: number;
  leftForNextRun: number;
  errors: string[];
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function sendDrips(store: DripStore, { now }: { now: Date }): Promise<DripReport> {
  const { due } = await dueDrips(store, now);
  const report: DripReport = {
    due: due.length, sent: 0, optedOut: 0, waitingForDaytime: 0, leftForNextRun: 0, errors: [],
  };
  if (!isDaytime(now, null)) return { ...report, waitingForDaytime: due.length };

  let claims = 0;
  let failuresInARow = 0;
  for (const { list, captureId, email, number } of due) {
    if (claims >= MAX_PER_RUN || failuresInARow >= MAX_FAILURES_IN_A_ROW) {
      report.leftForNextRun++;
      continue;
    }
    try {
      if (!email || !(await store.mayEmail(email))) {
        report.optedOut++;
        await store.finish(list, captureId);
        continue;
      }
      const message = await store.prepare(list, number, captureId, email);
      if ((await store.claim(list, captureId, number, message.subject)) === 'taken') continue;
      claims++;
      const sent = await store.send(message).catch((error) => ({ ok: false, error: messageOf(error) }));
      if (sent.ok) {
        failuresInARow = 0;
        report.sent++;
      } else {
        failuresInARow++;
        report.errors.push(`${list} capture ${captureId.slice(0, 8)}: ${sent.error ?? 'send failed'} (not retried)`);
      }
      if (isFinalDripEmail(DRIPS[list].schedule, number)) await store.finish(list, captureId);
    } catch (error) {
      report.errors.push(`${list} capture ${captureId.slice(0, 8)}: ${messageOf(error)}`);
    }
  }
  return report;
}

export function summarizeDripReport(r: DripReport): string {
  return (
    `sent ${r.sent} of ${r.due} free-tool follow-ups due; ${r.optedOut} opted out, ` +
    `${r.waitingForDaytime} waiting for the US daytime, ${r.leftForNextRun} left for the next run`
  );
}

/** The dry run's line: how many are due, reading no address. */
export async function previewDrips(
  store: DripReads,
  opts: { now: Date; readiness: DripReadiness }
): Promise<{ detail: string; counts: Record<string, number>; errors: string[] }> {
  const { due, recent } = await dueDrips(store, opts.now);
  const daytime = isDaytime(opts.now, null);
  const now = daytime ? Math.min(due.length, MAX_PER_RUN) : 0;
  const start = opts.readiness.ready
    ? 'a run now would send'
    : `nothing would go, because ${opts.readiness.reason}; otherwise a run now would send`;
  return {
    detail:
      `${due.length} free-tool follow-up ${due.length === 1 ? 'email is' : 'emails are'} due; ${start} up to ${now}` +
      (daytime ? '' : ' (they go out from 17:00 to 23:00 UTC)') +
      '. A real run also leaves out anyone who unsubscribed or whose address bounced, and sends one series to an ' +
      'address that used a tool more than once',
    counts: { drips_due: due.length, drips_now: now, recent_captures: recent },
    errors: opts.readiness.ready || opts.readiness.switchedOff ? [] : [opts.readiness.reason],
  };
}
