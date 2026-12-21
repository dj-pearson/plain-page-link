import { describe, it, expect } from 'vitest';
import {
  STRIPE_PRICE_ID,
  PLAN_NOT_ON_SALE,
  checkoutErrorMessage,
  planUnavailable,
  stripePriceIdFor,
} from './stripePrice';
import * as edge from '../../supabase/functions/create-checkout-session/plan-price';

const M = 'price_1QmonthlyABCDEF';
const Y = 'price_1QyearlyABCDEFG';
const plan = (monthly: string | null, yearly: string | null, legacy: string | null = null) => ({
  name: 'starter',
  stripe_price_id: legacy,
  stripe_price_id_monthly: monthly,
  stripe_price_id_yearly: yearly,
});

describe('stripePriceIdFor', () => {
  it('returns the price for the interval', () => {
    expect(stripePriceIdFor(plan(M, Y), 'month')).toBe(M);
    expect(stripePriceIdFor(plan(M, Y), 'year')).toBe(Y);
  });

  it('treats a placeholder as no price, in every column', () => {
    const p = plan('price_starter_monthly', 'price_starter_yearly', 'price_starter_monthly');
    expect(stripePriceIdFor(p, 'month')).toBeNull();
    expect(stripePriceIdFor(p, 'year')).toBeNull();
  });

  it('looks past a placeholder to a real id in the older column', () => {
    expect(stripePriceIdFor(plan('price_starter_monthly', null, M), 'month')).toBe(M);
  });

  it('never charges monthly for a yearly choice', () => {
    expect(stripePriceIdFor(plan(M, null, M), 'year')).toBeNull();
  });
});

describe('planUnavailable', () => {
  it('is null for a plan that can be bought', () => {
    expect(planUnavailable(plan(M, Y), 'year')).toBeNull();
  });

  it('points to the interval that is sold', () => {
    const why = planUnavailable(plan(M, null), 'year');
    expect(why?.short).toBe('Monthly only');
    expect(why?.message).toBe("Starter isn't sold yearly yet. Choose monthly billing to buy it.");
  });

  it('says so plainly when neither is', () => {
    const why = planUnavailable(plan('price_starter_monthly', null), 'month');
    expect(why?.short).toBe('Not on sale yet');
    expect(why?.message).toMatch(/can't buy Starter online yet.*support@agentbio\.net/);
  });
});

describe('checkoutErrorMessage', () => {
  it("shows the function's words only for a refused price", () => {
    const refused = Object.assign(new Error('Not on sale.'), { code: PLAN_NOT_ON_SALE });
    expect(checkoutErrorMessage(refused, 'fallback')).toBe('Not on sale.');
    expect(checkoutErrorMessage(new Error('stack trace'), 'fallback')).toBe('fallback');
    expect(checkoutErrorMessage(null, 'fallback')).toBe('fallback');
  });
});

it('agrees with create-checkout-session on what a price id is', () => {
  expect(edge.STRIPE_PRICE_ID.source).toBe(STRIPE_PRICE_ID.source);
  expect(edge.PLAN_NOT_ON_SALE).toBe(PLAN_NOT_ON_SALE);
});
