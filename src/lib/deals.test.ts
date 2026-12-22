import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEAL_STAGES,
  DEAL_STATUSES,
  dealStageLabel,
  dealTotals,
  describeDealChange,
  estimatedCommission,
  parseAmount,
  sideForLead,
} from './deals';

const MIGRATIONS = join(process.cwd(), 'supabase/migrations');

/** The body of the newest definition of a CHECK constraint. */
function checkConstraint(name: string): string {
  const defining = new RegExp(`CONSTRAINT ${name} CHECK \\(([\\s\\S]*?)\\n?\\s*\\)(?:,|;|\\n\\);)`);
  const bodies = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8').match(defining)?.[1])
    .filter((b): b is string => !!b);
  return bodies[bodies.length - 1] ?? '';
}
const quoted = (sql: string) => Array.from(sql.matchAll(/'([^']+)'/g)).map((m) => m[1]);

describe('the stage lists', () => {
  it.each(['buy', 'sell'] as const)('match what the database accepts for %s', (side) => {
    const list = checkConstraint('deals_stage_for_side').match(
      new RegExp(`side = '${side}' AND stage IN \\(([^)]*)\\)`)
    );
    expect(quoted(list?.[1] ?? '')).toEqual(DEAL_STAGES[side].map((s) => s.value));
  });

  it('match the statuses the database accepts', () => {
    expect(quoted(checkConstraint('deals_status_check'))).toEqual([...DEAL_STATUSES]);
  });

  it('label a stage for its side, and show an unknown one as it is', () => {
    expect(dealStageLabel('sell', 'on_market')).toBe('On the market');
    expect(dealStageLabel('buy', 'on_market')).toBe('on_market');
  });
});

describe('describeDealChange', () => {
  const row = {
    from_stage: 'touring',
    to_stage: 'touring',
    from_status: 'open',
    to_status: 'open',
  };
  it('words each kind of change', () => {
    expect(describeDealChange('buy', { ...row, from_stage: null, from_status: null })).toBe(
      'Started in Touring homes'
    );
    expect(describeDealChange('buy', { ...row, to_stage: 'offer' })).toBe('Moved to Making offers');
    expect(describeDealChange('buy', { ...row, to_status: 'won' })).toBe('Closed');
    expect(describeDealChange('buy', { ...row, to_status: 'lost' })).toBe('Lost');
    expect(describeDealChange('buy', { ...row, from_status: 'lost' })).toBe(
      'Reopened in Touring homes'
    );
  });
});

describe('parseAmount', () => {
  it.each([
    ['$450,000', 450000],
    ['450000.50', 450000.5],
    [' 1,250,000 ', 1250000],
    ['2.5%', 2.5],
    ['', null],
    ['450k', undefined],
    ['2,5', undefined],
    ['about 450', undefined],
    ['-5', undefined],
    ['1.234', undefined],
    ['1.2.3', undefined],
  ])('reads %j as %j', (text, expected) => {
    expect(parseAmount(text)).toBe(expected);
  });

  it('allows a finer percentage', () => {
    expect(parseAmount('2.375', 4)).toBe(2.375);
  });
});

describe('commission and totals', () => {
  const percent = { expected_price: 400000, commission_type: 'percent', commission_value: 2.5 };
  const flat = { expected_price: null, commission_type: 'flat', commission_value: 5000 };
  const unpriced = { ...percent, expected_price: null };
  const blank = { expected_price: 300000, commission_type: null, commission_value: null };

  it('a percentage needs a price; a flat amount does not', () => {
    expect(estimatedCommission(percent)).toBe(10000);
    expect(estimatedCommission(flat)).toBe(5000);
    expect(estimatedCommission(unpriced)).toBeNull();
    expect(estimatedCommission(blank)).toBeNull();
  });

  it('count only the deals a sum was made from', () => {
    expect(dealTotals([percent, flat, unpriced, blank])).toEqual({
      count: 4,
      priced: 2,
      price: 700000,
      withCommission: 2,
      commission: 15000,
    });
  });
});

it('reads the side from the kind of enquiry', () => {
  expect(['buyer', 'open_house', 'contact', 'seller', 'valuation'].map(sideForLead)).toEqual([
    'buy',
    'buy',
    'buy',
    'sell',
    'sell',
  ]);
});
