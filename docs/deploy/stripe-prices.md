# Setting the Stripe prices

Checkout sells only the prices stored in `public.subscription_plans`. Until a
plan has a real price id, the pricing and subscription pages say it can't be
bought online yet, and `create-checkout-session` refuses it without calling
Stripe (US-696). No redeploy is needed after setting them.

## 1. Have the prices in Stripe

Use the live or the test account to match the deployment's `STRIPE_SECRET_KEY`.
Amounts must equal `src/config/pricing-plans.ts`, because that is what the
pages show:

| Plan | Monthly | Yearly |
| --- | --- | --- |
| Starter | $29 | $290 |
| Professional | $49 | $490 |
| Team | $99 | $990 |

`scripts/setup-stripe-products.sh --live` creates the products and prices and
prints the SQL below with the ids filled in. It also creates Enterprise
($299 / $2,990), which the pricing page does not sell online: the subscription
page starts selling it as soon as its ids are in the table. To reuse existing
prices, copy their ids from Stripe, Product catalog, the product, the price
(`price_` followed by letters and digits).

## 2. Set the six ids

Run in the Supabase SQL editor or `psql`, replacing the six `REPLACE_ME`
values. A value that is not a Stripe price id is ignored and that column keeps
what it had, so it is safe to run with some missing.

```sql
UPDATE public.subscription_plans p
SET stripe_price_id_monthly =
      CASE WHEN v.monthly ~ '^price_[A-Za-z0-9]{10,}$' THEN v.monthly ELSE p.stripe_price_id_monthly END,
    stripe_price_id_yearly =
      CASE WHEN v.yearly ~ '^price_[A-Za-z0-9]{10,}$' THEN v.yearly ELSE p.stripe_price_id_yearly END,
    updated_at = now()
FROM (VALUES
  -- plan,          monthly,      yearly
  ('starter',      'REPLACE_ME', 'REPLACE_ME'),
  ('professional', 'REPLACE_ME', 'REPLACE_ME'),
  ('team',         'REPLACE_ME', 'REPLACE_ME')
) AS v(name, monthly, yearly)
WHERE p.name = v.name;
```

## 3. See which are missing

No rows means every plan can be bought at both intervals.

```sql
SELECT p.name AS plan, i.billing AS missing, i.id AS current_value
FROM public.subscription_plans p
CROSS JOIN LATERAL (VALUES
  ('monthly', COALESCE(p.stripe_price_id_monthly, p.stripe_price_id)),
  ('yearly', p.stripe_price_id_yearly)
) AS i(billing, id)
WHERE p.name IN ('starter', 'professional', 'team')
  AND (i.id IS NULL OR i.id !~ '^price_[A-Za-z0-9]{10,}$')
ORDER BY p.sort_order, i.billing;
```

Then buy one plan with a Stripe test card (test account) or a 100% promotion
code (live), and check that `/dashboard/subscription` shows the new plan.

## Replacing a price that has subscribers

`stripe-webhook` maps a subscriber's price to a plan through the same table, and
records a price it does not know as **Free**. Before replacing an id that people
are subscribed to, keep the old one known: put it in that plan's
`stripe_price_id` column, or in the matching `STRIPE_PRICE_<PLAN>_MONTHLY` /
`_YEARLY` edge function secret (see `docs/setup/variables.md`). Those
subscribers keep their old price until they change plan, and changing plan works
even if their old price is no longer in the table.
