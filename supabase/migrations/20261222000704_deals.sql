-- US-704: a deal record, with buyer and seller stages and a stage history.
--
-- Until now a lead marked converted was the end of the story: nowhere to hold
-- the side, stage, property, price or expected close of the business that
-- followed.
--
-- Who can see a deal: its owner, nobody else. A teammate can be assigned a lead
-- (leads.assigned_to) and read it, but a deal carries a price and a commission,
-- so assignment does not extend to it, team owners and admins included. For the
-- same reason a deal can only point at its owner's own lead: a teammate working
-- an assigned lead adds the person to their own clients and starts the deal
-- from there.
--
-- What happens when something a deal points at is deleted:
--   contact, lead, listing  SET NULL. The sale happened whether or not the
--                           client record is kept, so the deal and its history
--                           stay. No name is copied onto the deal: deleting a
--                           client removes the person from it. The property
--                           address is copied, or a deal would forget what was
--                           sold when the listing goes.
--   the agent's account     CASCADE, deals and history both.
--
-- There is no plan limit on deals.
--
-- Stage lists live in deals_stage_for_side below and in src/lib/deals.ts, which
-- a test holds to this file. A stage is where an open deal has got to; whether
-- it was won or lost is `status`, and the stage it ended in is kept.

CREATE TABLE IF NOT EXISTS public.deals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  lead_id uuid REFERENCES public.leads(id) ON DELETE SET NULL,
  listing_id uuid REFERENCES public.listings(id) ON DELETE SET NULL,
  side text NOT NULL,
  stage text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  property_address text,
  expected_price numeric(14, 2),
  final_price numeric(14, 2),
  -- 'percent': commission_value is a percentage of the price (2.5 is 2.5%).
  -- 'flat': commission_value is an amount of money.
  commission_type text,
  commission_value numeric(14, 4),
  expected_close_date date,
  actual_close_date date,
  lost_reason text,
  notes text,
  stage_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deals_stage_for_side CHECK (
    (side = 'buy' AND stage IN ('consultation', 'touring', 'offer', 'under_contract', 'clear_to_close'))
    OR (side = 'sell' AND stage IN ('consultation', 'preparing', 'on_market', 'under_contract', 'clear_to_close'))
  ),
  CONSTRAINT deals_status_check CHECK (status IN ('open', 'won', 'lost')),
  -- A won deal says when and for how much; a lost one says why (US-707).
  CONSTRAINT deals_won_has_closing CHECK (
    status <> 'won' OR (actual_close_date IS NOT NULL AND final_price IS NOT NULL)
  ),
  CONSTRAINT deals_lost_has_reason CHECK (
    status <> 'lost' OR length(btrim(coalesce(lost_reason, ''))) > 0
  ),
  CONSTRAINT deals_prices_positive CHECK (
    (expected_price IS NULL OR expected_price > 0) AND (final_price IS NULL OR final_price > 0)
  ),
  -- Both or neither, so a stored number always says what it is a number of.
  CONSTRAINT deals_commission_check CHECK (
    (commission_type IS NULL AND commission_value IS NULL)
    OR (commission_type IS NOT NULL AND commission_value IS NOT NULL
        AND commission_type IN ('percent', 'flat')
        AND commission_value > 0
        AND (commission_type <> 'percent' OR commission_value <= 100))
  ),
  CONSTRAINT deals_text_lengths CHECK (
    length(coalesce(property_address, '')) <= 300
    AND length(coalesce(lost_reason, '')) <= 1000
    AND length(coalesce(notes, '')) <= 10000
  )
);

CREATE INDEX IF NOT EXISTS idx_deals_user_status ON public.deals (user_id, status, side);
CREATE INDEX IF NOT EXISTS idx_deals_contact ON public.deals (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_deals_lead ON public.deals (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_deals_listing ON public.deals (listing_id) WHERE listing_id IS NOT NULL;

COMMENT ON TABLE public.deals IS
  'US-704: an agent''s buyer and seller deals. Owner only; never served to visitors or teammates.';
COMMENT ON COLUMN public.deals.commission_value IS
  'With commission_type percent, a percentage of the price (2.5 = 2.5%); with flat, an amount of money.';

ALTER TABLE public.deals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.deals FROM PUBLIC, anon;

-- The client, lead and listing must be the caller's too, or a deal could hang
-- off another agent's record.
DROP POLICY IF EXISTS "Agents manage their own deals" ON public.deals;
CREATE POLICY "Agents manage their own deals"
  ON public.deals FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND (contact_id IS NULL
         OR EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = contact_id AND c.user_id = auth.uid()))
    AND (lead_id IS NULL
         OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_id AND l.user_id = auth.uid()))
    AND (listing_id IS NULL
         OR EXISTS (SELECT 1 FROM public.listings p WHERE p.id = listing_id AND p.user_id = auth.uid()))
  );

-- The same rule for writers RLS does not bind (service role, SECURITY DEFINER
-- functions), plus the columns the database keeps. Only references that change
-- are looked up: when an account is deleted, one reference can be set to NULL
-- while another still names a row that has just gone.
CREATE OR REPLACE FUNCTION public.deals_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_new boolean := TG_OP = 'INSERT' OR NEW.user_id IS DISTINCT FROM OLD.user_id;
BEGIN
  IF TG_OP = 'INSERT' AND NEW.contact_id IS NULL THEN
    RAISE EXCEPTION 'A deal needs a client'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_needs_contact';
  END IF;

  IF (NEW.contact_id IS NOT NULL AND (v_new OR NEW.contact_id IS DISTINCT FROM OLD.contact_id)
      AND NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = NEW.contact_id AND user_id = NEW.user_id))
    OR (NEW.lead_id IS NOT NULL AND (v_new OR NEW.lead_id IS DISTINCT FROM OLD.lead_id)
      AND NOT EXISTS (SELECT 1 FROM public.leads WHERE id = NEW.lead_id AND user_id = NEW.user_id))
    OR (NEW.listing_id IS NOT NULL AND (v_new OR NEW.listing_id IS DISTINCT FROM OLD.listing_id)
      AND NOT EXISTS (SELECT 1 FROM public.listings WHERE id = NEW.listing_id AND user_id = NEW.user_id))
  THEN
    RAISE EXCEPTION 'A deal can only use your own clients, leads and listings'
      USING ERRCODE = 'check_violation', DETAIL = 'deal_reference_not_owned';
  END IF;

  -- Kept on the deal so it still says what was sold once the listing is gone.
  IF NEW.listing_id IS NOT NULL AND btrim(coalesce(NEW.property_address, '')) = '' THEN
    SELECT left(concat_ws(', ', nullif(btrim(address), ''), nullif(btrim(city), '')), 300)
      INTO NEW.property_address
      FROM public.listings WHERE id = NEW.listing_id;
  END IF;

  IF TG_OP = 'INSERT' OR NEW.stage IS DISTINCT FROM OLD.stage THEN
    NEW.stage_changed_at := now();
  ELSE
    NEW.stage_changed_at := OLD.stage_changed_at;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.deals_before_write() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS deals_before_write ON public.deals;
CREATE TRIGGER deals_before_write
  BEFORE INSERT OR UPDATE ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.deals_before_write();

-- A deal does not change sides: its stage history would stop making sense.
DROP TRIGGER IF EXISTS guard_frozen_columns ON public.deals;
CREATE TRIGGER guard_frozen_columns
  BEFORE UPDATE OF side, created_at ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.guard_frozen_columns('side', 'created_at');

-- ---------------------------------------------------------------------------
-- Stage history: written by the trigger below and by nothing else, so a move
-- cannot be skipped, backdated or edited. It goes only with its deal.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.deal_stage_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id uuid NOT NULL REFERENCES public.deals(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- NULL on the first row, when the deal was started.
  from_stage text,
  to_stage text NOT NULL,
  from_status text,
  to_status text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_deal_stage_history_deal ON public.deal_stage_history (deal_id, changed_at);
CREATE INDEX IF NOT EXISTS idx_deal_stage_history_user ON public.deal_stage_history (user_id);

COMMENT ON TABLE public.deal_stage_history IS
  'US-704: every stage and status change of a deal, written by record_deal_stage_change().';

ALTER TABLE public.deal_stage_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.deal_stage_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.deal_stage_history TO authenticated;

DROP POLICY IF EXISTS "Agents read their own deal history" ON public.deal_stage_history;
CREATE POLICY "Agents read their own deal history"
  ON public.deal_stage_history FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.record_deal_stage_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.deal_stage_history (deal_id, user_id, to_stage, to_status)
    VALUES (NEW.id, NEW.user_id, NEW.stage, NEW.status);
  ELSIF NEW.stage IS DISTINCT FROM OLD.stage OR NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.deal_stage_history (deal_id, user_id, from_stage, to_stage, from_status, to_status)
    VALUES (NEW.id, NEW.user_id, OLD.stage, NEW.stage, OLD.status, NEW.status);
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.record_deal_stage_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS record_deal_stage_change ON public.deals;
CREATE TRIGGER record_deal_stage_change
  AFTER INSERT OR UPDATE ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.record_deal_stage_change();

-- ---------------------------------------------------------------------------
-- One client per lead. The app checks before it converts a lead, but two tabs
-- can both check and then both add. Where that has already happened the oldest
-- client keeps the link; the others stay, unlinked.
-- ---------------------------------------------------------------------------
UPDATE public.contacts c
   SET lead_id = NULL
 WHERE c.lead_id IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM public.contacts o
      WHERE o.user_id = c.user_id
        AND o.lead_id = c.lead_id
        AND (o.created_at, o.id) < (c.created_at, c.id)
   );

CREATE UNIQUE INDEX IF NOT EXISTS contacts_one_per_lead
  ON public.contacts (user_id, lead_id) WHERE lead_id IS NOT NULL;
