/**
 * Emails to an agent who signed up and stopped (US-702). Called by
 * scheduled-maintenance every hour, off unless ACTIVATION_NUDGES_ENABLED is
 * 'true'.
 *
 * At most two per agent: one from day 3 after signing up, one from day 7. Each
 * names the next step of the dashboard's own checklist
 * (_shared/profile-completion.ts).
 *
 * Who is left out:
 *  - anyone who signed up 14 or more days ago, always. So switching this on, or
 *    bringing the job back after an outage, never reaches a long-standing
 *    agent. Age comes from the `signed_up` row in activation_events, which
 *    agents cannot write and which the backfill dated from the account itself.
 *  - anyone who did not agree to these emails, at signup or in Settings (US-745,
 *    profiles.setup_tips_agreed_at). Nobody is assumed to have: a database
 *    without that column emails nobody.
 *  - anyone who finished every step, turned the tips off in Settings, asked for
 *    their account to be deleted, never confirmed their address, or whose
 *    address is in email_suppressions (unsubscribed, bounced, complained).
 *
 * Exactly once. The claim (activation_nudges, unique per agent and nudge) is
 * made before the send, so overlapping runs cannot both send. If the send then
 * fails the claim is KEPT and that nudge is never tried again: a timeout does
 * not say whether the message went out, and a lost tip costs the agent less
 * than the same email twice. The failure is reported. So that an outage at the
 * mail provider does not use up everybody's nudge, the run stops after
 * {@link MAX_FAILURES_IN_A_ROW} failures in a row; the rest are unclaimed and
 * go out next hour.
 *
 * The two windows do not touch (3 to 6 days, 7 to 14) and the second waits
 * three days after the first, so an agent never gets both together.
 *
 * Night: with a time zone, the chaser's quiet hours. Without one, only between
 * 17:00 and 23:00 UTC, which is daytime from Hawaii to the US east coast.
 *
 * No Deno globals here, so it runs under vitest.
 */
import {
  buildCompletionSteps,
  nextCompletionStep,
  type CompletionCounts,
  type CompletionProfile,
  type CompletionStep,
} from '../_shared/profile-completion.ts';
import { wantsSetupTips } from '../_shared/setup-tips-consent.ts';
import { normalizeTimeZone } from '../_shared/timeZone.ts';
import { inQuietHours } from './overdue.ts';

export type Nudge = 1 | 2;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Days since signing up in which each nudge may be sent: from, up to but not including. */
export const NUDGE_WINDOWS: Record<Nudge, readonly [number, number]> = { 1: [3, 6], 2: [7, 14] };
/** An agent who signed up this long ago is never nudged. */
export const MAX_AGE_DAYS = NUDGE_WINDOWS[2][1];
const MIN_GAP_MS = 3 * DAY_MS;

const NO_ZONE_FROM_UTC = 17;
const NO_ZONE_UNTIL_UTC = 23;

export const PAGE_SIZE = 200;
/** Emails per run. The first run after switching this on may find more; they wait an hour. */
export const MAX_PER_RUN = 100;
export const MAX_FAILURES_IN_A_ROW = 3;

export interface Signup {
  /** activation_events.id, for paging. */
  id: string;
  user_id: string;
  occurred_at: string;
}

export interface NudgeProfile extends CompletionProfile {
  id: string;
  full_name: string | null;
  notification_preferences: Record<string, unknown> | null;
  timezone?: string | null;
  /** When they agreed to these emails (US-745); null or absent = they did not. */
  setup_tips_agreed_at?: string | null;
}

export interface ClaimedNudge {
  user_id: string;
  nudge: number;
  claimed_at: string;
}

export interface NudgeMessage {
  userId: string;
  email: string;
  fullName: string | null;
  nudge: Nudge;
  step: CompletionStep;
}

/** Every method throws on error; a failed read must never look like "none". */
export interface NudgeStore {
  /** `signed_up` rows after `afterId`, in id order, that happened in (from, to]. */
  listSignups(from: string, to: string, afterId: string | null, limit: number): Promise<Signup[]>;
  listNudges(userIds: string[]): Promise<ClaimedNudge[]>;
  listProfiles(userIds: string[]): Promise<NudgeProfile[]>;
  listPendingDeletions(userIds: string[]): Promise<Set<string>>;
  countContent(userId: string): Promise<CompletionCounts>;
  /** A confirmed address that has not opted out, or null. */
  reachableEmail(userId: string): Promise<string | null>;
  /** 'duplicate' when another run already has this nudge. */
  claim(userId: string, nudge: Nudge, step: string): Promise<'claimed' | 'duplicate'>;
  send(message: NudgeMessage): Promise<{ ok: boolean; error?: string }>;
  markSent(userId: string, nudge: Nudge): Promise<void>;
}

export interface NudgeReport {
  /** Agents who signed up recently enough to be considered. */
  recentSignups: number;
  first: number;
  second: number;
  waitingForDaytime: number;
  /** Never agreed to setup emails (US-745). */
  notAgreed: number;
  /** Turned off in Settings, leaving, or an address we may not or cannot email. */
  optedOut: number;
  finished: number;
  /** Due, but past this run's limit or after repeated failures. */
  leftForNextRun: number;
  errors: string[];
}

export function nudgeDue(signedUpAt: string, claimed: readonly ClaimedNudge[], now: Date): Nudge | null {
  const age = (now.getTime() - new Date(signedUpAt).getTime()) / DAY_MS;
  for (const nudge of [1, 2] as const) {
    const [from, until] = NUDGE_WINDOWS[nudge];
    if (!(age >= from && age < until) || claimed.some((c) => c.nudge === nudge)) continue;
    const tooSoon = claimed.some((c) => now.getTime() - new Date(c.claimed_at).getTime() < MIN_GAP_MS);
    return tooSoon ? null : nudge;
  }
  return null;
}

export function isDaytime(now: Date, timeZone: string | null | undefined): boolean {
  if (normalizeTimeZone(timeZone)) return !inQuietHours(now, timeZone);
  const hour = now.getUTCHours();
  return hour >= NO_ZONE_FROM_UTC && hour < NO_ZONE_UNTIL_UTC;
}

export interface NudgeReadiness {
  ready: boolean;
  /** Not ready because nobody turned it on, as opposed to turned on and incomplete. */
  switchedOff: boolean;
  /** Why not; empty when ready. */
  reason: string;
}

/** Whether anything may be sent. Switched off is normal; switched on but incomplete is a fault to report. */
export function nudgeReadiness(env: {
  enabled: string | undefined;
  address: string | undefined;
  secret: string | undefined;
  resendKey: string | undefined;
}): NudgeReadiness {
  if (env.enabled !== 'true') {
    return { ready: false, switchedOff: true, reason: "ACTIVATION_NUDGES_ENABLED is not 'true'" };
  }
  const missing = [
    !env.address && 'COMPANY_POSTAL_ADDRESS',
    !env.secret && 'PII_ENCRYPTION_KEY',
    !env.resendKey && 'RESEND_API_KEY',
  ].filter(Boolean);
  return missing.length === 0
    ? { ready: true, switchedOff: false, reason: '' }
    : { ready: false, switchedOff: false, reason: `${missing.join(' and ')} not set` };
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function sendNudges(store: NudgeStore, { now }: { now: Date }): Promise<NudgeReport> {
  const report: NudgeReport = {
    recentSignups: 0, first: 0, second: 0, waitingForDaytime: 0, notAgreed: 0, optedOut: 0, finished: 0, leftForNextRun: 0, errors: [],
  };
  const from = new Date(now.getTime() - MAX_AGE_DAYS * DAY_MS).toISOString();
  const to = new Date(now.getTime() - NUDGE_WINDOWS[1][0] * DAY_MS).toISOString();
  let claims = 0;
  let failuresInARow = 0;

  let after: string | null = null;
  let more = true;
  while (more) {
    const page: Signup[] = await store.listSignups(from, to, after, PAGE_SIZE);
    more = page.length === PAGE_SIZE;
    if (page.length === 0) break;
    after = page[page.length - 1].id;
    report.recentSignups += page.length;

    const ids = page.map((s) => s.user_id);
    const [claimed, profiles, leaving] = await Promise.all([
      store.listNudges(ids),
      store.listProfiles(ids),
      store.listPendingDeletions(ids),
    ]);
    const profileOf = new Map(profiles.map((p) => [p.id, p]));

    for (const signup of page) {
      const userId = signup.user_id;
      const nudge = nudgeDue(signup.occurred_at, claimed.filter((c) => c.user_id === userId), now);
      const profile = profileOf.get(userId);
      // No profile: the account went between the two reads.
      if (!nudge || !profile) continue;
      if (!profile.setup_tips_agreed_at) {
        report.notAgreed++;
        continue;
      }
      if (!wantsSetupTips(profile) || leaving.has(userId)) {
        report.optedOut++;
        continue;
      }
      try {
        const step = nextCompletionStep(buildCompletionSteps(profile, await store.countContent(userId)));
        if (!step) {
          report.finished++;
          continue;
        }
        if (!isDaytime(now, profile.timezone)) {
          report.waitingForDaytime++;
          continue;
        }
        if (claims >= MAX_PER_RUN || failuresInARow >= MAX_FAILURES_IN_A_ROW) {
          report.leftForNextRun++;
          continue;
        }
        const email = await store.reachableEmail(userId);
        if (!email) {
          report.optedOut++;
          continue;
        }
        if ((await store.claim(userId, nudge, step.id)) === 'duplicate') continue;
        claims++;

        const sent = await store
          .send({ userId, email, fullName: profile.full_name, nudge, step })
          .catch((error) => ({ ok: false, error: messageOf(error) }));
        if (!sent.ok) {
          failuresInARow++;
          report.errors.push(`agent ${userId.slice(0, 8)}: ${sent.error ?? 'send failed'} (not retried)`);
          continue;
        }
        failuresInARow = 0;
        if (nudge === 1) report.first++;
        else report.second++;
        await store.markSent(userId, nudge);
      } catch (error) {
        report.errors.push(`agent ${userId.slice(0, 8)}: ${messageOf(error)}`);
      }
    }
  }
  return report;
}

export function summarizeNudgeReport(r: NudgeReport): string {
  return (
    `sent ${r.first} first and ${r.second} second setup emails; ${r.waitingForDaytime} waiting for daytime, ` +
    `${r.notAgreed} did not agree to them, ${r.finished} finished setting up, ${r.optedOut} not emailable, ${r.leftForNextRun} left for the next run`
  );
}
