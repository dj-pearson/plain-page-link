-- US-747: an agent can keep a final sale price private. Some US states do not
-- publish sale prices, and closing a seller's deal puts one on a public page.
--
-- Visitors read listings.price straight from the table with the anon key, and a
-- column grant cannot depend on the row, so a hidden price is not on the row at
-- all: listings.price is '' and the number is in listing_private_prices, which
-- only its owner can read. Every public reader (the page, the listing page, the
-- crawler HTML, JSON-LD, open houses, the page builder) already shows no price
-- for ''. The asking price is not shown in its place: beside "Sold" it would
-- read as the sale price, or give a close idea of it.
--
-- A row in listing_private_prices is the agent's choice, and outlives a reopened
-- deal: the asking price comes back while the listing is for sale, and the next
-- sale is hidden too unless the agent ticks the box.

CREATE TABLE IF NOT EXISTS public.listing_private_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL UNIQUE REFERENCES public.listings(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- The hidden price, as listings.price would hold it.
  price text NOT NULL,
  -- What the listing asked before it sold, to put back if it is for sale again.
  asking_price text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_listing_private_prices_user ON public.listing_private_prices (user_id);
COMMENT ON TABLE public.listing_private_prices IS
  'US-747: sale prices hidden from visitors. Written by set_listing_price_private() and a trigger on listings.';

ALTER TABLE public.listing_private_prices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.listing_private_prices FROM anon, authenticated;
GRANT SELECT ON public.listing_private_prices TO authenticated;
GRANT ALL ON public.listing_private_prices TO service_role;
DROP POLICY IF EXISTS "Agents read their own hidden prices" ON public.listing_private_prices;
CREATE POLICY "Agents read their own hidden prices"
  ON public.listing_private_prices FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- Whatever writes to a listing whose price is hidden (the edit form, a bulk
-- change, a correction), the price stays off the row while it is sold.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.keep_sale_price_private()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_hidden public.listing_private_prices%ROWTYPE;
BEGIN
  SELECT * INTO v_hidden FROM public.listing_private_prices WHERE listing_id = NEW.id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'sold' THEN
    IF OLD.status IS DISTINCT FROM 'sold' THEN
      -- Marked sold. If neither price has moved since it was last sold, this is
      -- a status put back, and the hidden price is still the right one.
      UPDATE public.listing_private_prices
         SET asking_price = OLD.price,
             price = CASE
               WHEN NEW.price = OLD.price AND OLD.price = coalesce(v_hidden.asking_price, '')
               THEN v_hidden.price ELSE NEW.price END
       WHERE listing_id = NEW.id;
    ELSIF btrim(coalesce(NEW.price, '')) <> '' THEN
      UPDATE public.listing_private_prices SET price = NEW.price WHERE listing_id = NEW.id;
    END IF;
    NEW.price := '';
  ELSIF OLD.status = 'sold' AND (btrim(coalesce(NEW.price, '')) = '' OR NEW.price = v_hidden.price) THEN
    -- For sale again: the asking price, never the hidden one, even when the edit
    -- form sent the hidden one back. None is known if it was added as sold.
    NEW.price := coalesce(v_hidden.asking_price, '');
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.keep_sale_price_private() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS keep_sale_price_private ON public.listings;
CREATE TRIGGER keep_sale_price_private
  BEFORE UPDATE OF price, status ON public.listings
  FOR EACH ROW EXECUTE FUNCTION public.keep_sale_price_private();

-- Hides or shows the sale price of the caller's own listing. True when that
-- changed something. On a listing not yet sold it is kept for when it is.
CREATE OR REPLACE FUNCTION public.set_listing_price_private(p_listing_id uuid, p_private boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_status text;
  v_price text;
BEGIN
  SELECT status, price INTO v_status, v_price FROM public.listings
   WHERE id = p_listing_id AND user_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That listing no longer exists.'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_listing_not_found';
  END IF;

  IF p_private THEN
    INSERT INTO public.listing_private_prices (listing_id, user_id, price, asking_price)
    VALUES (p_listing_id, auth.uid(), v_price,
      CASE WHEN v_status IS DISTINCT FROM 'sold' THEN v_price ELSE (
        -- Sold already: the deal that sold it remembers what it asked.
        SELECT d.before_close #>> '{listing,price}' FROM public.deals d
         WHERE d.listing_id = p_listing_id AND d.user_id = auth.uid() AND d.status = 'won'
           AND d.before_close #>> '{listing,id}' = p_listing_id::text
           AND d.before_close #>> '{listing,status}' <> 'sold'
         ORDER BY d.actual_close_date DESC LIMIT 1) END)
    ON CONFLICT (listing_id) DO NOTHING;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    v_price := '';
  ELSE
    -- Deleted first, so the trigger lets the price back on.
    DELETE FROM public.listing_private_prices WHERE listing_id = p_listing_id RETURNING price INTO v_price;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
  END IF;

  UPDATE public.listings SET price = v_price WHERE id = p_listing_id AND status = 'sold';
  RETURN true;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.set_listing_price_private(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_listing_price_private(uuid, boolean) TO authenticated;

-- ---------------------------------------------------------------------------
-- close_deal (20261222000707) with p_show_price: true or false is the agent's
-- answer; NULL, from a page loaded before this, leaves the choice as it was.
-- Dropped first: with both signatures a call without it would be ambiguous.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.close_deal(uuid, date, numeric, text, uuid, boolean, text);

CREATE OR REPLACE FUNCTION public.close_deal(
  p_deal_id uuid,
  p_close_date date,
  p_final_price numeric,
  p_property_address text,
  p_listing_id uuid DEFAULT NULL,
  p_mark_listing_sold boolean DEFAULT true,
  p_time_zone text DEFAULT NULL,
  p_show_price boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_deal public.deals%ROWTYPE;
  v_address text := btrim(coalesce(p_property_address, ''));
  v_price numeric(14, 2) := p_final_price;
  v_listing_id uuid;
  v_listing record;
  v_relationship text;
  v_before jsonb := '{}'::jsonb;
  v_anniversary text;
  v_own_date boolean;
  v_sold boolean := false;
  v_review boolean;
  v_listed_price text;
  v_choice_changed boolean := false;
BEGIN
  -- Locked first and by every caller, so a double click or a second tab waits.
  SELECT * INTO v_deal FROM public.deals
   WHERE id = p_deal_id AND user_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This deal no longer exists.'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_not_found';
  END IF;
  IF v_deal.status = 'lost' THEN
    RAISE EXCEPTION 'This deal is marked lost. Reopen it before closing it.'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_is_lost';
  END IF;
  -- A day's grace: it may already be tomorrow where the agent is.
  IF p_close_date IS NULL OR p_close_date > current_date + 1 OR p_close_date < date '1900-01-01' THEN
    RAISE EXCEPTION 'Enter the day the sale closed. It cannot be in the future.'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_close_date';
  END IF;
  IF v_price IS NULL OR v_price <= 0 THEN
    RAISE EXCEPTION 'Enter the final price.'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_final_price';
  END IF;
  IF v_address = '' OR length(v_address) > 300 THEN
    RAISE EXCEPTION 'Enter the property address, in 300 characters or fewer.'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_property_address';
  END IF;

  -- Read before anything below writes to it.
  SELECT EXISTS (
    SELECT 1 FROM public.contact_key_dates k
     WHERE k.contact_id = v_deal.contact_id AND k.user_id = v_uid
       AND k.kind = 'home_anniversary' AND k.deal_id IS NULL
       AND (k.event_date = p_close_date
            OR (NOT k.year_known AND to_char(k.event_date, 'MM-DD') = to_char(p_close_date, 'MM-DD')))
  ) INTO v_own_date;

  -- -------------------------------------------------------------------------
  -- Already closed: a repeat, or a correction.
  -- -------------------------------------------------------------------------
  IF v_deal.status = 'won' THEN
    IF p_listing_id IS NOT NULL AND p_listing_id IS DISTINCT FROM v_deal.listing_id THEN
      RAISE EXCEPTION 'To change the listing on a closed deal, reopen it first.'
        USING ERRCODE = 'check_violation', DETAIL = 'deal_listing_fixed';
    END IF;

    -- The choice goes first: a price about to be corrected must not be written
    -- to the listing before it is hidden.
    IF p_show_price IS NOT NULL AND v_deal.side = 'sell' AND EXISTS (
      SELECT 1 FROM public.listings WHERE id = v_deal.listing_id AND user_id = v_uid AND status = 'sold'
    ) THEN
      v_choice_changed := public.set_listing_price_private(v_deal.listing_id, NOT p_show_price);
    END IF;

    IF v_deal.actual_close_date = p_close_date AND v_deal.final_price = v_price
       AND v_deal.property_address IS NOT DISTINCT FROM v_address THEN
      RETURN jsonb_build_object('outcome', CASE WHEN v_choice_changed THEN 'corrected' ELSE 'unchanged' END);
    END IF;

    UPDATE public.deals
       SET actual_close_date = p_close_date, final_price = v_price, property_address = v_address
     WHERE id = v_deal.id;

    -- The agent already has one for the right day: ours would be a second.
    IF v_own_date AND p_close_date <> v_deal.actual_close_date THEN
      DELETE FROM public.contact_key_dates
       WHERE deal_id = v_deal.id AND user_id = v_uid AND event_date = v_deal.actual_close_date
         AND notes IS NULL
         AND label = public.deal_anniversary_label(v_deal.side, v_deal.property_address, v_deal.actual_close_date);
    END IF;
    UPDATE public.contact_key_dates
       SET event_date = p_close_date,
           label = CASE
             WHEN label = public.deal_anniversary_label(v_deal.side, v_deal.property_address, v_deal.actual_close_date)
             THEN public.deal_anniversary_label(v_deal.side, v_address, p_close_date)
             ELSE label END
     WHERE deal_id = v_deal.id AND user_id = v_uid AND event_date = v_deal.actual_close_date;

    -- Replaced, not edited: an agent may not edit a task (US-349).
    -- One already finished or deleted is not found here, and is not replaced.
    DELETE FROM public.lead_activities
     WHERE deal_id = v_deal.id AND deal_task = 'review_request' AND task_completed_at IS NULL;
    IF FOUND THEN
      PERFORM public.add_deal_review_task(v_deal.id, p_time_zone);
    END IF;

    -- Only a listing this deal marked sold, and only the values it wrote. A
    -- hidden price is compared here and put back out of sight by the trigger.
    SELECT price INTO v_listed_price FROM public.listing_private_prices WHERE listing_id = v_deal.listing_id;
    UPDATE public.listings
       SET sold_date = CASE WHEN sold_date = v_deal.actual_close_date THEN p_close_date ELSE sold_date END,
           price = CASE WHEN coalesce(v_listed_price, price) = public.deal_listing_price(v_deal.final_price)
             THEN public.deal_listing_price(v_price) ELSE price END
     WHERE id = v_deal.listing_id AND user_id = v_uid AND status = 'sold'
       AND id::text = v_deal.before_close #>> '{listing,id}';

    RETURN jsonb_build_object('outcome', 'corrected');
  END IF;

  -- -------------------------------------------------------------------------
  -- The close itself.
  -- -------------------------------------------------------------------------
  v_listing_id := CASE WHEN v_deal.side = 'sell' THEN coalesce(v_deal.listing_id, p_listing_id) ELSE v_deal.listing_id END;

  IF v_deal.contact_id IS NOT NULL THEN
    SELECT relationship INTO v_relationship FROM public.contacts
     WHERE id = v_deal.contact_id AND user_id = v_uid FOR UPDATE;
    IF FOUND THEN
      v_before := v_before || jsonb_build_object('relationship', v_relationship);
      UPDATE public.contacts SET relationship = 'past_client'
       WHERE id = v_deal.contact_id AND relationship <> 'past_client';

      IF v_own_date THEN
        v_anniversary := 'kept';
      ELSE
        -- year_known false for a seller: with a year, every reminder would
        -- count their years in the home they have just sold.
        INSERT INTO public.contact_key_dates
          (user_id, contact_id, deal_id, kind, label, event_date, year_known, recurs_annually)
        VALUES
          (v_uid, v_deal.contact_id, v_deal.id, 'home_anniversary',
           public.deal_anniversary_label(v_deal.side, v_address, p_close_date),
           p_close_date, v_deal.side = 'buy', true)
        ON CONFLICT (user_id, deal_id) WHERE deal_id IS NOT NULL DO NOTHING;
        v_anniversary := 'added';
      END IF;
    END IF;
  END IF;

  -- Before the listing is marked sold, so the final price is never on it. Kept
  -- when the listing is left as it is, for the day the agent marks it sold.
  IF v_deal.side = 'sell' AND v_listing_id IS NOT NULL AND p_show_price IS NOT NULL THEN
    PERFORM public.set_listing_price_private(v_listing_id, NOT p_show_price);
  END IF;

  IF v_deal.side = 'sell' AND v_listing_id IS NOT NULL AND p_mark_listing_sold THEN
    SELECT id, status, price, sold_date INTO v_listing FROM public.listings
     WHERE id = v_listing_id AND user_id = v_uid FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That listing no longer exists.'
        USING ERRCODE = 'check_violation', DETAIL = 'deal_listing_not_found';
    END IF;
    -- A listing that was sold already may have its price hidden.
    IF v_listing.status = 'sold' THEN
      SELECT price INTO v_listed_price FROM public.listing_private_prices WHERE listing_id = v_listing_id;
      v_listing.price := coalesce(v_listed_price, v_listing.price);
    END IF;
    v_before := v_before || jsonb_build_object('listing', to_jsonb(v_listing));
    -- enforce_listing_plan_limit may refuse here, and takes the rest with it.
    UPDATE public.listings
       SET status = 'sold', sold_date = p_close_date, price = public.deal_listing_price(v_price)
     WHERE id = v_listing_id;
    -- Said again once it is sold: when the home sells for exactly what it asked,
    -- the first write looks to the trigger like a change of status alone.
    UPDATE public.listings SET price = public.deal_listing_price(v_price)
     WHERE id = v_listing_id
       AND EXISTS (SELECT 1 FROM public.listing_private_prices WHERE listing_id = v_listing_id);
    v_sold := true;
  END IF;

  UPDATE public.deals
     SET status = 'won', actual_close_date = p_close_date, final_price = v_price,
         property_address = v_address, listing_id = v_listing_id, before_close = v_before
   WHERE id = v_deal.id;

  v_review := public.add_deal_review_task(v_deal.id, p_time_zone);

  RETURN jsonb_build_object(
    'outcome', 'closed',
    'client_updated', v_relationship IS NOT NULL,
    'anniversary', v_anniversary,
    'listing_sold', v_sold,
    'review_added', v_review
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.close_deal(uuid, date, numeric, text, uuid, boolean, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_deal(uuid, date, numeric, text, uuid, boolean, text, boolean) TO authenticated;

-- ---------------------------------------------------------------------------
-- reopen_deal (20261222000707), told where a hidden price is.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reopen_deal(p_deal_id uuid, p_restore_listing boolean DEFAULT true)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_deal public.deals%ROWTYPE;
  v_listing jsonb;
  v_listed_price text;
BEGIN
  SELECT * INTO v_deal FROM public.deals
   WHERE id = p_deal_id AND user_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This deal no longer exists.'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_not_found';
  END IF;
  IF v_deal.status = 'open' THEN
    RETURN;
  END IF;

  IF v_deal.status = 'won' THEN
    UPDATE public.contacts
       SET relationship = v_deal.before_close ->> 'relationship'
     WHERE id = v_deal.contact_id AND user_id = v_uid AND relationship = 'past_client'
       AND v_deal.before_close ->> 'relationship' IS NOT NULL;

    DELETE FROM public.contact_key_dates
     WHERE deal_id = v_deal.id AND user_id = v_uid AND notes IS NULL
       AND event_date = v_deal.actual_close_date
       AND label = public.deal_anniversary_label(v_deal.side, v_deal.property_address, v_deal.actual_close_date);
    -- One the agent has edited is theirs now.
    UPDATE public.contact_key_dates SET deal_id = NULL
     WHERE deal_id = v_deal.id AND user_id = v_uid;

    DELETE FROM public.lead_activities
     WHERE deal_id = v_deal.id AND deal_task = 'review_request' AND task_completed_at IS NULL;

    v_listing := v_deal.before_close -> 'listing';
    IF p_restore_listing AND v_listing IS NOT NULL THEN
      SELECT price INTO v_listed_price FROM public.listing_private_prices WHERE listing_id = v_deal.listing_id;
      UPDATE public.listings
         SET status = v_listing ->> 'status',
             sold_date = (v_listing ->> 'sold_date')::date,
             price = CASE WHEN coalesce(v_listed_price, price) = public.deal_listing_price(v_deal.final_price)
               THEN v_listing ->> 'price' ELSE price END
       WHERE id = v_deal.listing_id AND id::text = v_listing ->> 'id'
         AND user_id = v_uid AND status = 'sold';
    END IF;
  END IF;

  UPDATE public.deals
     SET status = 'open', actual_close_date = NULL, final_price = NULL,
         lost_reason = NULL, before_close = NULL
   WHERE id = v_deal.id;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.reopen_deal(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_deal(uuid, boolean) TO authenticated;
