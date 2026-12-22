/**
 * Where an agent's deals stand, for the dashboard (US-718).
 *
 * A deal has moved when its stage changed, when its client was contacted, or
 * when something on it was done: a finished task, or a call, text, email or
 * meeting logged on the lead it came from.
 */
import { daysSince } from '@/lib/deals';
import { parseCalendarDate } from '@/lib/keyDates';

export const QUIET_DAYS = 14;

export interface StandingDeal {
  id: string;
  side: string;
  stage: string;
  stage_changed_at: string;
  expected_close_date: string | null;
  lead_id: string | null;
  contacts: {
    first_name: string;
    last_name: string | null;
    last_contacted_at: string | null;
  } | null;
}

export interface DealActivity {
  deal_id?: string | null;
  lead_id: string | null;
  /** When it happened: a task's completion, or when a contact was made. */
  at: string;
}

export interface DealStanding {
  buyers: number;
  sellers: number;
  /** Open deals expected to close this calendar month, soonest first. */
  closing: StandingDeal[];
  /** Open deals with no movement for QUIET_DAYS, the longest quiet first. */
  quiet: { deal: StandingDeal; days: number }[];
  closedCount: number;
  closedTotal: number;
}

export function dealStanding(
  open: StandingDeal[],
  won: { final_price: number | null }[],
  activity: DealActivity[],
  now: Date = new Date()
): DealStanding {
  const latest = new Map<string, number>();
  for (const a of activity) {
    const key = a.deal_id ?? a.lead_id;
    if (key) latest.set(key, Math.max(latest.get(key) ?? 0, new Date(a.at).getTime()));
  }
  const lastMoved = (d: StandingDeal) =>
    Math.max(
      new Date(d.stage_changed_at).getTime(),
      d.contacts?.last_contacted_at ? new Date(d.contacts.last_contacted_at).getTime() : 0,
      latest.get(d.id) ?? 0,
      (d.lead_id && latest.get(d.lead_id)) || 0
    );

  return {
    buyers: open.filter((d) => d.side === 'buy').length,
    sellers: open.filter((d) => d.side === 'sell').length,
    closing: open
      .filter((d) => {
        const day = d.expected_close_date && parseCalendarDate(d.expected_close_date);
        return (
          !!day && day.getFullYear() === now.getFullYear() && day.getMonth() === now.getMonth()
        );
      })
      .sort((a, b) => a.expected_close_date!.localeCompare(b.expected_close_date!)),
    quiet: open
      .map((deal) => ({ deal, days: daysSince(new Date(lastMoved(deal)).toISOString(), now) }))
      .filter((q) => q.days >= QUIET_DAYS)
      .sort((a, b) => b.days - a.days),
    closedCount: won.length,
    closedTotal: won.reduce((sum, d) => sum + (d.final_price ?? 0), 0),
  };
}
