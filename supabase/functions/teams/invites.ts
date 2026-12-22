/**
 * Team invite tokens (US-226). Pure, so vitest can hold the contract.
 *
 * The raw token travels only in the emailed link; team_members stores its
 * SHA-256, because the roster is readable by every member of the team.
 */
import { SUPPORT_EMAIL } from '../_shared/email.ts';

export function generateInviteToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hashInviteToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function inviteAcceptUrl(siteUrl: string, teamId: string, token: string): string {
  const url = new URL('/team/accept', siteUrl);
  url.searchParams.set('team', teamId);
  url.searchParams.set('token', token);
  return url.toString();
}

export const INVITE_TOKEN_RE = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------------------
// Abuse limits (US-259)
//
// An invite sends mail from our domain to any address the caller types, with a
// team name the caller chose in the subject and body. Without limits any
// signed-in account could use it to mass-mail strangers ("Claim your refund at
// evil.example") on AgentBio's sending reputation.
// ---------------------------------------------------------------------------

/** Shape of _shared/rate-limiter.ts RateLimitConfig, kept local so this stays pure. */
interface InviteRateLimit {
  maxRequests: number;
  windowSeconds: number;
  failClosed: boolean;
}

export const INVITE_LIMITS: { perSender: InviteRateLimit; perRecipient: InviteRateLimit } = {
  // A brokerage onboarding its agents fits in a day; a spam run does not.
  perSender: { maxRequests: 20, windowSeconds: 24 * 60 * 60, failClosed: true },
  // One address cannot be hammered by re-inviting it, from one team or many.
  perRecipient: { maxRequests: 3, windowSeconds: 24 * 60 * 60, failClosed: true },
};

/** TeamPage reads an owner's team with maybeSingle(), so one is all the UI supports. */
export const MAX_TEAMS_PER_OWNER = 1;

export const MAX_TEAM_NAME_LENGTH = 80;

/** A single plain address: no display name, no list, sane length. */
export function isInvitableEmail(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const email = value.trim();
  return email.length <= 254 && /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;".]+$/.test(email);
}

export function normaliseTeamName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_TEAM_NAME_LENGTH).trim();
}

/**
 * The team name as it may appear in an invitation email: anything a mail
 * client would turn into a link — a URL with any scheme, www.*, or a bare
 * domain such as evil.example/login — is removed, so the name cannot carry a
 * phishing link in our mail.
 */
export function teamNameForEmail(name: string): string {
  const cleaned = normaliseTeamName(name)
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, ' ')
    .replace(/\bwww\.\S*/gi, ' ')
    .replace(/\S*[a-z0-9-]\.[a-z]{2,}\b\S*/gi, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'their team';
}

// ---------------------------------------------------------------------------
// Leaving a team (US-430, from US-419)
//
// 'remove' needs is_team_admin, so a plain member could not take their own
// seat back. 'leave' deletes only the caller's own accepted, non-owner row.
// ---------------------------------------------------------------------------

export interface LeaveRefusal {
  message: string;
  code: string;
  status: number;
}

/**
 * Why a leave request is refused, or null when the caller's row was removed.
 * The owner cannot leave: the team, its seats and its billing hang off
 * teams.owner_id, and nobody would be left to manage it.
 */
export function leaveTeamRefusal(outcome: {
  teamExists: boolean;
  isOwner: boolean;
  rowsRemoved: number;
}): LeaveRefusal | null {
  if (outcome.teamExists && outcome.isOwner) {
    return {
      message: 'The owner can’t leave their own team',
      code: 'OWNER_CANNOT_LEAVE',
      status: 409,
    };
  }
  if (!outcome.teamExists || outcome.rowsRemoved === 0) {
    return { message: 'You’re not a member of this team', code: 'NOT_FOUND', status: 404 };
  }
  return null;
}

/**
 * Why an owner cannot close their team, or null when they can (US-748). Only a
 * team with nobody else on it: closing one takes its members, lead rules and
 * roster with it. A pending invitation is nobody yet and does not count.
 */
export function closeTeamRefusal(team: {
  isOwner: boolean;
  otherMembers: number;
  isBilled: boolean;
}): LeaveRefusal | null {
  // The same answer whether the team is someone else's or does not exist.
  if (!team.isOwner) return { message: 'You don’t have a team to close', code: 'NOT_FOUND', status: 404 };
  if (team.otherMembers > 0) {
    return {
      message: 'Other people are on this team. Remove them first, then close it.',
      code: 'TEAM_NOT_EMPTY',
      status: 409,
    };
  }
  if (team.isBilled) {
    return {
      message: `This team has its own subscription. Email ${SUPPORT_EMAIL} to close it.`,
      code: 'TEAM_IS_BILLED',
      status: 409,
    };
  }
  return null;
}

/** How an agent is already on a team. An owner is on the team they own. */
export type TeamStanding = 'owner' | 'member';

/**
 * Why an agent cannot join, or create, another team (US-420): one team each.
 * `standing` is null when only the database's own check caught it, which is
 * two requests at the same moment.
 */
export function secondTeamRefusal(standing: TeamStanding | null, doing: 'join' | 'create'): LeaveRefusal {
  const message =
    standing === 'owner'
      ? doing === 'create'
        ? 'You already have a team.'
        : 'You have your own team, so you can’t join another one. Close yours on the Team page first, then open this invitation again.'
      : doing === 'create'
        ? 'You’re already on a team. Leave it before you create your own.'
        : 'You’re already on a team. Leave it on the Team page first, then open this invitation again.';
  return { message, code: 'ALREADY_ON_A_TEAM', status: 409 };
}

/** The refusal of assert_no_other_team() (migration 20261224000420). */
export function isSecondTeamError(error: { code?: string | null; details?: string | null } | null): boolean {
  return error?.code === '23514' && error.details === 'already_on_a_team';
}
