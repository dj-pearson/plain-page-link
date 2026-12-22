/**
 * What the dashboard says about the agent's deals (US-718). Null when there is
 * nothing to say: no deals, or a database that has no deals table yet.
 */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { DEALS_LIMIT, isDealsUnavailable } from '@/hooks/useDeals';
import { hasNoDealTasks } from '@/lib/dealTaskSupport';
import { LEAD_TOUCH_TYPES, NOT_A_TOUCH_SOURCE } from '@/lib/leadTouch';
import {
  QUIET_DAYS,
  dealStanding,
  type DealActivity,
  type DealStanding,
  type StandingDeal,
} from '@/lib/dealStanding';

/** One year of closings. Past it the count and the total would be wrong. */
const CLOSED_LIMIT = 1000;
const ACTIVITY_LIMIT = 1000;
const ACTIVITY_COLUMNS = 'lead_id, activity_at, task_completed_at, source:metadata->>source';

/** Finished tasks and logged contact since the cutoff, on deals and on leads. */
async function recentActivity(userId: string, since: string): Promise<DealActivity[]> {
  const read = (columns: string) =>
    supabase
      .from('lead_activities')
      .select(columns)
      .eq('user_id', userId)
      .or(
        `task_completed_at.gte.${since},` +
          `and(activity_type.in.(${LEAD_TOUCH_TYPES.join(',')}),activity_at.gte.${since})`
      )
      .order('activity_at', { ascending: false })
      .limit(ACTIVITY_LIMIT);
  let { data, error } = await read(`${ACTIVITY_COLUMNS}, deal_id`);
  if (hasNoDealTasks(error)) {
    ({ data, error } = await read(ACTIVITY_COLUMNS));
  }
  if (error) throw error;
  const rows = (data ?? []) as unknown as (Omit<DealActivity, 'at'> & {
    activity_at: string;
    task_completed_at: string | null;
    source: string | null;
  })[];
  return (
    rows
      // The email that told the agent about the lead is not contact with them.
      .filter((r) => r.source !== NOT_A_TOUCH_SOURCE)
      .map((r) => ({
        deal_id: r.deal_id,
        lead_id: r.lead_id,
        at: r.task_completed_at ?? r.activity_at,
      }))
  );
}

export type DealStandingResult = DealStanding & { hasMore: boolean };

async function fetchStanding(userId: string, now: Date): Promise<DealStandingResult | null> {
  const [open, won] = await Promise.all([
    supabase
      .from('deals')
      .select(
        'id, side, stage, stage_changed_at, expected_close_date, lead_id, contacts(first_name, last_name, last_contacted_at)'
      )
      .eq('user_id', userId)
      .eq('status', 'open')
      .order('stage_changed_at', { ascending: true })
      .limit(DEALS_LIMIT),
    supabase
      .from('deals')
      .select('final_price')
      .eq('user_id', userId)
      .eq('status', 'won')
      .gte('actual_close_date', `${now.getFullYear()}-01-01`)
      .limit(CLOSED_LIMIT),
  ]);
  const error = open.error ?? won.error;
  if (isDealsUnavailable(error)) return null;
  if (error) throw error;

  const deals = (open.data ?? []) as StandingDeal[];
  const closed = won.data ?? [];
  if (deals.length === 0 && closed.length === 0) return null;

  const since = new Date(now.getTime() - QUIET_DAYS * 24 * 60 * 60 * 1000).toISOString();
  // Asked only when it could change the answer.
  const mayBeQuiet = dealStanding(deals, [], [], now).quiet.length > 0;
  const activity = mayBeQuiet ? await recentActivity(userId, since) : [];
  return {
    ...dealStanding(deals, closed, activity, now),
    hasMore: deals.length === DEALS_LIMIT || closed.length === CLOSED_LIMIT,
  };
}

export function useDealStanding() {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    // Read afresh on each visit: deals are changed on other pages.
    queryKey: ['deal-standing', userId],
    queryFn: () => fetchStanding(userId!, new Date()),
    enabled: !!userId,
    staleTime: 0,
  });
}
