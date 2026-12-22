/**
 * The morning email (US-230).
 *
 * The only scheduled email used to be "this lead has waited Xh". Follow-up
 * tasks and clients' birthdays and home anniversaries showed only on the
 * dashboard Overview, so an agent who did not open it that day missed them,
 * and nothing brought an agent back. This assembles one email from what needs
 * them today; scheduled-maintenance decides who gets one and when.
 *
 * Pure: the caller gathers the rows. Returns null when there is nothing worth
 * an email — an empty digest is noise.
 */
import { appointmentKindLabel } from './appointments.ts';
import { escapeHtml, type EmailOptions } from './email.ts';
import {
  describeDaysAway,
  describeOccasion,
  isReminderDue,
  keyDateKindLabel,
  upcomingKeyDates,
  type KeyDateLike,
} from './keyDates.ts';

export interface DigestLead {
  id: string;
  name: string;
  lead_type: string | null;
}

export interface DigestTask {
  /** Null for a task on a deal (US-707). */
  lead_id: string | null;
  title: string | null;
  task_due_date: string;
}

export interface DigestKeyDate extends KeyDateLike {
  person_name: string | null;
  contact_name: string | null;
}

/** A client whose stay-in-touch date has arrived (US-717). */
export interface DigestDueClient {
  first_name: string;
  last_name: string | null;
  next_touch_at: string;
}

/**
 * One of the day's appointments (US-726): when, what and with whom. Not where,
 * and not the notes: both are places an agent types a door or lockbox code,
 * and an email is kept, forwarded and shown on a locked phone.
 */
export interface DigestAppointment {
  kind: string;
  starts_at: string;
  person_name: string | null;
}

/** Clients named in one email; the rest are a count. */
export const DUE_CLIENTS_SHOWN = 5;

export interface WeeklyStats {
  views: number;
  leads: number;
  linkClicks: number;
}

export interface DigestInput {
  to: string;
  agentName: string;
  siteUrl: string;
  newLeads: DigestLead[];
  dueTasks: DigestTask[];
  keyDates: DigestKeyDate[];
  /** What is booked today, soonest first. */
  appointments?: DigestAppointment[];
  /** The agent's zone; without one no time is given, as it could be hours out. */
  timeZone?: string;
  /** Every client who is due, newest due first. */
  dueClients?: DigestDueClient[];
  /** When the previous edition looked. A client due since then is news. */
  dueClientsSince?: string;
  /** Present on the Monday edition. */
  weekly?: WeeklyStats;
  today?: Date;
}

export function buildDigest(input: DigestInput): EmailOptions | null {
  const today = input.today ?? new Date();
  const dates = upcomingKeyDates(input.keyDates, today, 30).filter(isReminderDue).slice(0, 10);
  const leads = input.newLeads.slice(0, 10);
  const tasks = input.dueTasks.slice(0, 10);
  const appointments = (input.appointments ?? []).slice(0, 20);
  const weeklyHasNews = !!input.weekly && (input.weekly.views + input.weekly.leads + input.weekly.linkClicks) > 0;

  // Clients who were already waiting are listed when there is an email, but do
  // not cause one: an agent who lets them wait would get the same email daily.
  const dueClients = input.dueClients ?? [];
  const since = input.dueClientsSince ? Date.parse(input.dueClientsSince) : -Infinity;
  const clientsAreNews = dueClients.some((c) => Date.parse(c.next_touch_at) > since);

  if (appointments.length === 0 && leads.length === 0 && tasks.length === 0 && dates.length === 0 && !weeklyHasNews && !clientsAreNews) return null;

  const dash = `${input.siteUrl}/dashboard`;
  const text: string[] = [`Good morning ${input.agentName},`, ''];
  const html: string[] = [];
  const e = escapeHtml;

  if (input.weekly && weeklyHasNews) {
    const w = input.weekly;
    text.push(`Last 7 days: ${w.views} profile views, ${w.leads} leads, ${w.linkClicks} link clicks.`, '');
    html.push(
      `<p style="margin:0 0 20px;font-size:15px;">Last 7 days: <strong>${w.views}</strong> profile views, <strong>${w.leads}</strong> leads, <strong>${w.linkClicks}</strong> link clicks.</p>`
    );
  }

  const section = (title: string, rows: { text: string; href: string }[]) => {
    if (rows.length === 0) return;
    text.push(title, ...rows.map((r) => `  - ${r.text}: ${r.href}`), '');
    html.push(
      `<h2 style="margin:20px 0 8px;font-size:16px;">${e(title)}</h2><ul style="margin:0;padding-left:20px;font-size:15px;line-height:1.7;">${rows
        .map((r) => `<li><a href="${e(r.href)}" style="color:#0b5a3c;">${e(r.text)}</a></li>`)
        .join('')}</ul>`
    );
  };

  const clock = input.timeZone
    ? new Intl.DateTimeFormat('en-US', { timeZone: input.timeZone, hour: 'numeric', minute: '2-digit' })
    : null;
  section(`Appointments today (${input.appointments?.length ?? 0})`, [
    ...appointments.map((a) => ({
      text:
        (clock ? `${clock.format(new Date(a.starts_at)).replace(/\u202f/g, ' ')}: ` : '') +
        appointmentKindLabel(a.kind) +
        (a.person_name ? ` with ${a.person_name}` : ''),
      href: dash,
    })),
    ...(appointments.length > 0 && !clock
      ? [{ text: 'Set your time zone in Settings to see the times here', href: `${dash}/settings` }]
      : []),
  ]);
  section(
    `New leads (${input.newLeads.length})`,
    leads.map((l) => ({ text: `${l.name}${l.lead_type ? ` — ${l.lead_type}` : ''}`, href: `${dash}/leads?lead=${l.id}` }))
  );
  section(
    `Follow-ups due (${input.dueTasks.length})`,
    tasks.map((t) => ({ text: t.title || 'Follow up', href: t.lead_id ? `${dash}/leads?lead=${t.lead_id}` : dash }))
  );
  const moreClients = dueClients.length - DUE_CLIENTS_SHOWN;
  section(`Clients to check in with (${dueClients.length})`, [
    ...dueClients.slice(0, DUE_CLIENTS_SHOWN).map((c) => ({
      text: [c.first_name, c.last_name].filter(Boolean).join(' '),
      href: `${dash}/clients`,
    })),
    ...(moreClients > 0 ? [{ text: `and ${moreClients} more`, href: `${dash}/clients` }] : []),
  ]);
  section(
    'Coming up with your clients',
    dates.map(({ keyDate, daysAway, years }) => {
      const who = keyDate.person_name || keyDate.contact_name || 'A client';
      const what = describeOccasion(keyDate.kind, years) ?? keyDateKindLabel(keyDate.kind).toLowerCase();
      return { text: `${describeDaysAway(daysAway)}: ${who} — ${what}`, href: `${dash}/clients` };
    })
  );

  const settings = `${dash}/settings`;
  text.push(`Change or turn off this email: ${settings}`);

  return {
    to: input.to,
    subject: input.weekly ? 'Your week on AgentBio, and today' : 'Today on AgentBio',
    body: text.join('\n'),
    html: `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f3f6f4;font-family:Arial,sans-serif;color:#141e19;">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px;">
<p style="margin:0 0 16px;font-size:16px;">Good morning ${e(input.agentName)},</p>
${html.join('\n')}
<p style="margin:28px 0 0;font-size:12px;color:#495850;">You get this because it is on in <a href="${e(settings)}" style="color:#495850;">Settings</a>. Change or turn it off there.</p>
</div></body></html>`,
  };
}
