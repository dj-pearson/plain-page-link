/**
 * Only a price that belongs to a plan we sell may reach Stripe (US-696).
 *
 * Any string starting with `price_` used to pass: the placeholders in
 * subscription_plans, which Stripe refused with "No such price", and also any
 * other price in the Stripe account, which the webhook could not map to a plan
 * and would have recorded as Free while the agent paid.
 *
 * Only the price being bought is checked. An agent whose current subscription
 * is on an older price that is no longer in the table can still move to one
 * that is: plan-change.ts reads the old price from Stripe, not from here.
 *
 * No Deno globals, so vitest can run it.
 */

/** Keep equal to STRIPE_PRICE_ID in src/lib/stripePrice.ts (a test checks). */
export const STRIPE_PRICE_ID = /^price_[A-Za-z0-9]{10,}$/;

export const PLAN_NOT_ON_SALE = 'PLAN_NOT_ON_SALE';

/** Written for the agent; the pricing and subscription pages show it as is. */
export const NOT_ON_SALE_MESSAGE =
  "This plan can't be bought online yet. You have not been charged. Email support@agentbio.net and we'll help you.";

export interface PlanPriceDb {
  // deno-lint-ignore no-explicit-any
  from(table: string): any;
}

/**
 * The active plan this price belongs to, or null when we do not sell it. A
 * database error throws: "could not check" is not "not for sale".
 */
export async function planForPrice(db: PlanPriceDb, priceId: unknown): Promise<string | null> {
  // The pattern also keeps the id safe to place in the .or() filter below.
  if (typeof priceId !== 'string' || !STRIPE_PRICE_ID.test(priceId)) return null;

  const { data, error } = await db
    .from('subscription_plans')
    .select('name')
    .eq('is_active', true)
    .or(
      `stripe_price_id.eq.${priceId},stripe_price_id_monthly.eq.${priceId},stripe_price_id_yearly.eq.${priceId}`
    )
    .limit(1);
  if (error) throw new Error(`subscription_plans lookup by price: ${error.message}`);
  return (data?.[0]?.name as string | undefined) ?? null;
}
