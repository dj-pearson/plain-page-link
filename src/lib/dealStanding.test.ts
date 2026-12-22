import { describe, it, expect } from 'vitest';
import { dealStanding, type StandingDeal } from './dealStanding';
import { describeDaysInStage } from './deals';

const now = new Date(2026, 11, 22, 12);
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
const deal = (id: string, over: Partial<StandingDeal> = {}): StandingDeal => ({
  id,
  side: 'buy',
  stage: 'touring',
  stage_changed_at: daysAgo(30),
  expected_close_date: null,
  lead_id: null,
  contacts: { first_name: 'Dana', last_name: null, last_contacted_at: null },
  ...over,
});
const quiet = (deals: StandingDeal[], activity: Parameters<typeof dealStanding>[2] = []) =>
  dealStanding(deals, [], activity, now).quiet.map((q) => [q.deal.id, q.days]);

describe('dealStanding', () => {
  it('calls a deal quiet at 14 days, the longest quiet first', () => {
    expect(
      quiet([
        deal('13', { stage_changed_at: daysAgo(13.9) }),
        deal('14', { stage_changed_at: daysAgo(14) }),
        deal('30'),
        deal('gone', { contacts: null }),
      ])
    ).toEqual([
      ['30', 30],
      ['gone', 30],
      ['14', 14],
    ]);
  });

  it('counts a touch, a finished task and contact on the lead as movement', () => {
    const touched = { first_name: 'D', last_name: null, last_contacted_at: daysAgo(3) };
    expect(quiet([deal('a', { contacts: touched })])).toEqual([]);
    expect(quiet([deal('a')], [{ deal_id: 'a', lead_id: null, at: daysAgo(2) }])).toEqual([]);
    expect(quiet([deal('a', { lead_id: 'l' })], [{ lead_id: 'l', at: daysAgo(2) }])).toEqual([]);
    // On something else, it says nothing about this deal.
    expect(quiet([deal('a')], [{ deal_id: 'b', lead_id: null, at: daysAgo(2) }])).toHaveLength(1);
    expect(quiet([deal('a')], [{ lead_id: 'l', at: daysAgo(2) }])).toHaveLength(1);
  });

  it('lists closings of this calendar month, by the calendar and not by UTC', () => {
    const on = (day: string) => deal(day, { expected_close_date: day });
    const { closing } = dealStanding(
      [on('2026-12-31'), on('2026-12-01'), on('2026-11-30'), on('2027-01-01'), on('2025-12-15')],
      [],
      [],
      now
    );
    expect(closing.map((d) => d.id)).toEqual(['2026-12-01', '2026-12-31']);
  });

  it('counts sides and adds up closings', () => {
    const s = dealStanding(
      [deal('a'), deal('b', { side: 'sell' }), deal('c')],
      [{ final_price: 500000 }, { final_price: 250000.5 }],
      [],
      now
    );
    expect(s).toMatchObject({ buyers: 2, sellers: 1, closedCount: 2, closedTotal: 750000.5 });
  });
});

it('says how long a deal has been in its stage', () => {
  expect(describeDaysInStage(daysAgo(0.5), now)).toBe('Less than a day in this stage');
  expect(describeDaysInStage(daysAgo(-0.1), now)).toBe('Less than a day in this stage');
  expect(describeDaysInStage(daysAgo(1), now)).toBe('1 day in this stage');
  expect(describeDaysInStage(daysAgo(12), now)).toBe('12 days in this stage');
});
