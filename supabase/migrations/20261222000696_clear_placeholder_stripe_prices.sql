-- US-696: nobody could buy a plan. subscription_plans in production held
-- 'price_starter_monthly', 'price_professional_monthly' and
-- 'price_team_monthly', written by an early migration (now in archive/) and
-- carried through the seed's duplicate merge. Stripe has no such prices.
--
-- Clear them so the plan reads as not configured. Only the literal
-- price_<plan>_<interval> strings match; a real Stripe id has no underscore
-- after the prefix. user_subscriptions.stripe_price_id is left alone: it
-- records what Stripe billed.
--
-- Set the real ids with docs/deploy/stripe-prices.md.
UPDATE public.subscription_plans
SET
  stripe_price_id = CASE WHEN stripe_price_id ~ p.placeholder THEN NULL ELSE stripe_price_id END,
  stripe_price_id_monthly =
    CASE WHEN stripe_price_id_monthly ~ p.placeholder THEN NULL ELSE stripe_price_id_monthly END,
  stripe_price_id_yearly =
    CASE WHEN stripe_price_id_yearly ~ p.placeholder THEN NULL ELSE stripe_price_id_yearly END
FROM (SELECT '^price_(starter|professional|team|enterprise)_(monthly|yearly)$'::text AS placeholder) p
WHERE stripe_price_id ~ p.placeholder
   OR stripe_price_id_monthly ~ p.placeholder
   OR stripe_price_id_yearly ~ p.placeholder;

-- A plan with no yearly price answered a yearly request with the monthly one,
-- so a buyer shown "$290/year" would have been put on monthly billing. Mirrors
-- stripePriceIdFor in src/lib/stripePrice.ts. CREATE OR REPLACE keeps the
-- existing grants; the REVOKE states them for a database where they differ.
CREATE OR REPLACE FUNCTION public.get_stripe_price_id(_plan_name text, _interval text DEFAULT 'month'::text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
  SELECT CASE
    WHEN _interval IN ('year', 'yearly') THEN stripe_price_id_yearly
    ELSE COALESCE(stripe_price_id_monthly, stripe_price_id)
  END
  FROM public.subscription_plans
  WHERE name = _plan_name AND is_active = true;
$$;
REVOKE EXECUTE ON FUNCTION public.get_stripe_price_id(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_stripe_price_id(text, text) TO service_role;
