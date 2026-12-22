/**
 * US-696: checkout took any string starting with `price_`, so placeholders and
 * prices that belong to no plan reached Stripe.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { planForPrice, STRIPE_PRICE_ID } from './plan-price.ts';

const REAL = 'price_1QabcDEFghiJKLmno';

function fakeDb(result: { data: { name: string }[] | null; error: { message: string } | null }) {
  const calls: unknown[][] = [];
  const query = {
    select: (...a: unknown[]) => (calls.push(['select', ...a]), query),
    eq: (...a: unknown[]) => (calls.push(['eq', ...a]), query),
    or: (...a: unknown[]) => (calls.push(['or', ...a]), query),
    limit: vi.fn(async () => result),
  };
  return { from: vi.fn(() => query), calls };
}

describe('planForPrice', () => {
  it.each([
    'price_starter_monthly',
    'price_professional_monthly',
    'price_team_monthly',
    'price_xxx',
    'price_',
    'prod_1QabcDEFghiJKLmno',
    `${REAL},name.eq.team`,
    '',
    null,
    { id: REAL },
  ])('refuses %j without asking the database', async (priceId) => {
    const db = fakeDb({ data: [{ name: 'team' }], error: null });
    expect(await planForPrice(db, priceId)).toBeNull();
    expect(db.from).not.toHaveBeenCalled();
  });

  it('names the active plan a real price belongs to, whichever column holds it', async () => {
    const db = fakeDb({ data: [{ name: 'starter' }], error: null });
    expect(await planForPrice(db, REAL)).toBe('starter');
    expect(db.calls).toContainEqual(['eq', 'is_active', true]);
    const filter = String(db.calls.find(([m]) => m === 'or')?.[1]);
    for (const column of ['stripe_price_id', 'stripe_price_id_monthly', 'stripe_price_id_yearly']) {
      expect(filter.split(',')).toContain(`${column}.eq.${REAL}`);
    }
  });

  it('refuses a real price that no plan sells', async () => {
    expect(await planForPrice(fakeDb({ data: [], error: null }), REAL)).toBeNull();
  });

  it('throws when the table cannot be read, rather than calling the plan unsold', async () => {
    const db = fakeDb({ data: null, error: { message: 'timeout' } });
    await expect(planForPrice(db, REAL)).rejects.toThrow(/timeout/);
  });

  it('accepts the id shapes Stripe has issued', () => {
    expect(STRIPE_PRICE_ID.test('price_1MoBy5LkdIwHu7ixZhnattbh')).toBe(true);
    expect(STRIPE_PRICE_ID.test('price_HKL7vHEYRSC4Ur')).toBe(true);
  });
});

describe('create-checkout-session', () => {
  it('checks the price before anything is asked of Stripe', () => {
    const source = readFileSync(
      join(process.cwd(), 'supabase/functions/create-checkout-session/index.ts'),
      'utf8'
    );
    const handler = source.slice(source.indexOf('serve(async'));
    const check = handler.indexOf('await planForPrice(');
    expect(check).toBeGreaterThan(-1);
    for (const stripeCall of ['await changePlanIfSubscribed(', 'await stripe.']) {
      expect(handler.indexOf(stripeCall), stripeCall).toBeGreaterThan(check);
    }
  });
});
