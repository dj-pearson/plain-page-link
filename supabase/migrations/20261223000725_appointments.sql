-- US-725: appointments. Showings, consultations, closings: when, where, with
-- whom and how it went.
--
-- Private to the agent who made it, like deals: no anon grant and no team
-- policy, because notes hold door and lockbox codes. It can point at the
-- agent's own client, lead, deal and listing, and each is SET NULL when that
-- record is deleted: the appointment still happened.
--
-- Times are instants, as in open_houses; the app shows them in
-- profiles.timezone.

CREATE TABLE IF NOT EXISTS public.appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  lead_id uuid REFERENCES public.leads(id) ON DELETE SET NULL,
  deal_id uuid REFERENCES public.deals(id) ON DELETE SET NULL,
  listing_id uuid REFERENCES public.listings(id) ON DELETE SET NULL,
  -- APPOINTMENT_KINDS in _shared/appointments.ts; a test holds the two together.
  kind text NOT NULL CHECK (kind IN ('showing', 'buyer_consultation', 'listing_appointment', 'closing', 'other')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  location text CHECK (length(location) <= 300),
  notes text CHECK (length(notes) <= 2000),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed', 'cancelled', 'no_show')),
  -- The calendar entry's version: a calendar replaces the copy it holds only
  -- with a higher one. Written by appointments_before_write.
  sequence integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointments_ends_after_start CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '24 hours')
);

CREATE INDEX IF NOT EXISTS idx_appointments_user_start ON public.appointments (user_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_appointments_contact ON public.appointments (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_appointments_lead ON public.appointments (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_appointments_deal ON public.appointments (deal_id) WHERE deal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_appointments_listing ON public.appointments (listing_id) WHERE listing_id IS NOT NULL;

COMMENT ON TABLE public.appointments IS
  'US-725: an agent''s showings and meetings. Owner only; never served to visitors or teammates.';
COMMENT ON COLUMN public.appointments.notes IS
  'Private to the agent (door and lockbox codes). Never put in an email or a calendar entry a client gets.';

ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.appointments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.appointments TO authenticated;
GRANT ALL ON public.appointments TO service_role;

DROP POLICY IF EXISTS "Agents manage their own appointments" ON public.appointments;
CREATE POLICY "Agents manage their own appointments"
  ON public.appointments FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Which appointment a logged meeting came from. Unique, so one appointment is
-- one meeting; per agent, so nobody can take another agent's place in it.
ALTER TABLE public.contact_interactions
  ADD COLUMN IF NOT EXISTS appointment_id uuid REFERENCES public.appointments(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS contact_interactions_one_per_appointment
  ON public.contact_interactions (appointment_id, user_id) WHERE appointment_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- What it points at is the agent's own, for every writer. SECURITY DEFINER so
-- that the check does not depend on what the writer can see. Only references
-- that change are looked up (see deals_before_write).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.appointments_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_new boolean := TG_OP = 'INSERT' OR NEW.user_id IS DISTINCT FROM OLD.user_id;
BEGIN
  -- A lead who is already a client: the appointment is on both.
  IF TG_OP = 'INSERT' AND NEW.contact_id IS NULL AND NEW.lead_id IS NOT NULL THEN
    SELECT contact_id INTO NEW.contact_id FROM public.contact_leads
     WHERE lead_id = NEW.lead_id AND user_id = NEW.user_id;
  END IF;

  IF (NEW.contact_id IS NOT NULL AND (v_new OR NEW.contact_id IS DISTINCT FROM OLD.contact_id)
      AND NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = NEW.contact_id AND user_id = NEW.user_id))
    OR (NEW.lead_id IS NOT NULL AND (v_new OR NEW.lead_id IS DISTINCT FROM OLD.lead_id)
      AND NOT EXISTS (SELECT 1 FROM public.leads WHERE id = NEW.lead_id AND user_id = NEW.user_id))
    OR (NEW.deal_id IS NOT NULL AND (v_new OR NEW.deal_id IS DISTINCT FROM OLD.deal_id)
      AND NOT EXISTS (SELECT 1 FROM public.deals WHERE id = NEW.deal_id AND user_id = NEW.user_id))
    OR (NEW.listing_id IS NOT NULL AND (v_new OR NEW.listing_id IS DISTINCT FROM OLD.listing_id)
      AND NOT EXISTS (SELECT 1 FROM public.listings WHERE id = NEW.listing_id AND user_id = NEW.user_id))
  THEN
    RAISE EXCEPTION 'An appointment can only use your own clients, leads, deals and listings'
      USING ERRCODE = 'check_violation', DETAIL = 'appointment_reference_not_owned';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.sequence := 0;
  ELSE
    -- What a calendar entry shows, and whether it is still on.
    NEW.sequence := OLD.sequence + CASE
      WHEN (NEW.kind, NEW.starts_at, NEW.ends_at, coalesce(btrim(NEW.location), ''), NEW.status = 'cancelled')
        IS DISTINCT FROM
           (OLD.kind, OLD.starts_at, OLD.ends_at, coalesce(btrim(OLD.location), ''), OLD.status = 'cancelled')
      THEN 1 ELSE 0 END;
    NEW.created_at := OLD.created_at;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.appointments_before_write() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS appointments_before_write ON public.appointments;
CREATE TRIGGER appointments_before_write
  BEFORE INSERT OR UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.appointments_before_write();

-- ---------------------------------------------------------------------------
-- Completing one is a meeting on the client, once: only the change to
-- 'completed' writes it. Changing it back takes the meeting away again, and
-- contact_interactions_touch_contact puts the stay-in-touch clock back with it.
-- A lead who is not a client yet gets it on the lead's own timeline.
--
-- SECURITY INVOKER: the agent may write each of these rows already.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_completed_appointment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_contact uuid := NEW.contact_id;
  v_what text;
  v_at timestamptz := least(NEW.starts_at, now());
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.status = OLD.status THEN
      RETURN NULL;
    END IF;
    IF OLD.status = 'completed' THEN
      DELETE FROM public.contact_interactions WHERE appointment_id = NEW.id AND user_id = NEW.user_id;
      DELETE FROM public.lead_activities
       WHERE lead_id = NEW.lead_id AND user_id = NEW.user_id AND activity_type = 'meeting'
         AND metadata ->> 'appointment_id' = NEW.id::text;
    END IF;
  END IF;
  IF NEW.status <> 'completed' THEN
    RETURN NULL;
  END IF;

  v_what := CASE NEW.kind
    WHEN 'showing' THEN 'Showing'
    WHEN 'buyer_consultation' THEN 'Buyer consultation'
    WHEN 'listing_appointment' THEN 'Listing appointment'
    WHEN 'closing' THEN 'Closing'
    ELSE 'Appointment' END || coalesce(': ' || nullif(btrim(NEW.location), ''), '');

  -- Normally on the appointment already (appointments_follow_lead).
  IF v_contact IS NULL AND NEW.lead_id IS NOT NULL THEN
    SELECT contact_id INTO v_contact FROM public.contact_leads WHERE lead_id = NEW.lead_id AND user_id = NEW.user_id;
  END IF;

  IF v_contact IS NOT NULL THEN
    INSERT INTO public.contact_interactions (user_id, contact_id, kind, summary, occurred_at, appointment_id)
    VALUES (NEW.user_id, v_contact, 'meeting', v_what, v_at, NEW.id)
    ON CONFLICT DO NOTHING;
  ELSIF NEW.lead_id IS NOT NULL THEN
    INSERT INTO public.lead_activities
      (lead_id, user_id, activity_type, title, meeting_type, meeting_scheduled_at, activity_at, is_internal, metadata)
    VALUES (NEW.lead_id, NEW.user_id, 'meeting', v_what, 'in_person', NEW.starts_at, v_at, false,
            jsonb_build_object('appointment_id', NEW.id));
    UPDATE public.leads SET contacted_at = v_at WHERE id = NEW.lead_id AND contacted_at IS NULL;
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.log_completed_appointment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS log_completed_appointment ON public.appointments;
CREATE TRIGGER log_completed_appointment
  AFTER INSERT OR UPDATE OF status ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.log_completed_appointment();

-- ---------------------------------------------------------------------------
-- An enquiry linked to a client after a showing was booked on it brings the
-- showing with it. contact_leads (20261223000715) holds every enquiry of a
-- client, not only the first. Runs as the writer, whose rows these are.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.appointments_follow_lead()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  UPDATE public.appointments SET contact_id = NEW.contact_id
   WHERE lead_id = NEW.lead_id AND user_id = NEW.user_id AND contact_id IS NULL;
  RETURN NULL;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.appointments_follow_lead() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS appointments_follow_lead ON public.contact_leads;
CREATE TRIGGER appointments_follow_lead
  AFTER INSERT ON public.contact_leads
  FOR EACH ROW EXECUTE FUNCTION public.appointments_follow_lead();
