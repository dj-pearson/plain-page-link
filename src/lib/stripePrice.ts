/**
 * Which plans can actually be bought (US-696).
 *
 * subscription_plans held the literals 'price_starter_monthly' and friends in
 * production. They start with `price_`, so the pages offered them, checkout
 * accepted them, and Stripe refused them. A real Stripe price id is `price_`
 * followed by letters and digits only, so the underscore gives a placeholder
 * away. A placeholder counts as no price at all.
 *
 * STRIPE_PRICE_ID is also in supabase/functions/create-checkout-session/
 * plan-price.ts (Deno cannot import from src); stripePrice.test.ts holds the
 * two together.
 */
export const STRIPE_PRICE_ID = /^price_[A-Za-z0-9]{10,}$/;

export type BillingInterval = 'month' | 'year';

export interface PlanPriceIds {
  stripe_price_id: string | null;
  stripe_price_id_monthly: string | null;
  stripe_price_id_yearly: string | null;
}

const realPrice = (id: string | null | undefined): string | null =>
  id && STRIPE_PRICE_ID.test(id) ? id : null;

/**
 * The Stripe price to charge for a plan at the chosen interval, or null when it
 * cannot be bought at that interval.
 *
 * Mirrors get_stripe_price_id(_plan_name, _interval) in the database. A missing
 * yearly price used to fall back to the monthly one, which would have charged
 * monthly for a card that says "/year".
 */
export function stripePriceIdFor(plan: PlanPriceIds, interval: BillingInterval): string | null {
  return interval === 'year'
    ? realPrice(plan.stripe_price_id_yearly)
    : (realPrice(plan.stripe_price_id_monthly) ?? realPrice(plan.stripe_price_id));
}

/** Enterprise is arranged by email, not bought from a card (US-712). */
export const isContactSalesPlan = (plan: { name: string }): boolean => plan.name === 'enterprise';

export const SALES_EMAIL = 'support@agentbio.net';
export const CONTACT_SALES_URL = `mailto:${SALES_EMAIL}?subject=${encodeURIComponent('AgentBio Enterprise plan')}`;

/**
 * Whether the monthly price on a plan's card can be paid today. The pricing
 * page's structured data says InStock only for these (US-712).
 */
export const canBuyMonthly = (plan: PlanPriceIds & { name: string }): boolean =>
  plan.name === 'free' || (!isContactSalesPlan(plan) && stripePriceIdFor(plan, 'month') !== null);

const adverb = (interval: BillingInterval) => (interval === 'year' ? 'yearly' : 'monthly');
const other = (interval: BillingInterval): BillingInterval =>
  interval === 'year' ? 'month' : 'year';

/** Why a paid plan cannot be bought at this interval, or null when it can. */
export function planUnavailable(
  plan: PlanPriceIds & { name: string },
  interval: BillingInterval
): { short: string; message: string } | null {
  if (stripePriceIdFor(plan, interval)) return null;
  const name = plan.name.charAt(0).toUpperCase() + plan.name.slice(1);
  if (stripePriceIdFor(plan, other(interval))) {
    const sold = adverb(other(interval));
    return {
      short: `${sold.charAt(0).toUpperCase()}${sold.slice(1)} only`,
      message: `${name} isn't sold ${adverb(interval)} yet. Choose ${sold} billing to buy it.`,
    };
  }
  return {
    short: 'Not on sale yet',
    message: `You can't buy ${name} online yet. Email support@agentbio.net and we'll help you.`,
  };
}

/** What create-checkout-session answers when the price is not one we sell. */
export const PLAN_NOT_ON_SALE = 'PLAN_NOT_ON_SALE';

/** The function's own words when it refused the price, otherwise the fallback. */
export function checkoutErrorMessage(error: unknown, fallback: string): string {
  const refused = error as { code?: unknown; message?: unknown } | null;
  return refused?.code === PLAN_NOT_ON_SALE && typeof refused.message === 'string'
    ? refused.message
    : fallback;
}
