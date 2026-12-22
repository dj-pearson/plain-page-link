/**
 * What a deal is, on this side of the database (US-704).
 *
 * The stage lists are the ones `deals_stage_for_side` enforces (20261222000704);
 * deals.test.ts reads the migration and holds the two together. A stage is
 * where an open deal has got to. Whether it was won or lost is `status`.
 */
import type { Database } from '@/integrations/supabase/types';

export type DealRow = Database['public']['Tables']['deals']['Row'];

export type DealSide = 'buy' | 'sell';
export type CommissionType = 'percent' | 'flat';

export const DEAL_SIDES: { value: DealSide; label: string }[] = [
  { value: 'buy', label: 'Buyers' },
  { value: 'sell', label: 'Sellers' },
];

export const DEAL_STAGES = {
  buy: [
    { value: 'consultation', label: 'Getting started' },
    { value: 'touring', label: 'Touring homes' },
    { value: 'offer', label: 'Making offers' },
    { value: 'under_contract', label: 'Under contract' },
    { value: 'clear_to_close', label: 'Clear to close' },
  ],
  sell: [
    { value: 'consultation', label: 'Getting started' },
    { value: 'preparing', label: 'Getting ready to list' },
    { value: 'on_market', label: 'On the market' },
    { value: 'under_contract', label: 'Under contract' },
    { value: 'clear_to_close', label: 'Clear to close' },
  ],
} as const satisfies Record<DealSide, readonly { value: string; label: string }[]>;

export const DEAL_STATUSES = ['open', 'won', 'lost'] as const;

export function isDealSide(value: unknown): value is DealSide {
  return value === 'buy' || value === 'sell';
}

export function dealStageLabel(side: string, stage: string): string {
  const stages = isDealSide(side) ? DEAL_STAGES[side] : [];
  return stages.find((s) => s.value === stage)?.label ?? stage;
}

/** One line of a deal's history, in words. */
export function describeDealChange(
  side: string,
  h: { from_stage: string | null; to_stage: string; from_status: string | null; to_status: string }
): string {
  if (h.from_stage === null) return `Started in ${dealStageLabel(side, h.to_stage)}`;
  if (h.from_status !== h.to_status) {
    if (h.to_status === 'won') return 'Closed';
    if (h.to_status === 'lost') return 'Lost';
    return `Reopened in ${dealStageLabel(side, h.to_stage)}`;
  }
  return `Moved to ${dealStageLabel(side, h.to_stage)}`;
}

/** Whole days since `iso`. A clock a little behind the server's is not -1 days. */
export function daysSince(iso: string, now: Date = new Date()): number {
  return Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000));
}

export function describeDaysInStage(stageChangedAt: string, now: Date = new Date()): string {
  const days = daysSince(stageChangedAt, now);
  if (days === 0) return 'Less than a day in this stage';
  return `${days} ${days === 1 ? 'day' : 'days'} in this stage`;
}

/** What a lead's form says about the side. Anything unclear is a buyer. */
export function sideForLead(leadType: string): DealSide {
  return leadType === 'seller' || leadType === 'valuation' ? 'sell' : 'buy';
}

/**
 * A number an agent typed: "$450,000" is 450000. Null when the box is empty,
 * and undefined when it holds something else ("450k", "about 450"), so the form
 * can say so rather than store a guess.
 */
export function parseAmount(text: string, maxDecimals = 2): number | null | undefined {
  const cleaned = text.trim().replace(/^\$\s*|\s*%$/g, '');
  if (cleaned === '') return null;
  // Commas only where they separate thousands: "2,5" is not 25.
  const [whole, ...decimals] = cleaned.split('.');
  if (!/^(\d+|\d{1,3}(,\d{3})+)$/.test(whole) || decimals.length > 1) return undefined;
  if (decimals.length === 1 && !new RegExp(`^\\d{1,${maxDecimals}}$`).test(decimals[0])) {
    return undefined;
  }
  return Number(cleaned.replace(/,/g, ''));
}

type Priced = Pick<DealRow, 'expected_price' | 'commission_type' | 'commission_value'>;

/** The commission in dollars, or null when the deal does not say enough. */
export function estimatedCommission(deal: Priced): number | null {
  if (deal.commission_value === null) return null;
  if (deal.commission_type === 'flat') return deal.commission_value;
  if (deal.commission_type !== 'percent' || deal.expected_price === null) return null;
  return Math.round(deal.expected_price * deal.commission_value) / 100;
}

export interface DealTotals {
  count: number;
  /** How many deals have a price, and what those add up to. */
  priced: number;
  price: number;
  /** How many deals have a commission that can be worked out, and their sum. */
  withCommission: number;
  commission: number;
}

export function dealTotals(deals: Priced[]): DealTotals {
  const totals = { count: deals.length, priced: 0, price: 0, withCommission: 0, commission: 0 };
  for (const deal of deals) {
    if (deal.expected_price !== null) {
      totals.priced += 1;
      totals.price += deal.expected_price;
    }
    const commission = estimatedCommission(deal);
    if (commission !== null) {
      totals.withCommission += 1;
      totals.commission += commission;
    }
  }
  return totals;
}
