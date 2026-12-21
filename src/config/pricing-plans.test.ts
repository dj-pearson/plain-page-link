/**
 * US-118: three places each held their own copy of what a plan costs and
 * allows, and they disagreed.
 *
 *   src/config/pricing-plans.ts   29 / 49 / 99, analytics 30 days on free
 *   stripe-webhook getPlanLimits  its own table, analytics 7 days on free
 *   Pricing.tsx copy and JSON-LD  Starter $19, Professional $39, Team $29/agent
 *
 * subscription_plans is the source of truth now, seeded by
 * 20260902000014_seed_subscription_plans.sql, and the webhook reads limits from
 * it. This file is what remains of the frontend copy — the feature matrix — and
 * this test holds its numbers to the seed, so the two cannot drift again
 * silently.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PRICING_PLANS,
  firstUnlimitedListingsPlan,
  listingAllowanceSummary,
  linkAllowanceSummary,
  type PricingTier,
} from './pricing-plans';

const MIGRATION = join(
  process.cwd(),
  'supabase/migrations/20260902000014_seed_subscription_plans.sql'
);

/** Plan name → { monthly, yearly, listings, analytics_days } from the seed SQL. */
function seededPlans(): Record<
  string,
  { monthly: number; yearly: number; listings: number; analyticsDays: number }
> {
  const sql = readFileSync(MIGRATION, 'utf8');
  const out: Record<
    string,
    { monthly: number; yearly: number; listings: number; analyticsDays: number }
  > = {};

  // Each VALUES row opens with ( 'name', monthly, yearly, sort, is_active,
  // and carries its limits further down the same tuple.
  const rowPattern =
    /\(\s*'(\w+)',\s*(\d+),\s*(\d+),\s*\d+,\s*true,[\s\S]*?'listings',\s*(-?\d+)[\s\S]*?'analytics_days',\s*(-?\d+)/g;

  for (const m of sql.matchAll(rowPattern)) {
    out[m[1]] = {
      monthly: Number(m[2]),
      yearly: Number(m[3]),
      listings: Number(m[4]),
      analyticsDays: Number(m[5]),
    };
  }
  return out;
}

describe('pricing config matches the seeded plans', () => {
  const seeded = seededPlans();

  it('parses the seed migration', () => {
    // A parsing failure would make every comparison below vacuous.
    expect(Object.keys(seeded).sort()).toEqual([
      'enterprise',
      'free',
      'professional',
      'starter',
      'team',
    ]);
    expect(seeded.professional.monthly).toBe(49);
  });

  it('names the same plans', () => {
    expect(PRICING_PLANS.map((p) => p.id).sort()).toEqual(Object.keys(seeded).sort());
  });

  it('quotes the same prices', () => {
    for (const plan of PRICING_PLANS) {
      expect(plan.price_monthly, `${plan.id} monthly`).toBe(seeded[plan.id].monthly);
      expect(plan.price_yearly, `${plan.id} yearly`).toBe(seeded[plan.id].yearly);
    }
  });

  it('allows the same listings and analytics history', () => {
    for (const plan of PRICING_PLANS) {
      expect(plan.limits.listings, `${plan.id} listings`).toBe(seeded[plan.id].listings);
      expect(plan.limits.analyticsRetentionDays, `${plan.id} analytics days`).toBe(
        seeded[plan.id].analyticsDays
      );
    }
  });

  it('the Stripe setup scripts create the prices the pages show (US-696)', () => {
    // Both still created $19 / $39 / $29 / $99, the prices before US-118.
    const sh = readFileSync(join(process.cwd(), 'scripts/setup-stripe-products.sh'), 'utf8');
    const ps1 = readFileSync(join(process.cwd(), 'scripts/setup-stripe-products.ps1'), 'utf8');
    for (const plan of PRICING_PLANS.filter((p) => p.price_monthly > 0)) {
      const cents = [plan.price_monthly * 100, plan.price_yearly * 100];
      const inSh = sh.match(
        new RegExp(`"${plan.id}" \\\\\\n\\s+"[^"]+" \\\\\\n\\s+(\\d+) \\\\\\n\\s+(\\d+)`)
      );
      expect(inSh?.slice(1).map(Number), `${plan.id} in the .sh`).toEqual(cents);
      const inPs1 = ps1.match(
        new RegExp(
          `internal_name = "${plan.id}"[\\s\\S]*?monthly_price = (\\d+)[\\s\\S]*?yearly_price = (\\d+)`
        )
      );
      expect(inPs1?.slice(1).map(Number), `${plan.id} in the .ps1`).toEqual(cents);
    }
  });

  it('carries no Stripe price ids', () => {
    // They were the literals 'price_starter_monthly' and friends — strings that
    // pass create-checkout-session's /^price_/ check and are then rejected by
    // Stripe with "No such price". They belong to the Stripe account, per
    // environment, in subscription_plans.
    const source = readFileSync(join(process.cwd(), 'src/config/pricing-plans.ts'), 'utf8');
    const declared = source.match(/stripe_price_id\w*:\s*'[^']+'/g) ?? [];
    expect(declared).toEqual([]);
  });
});

describe('listing allowance copy (US-355)', () => {
  const plan = (id: string, price: number, listings: number): PricingTier => ({
    ...PRICING_PLANS[0],
    id,
    name: id[0].toUpperCase() + id.slice(1),
    price_monthly: price,
    limits: { ...PRICING_PLANS[0].limits, listings },
  });

  it('states every capped plan and the first unlimited one, cheapest first', () => {
    expect(
      listingAllowanceSummary([
        plan('team', 99, -1),
        plan('free', 0, 3),
        plan('pro', 49, 25),
        plan('enterprise', 299, -1),
      ])
    ).toBe('3 listings on Free, 25 on Pro and unlimited from Team');
  });

  it('never says unlimited when no plan is', () => {
    expect(listingAllowanceSummary([plan('free', 0, 3), plan('pro', 49, 25)])).toBe(
      '3 listings on Free and 25 on Pro'
    );
    expect(firstUnlimitedListingsPlan([plan('free', 0, 3)])).toBeUndefined();
  });

  it('matches the real plans: Professional is capped, Team is the first unlimited plan', () => {
    const professional = PRICING_PLANS.find((p) => p.id === 'professional');
    expect(professional?.limits.listings).toBeGreaterThan(0);
    expect(listingAllowanceSummary()).toContain(`${professional?.limits.listings} on Professional`);
    expect(firstUnlimitedListingsPlan()?.id).toBe('team');
  });
});

describe('link allowance copy (US-501)', () => {
  const plan = (id: string, price: number, links: number): PricingTier => ({
    ...PRICING_PLANS[0],
    id,
    name: id[0].toUpperCase() + id.slice(1),
    price_monthly: price,
    limits: { ...PRICING_PLANS[0].limits, links },
  });

  it('states every capped plan and the first unlimited one, cheapest first', () => {
    expect(
      linkAllowanceSummary([plan('team', 99, -1), plan('free', 0, 5), plan('pro', 49, 15)])
    ).toBe('5 on Free, 15 on Pro, unlimited from Team');
  });

  it('never says unlimited when no plan is', () => {
    expect(linkAllowanceSummary([plan('free', 0, 5)])).toBe('5 on Free');
  });

  it('matches the real plans: Free is capped', () => {
    const free = PRICING_PLANS.find((p) => p.price_monthly === 0);
    expect(free?.limits.links).toBeGreaterThan(0);
    expect(linkAllowanceSummary().startsWith(`${free?.limits.links} on ${free?.name}`)).toBe(true);
  });
});

/**
 * US-296: PlanFeatures carried seven keys for features that were never built
 * (followUpSequences, marketReports, virtualStaging, predictiveAnalytics,
 * videoTours, mortgageCalculator, cmaGenerator), read by nothing, and the file
 * priced them per use in USAGE_PRICING alongside SMS, which has no provider.
 * What is left must be exactly what the database sells.
 */
describe('plan features match the seeded plans (US-296)', () => {
  /** Plan name → features object from the seed's jsonb_build_object(...). */
  function seededFeatures(): Record<string, Record<string, boolean>> {
    const sql = readFileSync(MIGRATION, 'utf8');
    const out: Record<string, Record<string, boolean>> = {};
    const rowPattern =
      /\(\s*'(\w+)',\s*\d+,\s*\d+,\s*\d+,\s*true,\s*jsonb_build_object\(([\s\S]*?)\)/g;
    for (const m of sql.matchAll(rowPattern)) {
      const features: Record<string, boolean> = {};
      for (const pair of m[2].matchAll(/'(\w+)',\s*(true|false)/g)) {
        features[pair[1]] = pair[2] === 'true';
      }
      out[m[1]] = features;
    }
    return out;
  }

  // Added to every plan by 20260923000002 (planLimits.test.ts checks its values).
  const ADDED_LATER = ['openHouseManagement'];
  const seeded = seededFeatures();

  it('parses a features object for every plan', () => {
    expect(Object.keys(seeded).sort()).toEqual(PRICING_PLANS.map((p) => p.id).sort());
    expect(Object.keys(seeded.free).length).toBeGreaterThan(0);
  });

  for (const plan of PRICING_PLANS) {
    it(`${plan.id}: declares exactly the seeded keys, with the same values`, () => {
      const dbFeatures = seeded[plan.id];
      expect(Object.keys(plan.features).sort()).toEqual(
        [...Object.keys(dbFeatures), ...ADDED_LATER].sort()
      );
      for (const [key, value] of Object.entries(dbFeatures)) {
        expect(plan.features[key as keyof typeof plan.features], `${plan.id}.${key}`).toBe(value);
      }
    });
  }

  it('prices nothing per use', () => {
    // USAGE_PRICING sold overages for market reports, virtual staging, video
    // tours, CMA reports and SMS: none of them exists.
    const source = readFileSync(join(process.cwd(), 'src/config/pricing-plans.ts'), 'utf8');
    expect(source).not.toMatch(/price_per_use|USAGE_PRICING|calculateOverageCharge/);
  });
});
