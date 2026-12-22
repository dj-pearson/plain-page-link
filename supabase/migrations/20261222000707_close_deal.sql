-- US-707: closing a deal.
--
-- close_deal() does the whole close in one transaction, or none of it: the
-- deal is won with its date, price and address; the client becomes a past
-- client and gets a home anniversary; a sell-side close marks the linked
-- listing sold; and a task to ask for a review is due 7 days after the closing.
--
-- What makes a second one impossible rather than unlikely:
--   the anniversary   unique (user_id, deal_id) on contact_key_dates
--   the review task   unique (deal_id, deal_task) on lead_activities
-- and the deal row is locked first, so two calls run one after the other and
-- the second finds a closed deal.
--
-- Called again on a closed deal it is a correction: the date, price and address
-- are changed on the deal and on what the close wrote. It never adds a row, and
-- what the agent has since changed, finished or deleted is left alone.
-- reopen_deal() puts back what the close changed, on the same terms.
--
-- Both run as the caller (SECURITY INVOKER), so RLS and the plan-limit triggers
-- apply. A refusal by one of them undoes the whole call.

-- ---------------------------------------------------------------------------
-- What the close needs to remember
-- ---------------------------------------------------------------------------
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS before_close jsonb;
COMMENT ON COLUMN public.deals.before_close IS
  'US-707: what close_deal() changed, as it was, for reopen_deal(): {relationship, listing: {id, status, price, sold_date}}. NULL unless won.';

-- Which deal wrote this date. NULL for one the agent entered. The key includes
-- user_id so that a row naming somebody else's deal cannot take its place.
ALTER TABLE public.contact_key_dates
  ADD COLUMN IF NOT EXISTS deal_id uuid REFERENCES public.deals(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS contact_key_dates_one_per_deal
  ON public.contact_key_dates (user_id, deal_id) WHERE deal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_contact_key_dates_deal
  ON public.contact_key_dates (deal_id) WHERE deal_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- A task that belongs to a deal instead of a lead
--
-- Tasks live in lead_activities, and the dashboard, the morning email and the
-- data export all read them there. A deal need not have a lead, and a lead's
-- activities are visible to the teammate it is assigned to while a deal is not,
-- so the task hangs off the deal and carries no lead. deal_task says which of a
-- deal's tasks it is; a new kind is added to the CHECK.
-- ---------------------------------------------------------------------------
ALTER TABLE public.lead_activities ALTER COLUMN lead_id DROP NOT NULL;
ALTER TABLE public.lead_activities
  ADD COLUMN IF NOT EXISTS deal_id uuid REFERENCES public.deals(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS deal_task text;

ALTER TABLE public.lead_activities DROP CONSTRAINT IF EXISTS lead_activities_lead_or_deal;
ALTER TABLE public.lead_activities ADD CONSTRAINT lead_activities_lead_or_deal CHECK (
  (lead_id IS NOT NULL AND deal_id IS NULL AND deal_task IS NULL)
  OR (lead_id IS NULL AND deal_id IS NOT NULL AND activity_type = 'task'
      AND deal_task IS NOT NULL AND deal_task IN ('review_request'))
);

CREATE UNIQUE INDEX IF NOT EXISTS lead_activities_one_per_deal_task
  ON public.lead_activities (deal_id, deal_task) WHERE deal_id IS NOT NULL;

-- Read by the deal's owner. There is no write policy, and none is needed: the
-- timeline's write policies stay as US-349 left them. A deal task is added by
-- add_deal_review_task and finished by complete_deal_task, below; the existing
-- DELETE policy ("activities they wrote") lets its owner remove it.
DROP POLICY IF EXISTS "Agents read their own deal tasks" ON public.lead_activities;
CREATE POLICY "Agents read their own deal tasks"
  ON public.lead_activities FOR SELECT TO authenticated
  USING (lead_id IS NULL AND auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- The texts and times a close writes, so a correction can tell its own from
-- what the agent has edited.
-- ---------------------------------------------------------------------------

-- A buyer's anniversary counts the years in the home. A seller has left it, so
-- theirs names the sale and its year instead (see year_known in close_deal).
CREATE OR REPLACE FUNCTION public.deal_anniversary_label(_side text, _address text, _closed_on date)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions, pg_temp
AS $function$
  SELECT CASE WHEN _side = 'sell'
    THEN 'Sold ' || left(_address, 100) || ' in ' || extract(year FROM _closed_on)::int
    ELSE 'Home anniversary: ' || left(_address, 100)
  END;
$function$;

-- listings.price is text; the app reads a plain number.
CREATE OR REPLACE FUNCTION public.deal_listing_price(_price numeric)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions, pg_temp
AS $function$
  SELECT CASE WHEN _price = trunc(_price) THEN trunc(_price)::text ELSE round(_price, 2)::text END;
$function$;

-- The end of the day 7 days after the closing, where the agent is: how the app
-- stores a task's due day (dueDateToIso in src/lib/localDate.ts).
CREATE OR REPLACE FUNCTION public.deal_review_due(_closed_on date, _time_zone text)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_midnight timestamp := (_closed_on + 8)::timestamp;
BEGIN
  RETURN (v_midnight AT TIME ZONE coalesce(nullif(_time_zone, ''), 'UTC')) - interval '1 millisecond';
EXCEPTION WHEN invalid_parameter_value THEN
  -- A zone this server does not know is not a reason to refuse a closing.
  RETURN (v_midnight AT TIME ZONE 'UTC') - interval '1 millisecond';
END;
$function$;

-- The review task of a closed deal, unless it already has one. True when it was
-- added. SECURITY DEFINER because no policy lets an agent insert one; it checks
-- the owner itself, and takes everything it writes from the deal.
--
-- No client name in the title: deleting a client removes the person from the
-- deal, and this row would keep them. The link is the one src/lib/reviewLink.ts
-- builds; the dashboard shows the current one, in case the username changes
-- before the task is due.
CREATE OR REPLACE FUNCTION public.add_deal_review_task(_deal_id uuid, _time_zone text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  INSERT INTO public.lead_activities
    (user_id, deal_id, deal_task, activity_type, title, content, task_due_date, task_priority, is_internal)
  SELECT d.user_id, d.id, 'review_request', 'task', 'Ask for a review: ' || d.property_address,
         'Send them your review link: https://agentbio.net/' || p.username || '/review',
         public.deal_review_due(d.actual_close_date, _time_zone), 'medium', true
    FROM public.deals d
    JOIN public.profiles p ON p.id = d.user_id
   WHERE d.id = _deal_id AND d.user_id = auth.uid() AND d.status = 'won'
  ON CONFLICT (deal_id, deal_task) WHERE deal_id IS NOT NULL DO NOTHING;
  RETURN FOUND;
END;
$function$;

-- Ticks off the caller's own deal task. False when there is none: a corrected
-- closing replaces the task, so a page left open can hold an old id.
CREATE OR REPLACE FUNCTION public.complete_deal_task(p_task_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  UPDATE public.lead_activities
     SET task_completed_at = coalesce(task_completed_at, now())
   WHERE id = p_task_id AND deal_id IS NOT NULL AND user_id = auth.uid();
  RETURN FOUND;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.deal_anniversary_label(text, text, date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.deal_listing_price(numeric) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.deal_review_due(date, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.add_deal_review_task(uuid, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.complete_deal_task(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_deal_review_task(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_deal_task(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.deal_anniversary_label(text, text, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.deal_listing_price(numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.deal_review_due(date, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- close_deal
--
-- p_listing_id links a listing to a sell-side deal that has none; NULL keeps
-- the deal's own. p_mark_listing_sold false closes without touching the
-- listing, for an agent whose plan has no room for another sold property.
--
-- Returns what it did, for the page to say:
--   outcome      'closed' | 'corrected' | 'unchanged'
--   anniversary  'added' | 'kept' (the agent already had one) | null
--   listing_sold, client_updated, review_added
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.close_deal(
  p_deal_id uuid,
  p_close_date date,
  p_final_price numeric,
  p_property_address text,
  p_listing_id uuid DEFAULT NULL,
  p_mark_listing_sold boolean DEFAULT true,
  p_time_zone text DEFAULT NULL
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
    IF v_deal.actual_close_date = p_close_date AND v_deal.final_price = v_price
       AND v_deal.property_address IS NOT DISTINCT FROM v_address THEN
      RETURN jsonb_build_object('outcome', 'unchanged');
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

    -- Only a listing this deal marked sold, and only the values it wrote.
    UPDATE public.listings
       SET sold_date = CASE WHEN sold_date = v_deal.actual_close_date THEN p_close_date ELSE sold_date END,
           price = CASE WHEN price = public.deal_listing_price(v_deal.final_price)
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

  IF v_deal.side = 'sell' AND v_listing_id IS NOT NULL AND p_mark_listing_sold THEN
    SELECT id, status, price, sold_date INTO v_listing FROM public.listings
     WHERE id = v_listing_id AND user_id = v_uid FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That listing no longer exists.'
        USING ERRCODE = 'check_violation', DETAIL = 'deal_listing_not_found';
    END IF;
    v_before := v_before || jsonb_build_object('listing', to_jsonb(v_listing));
    -- enforce_listing_plan_limit may refuse here, and takes the rest with it.
    UPDATE public.listings
       SET status = 'sold', sold_date = p_close_date, price = public.deal_listing_price(v_price)
     WHERE id = v_listing_id;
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

-- ---------------------------------------------------------------------------
-- reopen_deal: a deal closed or lost by mistake, or a sale that fell through.
--
-- For a closed deal the client and the listing go back to what they were, and
-- the anniversary and the unfinished review task go. Anything the agent has
-- changed since stays as they left it. A finished review task stays, so closing
-- the deal again does not ask the same client twice.
--
-- p_restore_listing false leaves the listing as sold, for an agent whose plan
-- has no room for another active one.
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
      UPDATE public.listings
         SET status = v_listing ->> 'status',
             sold_date = (v_listing ->> 'sold_date')::date,
             price = CASE WHEN price = public.deal_listing_price(v_deal.final_price)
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

REVOKE EXECUTE ON FUNCTION public.close_deal(uuid, date, numeric, text, uuid, boolean, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.reopen_deal(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_deal(uuid, date, numeric, text, uuid, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reopen_deal(uuid, boolean) TO authenticated;
