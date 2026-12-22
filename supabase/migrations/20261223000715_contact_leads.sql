-- US-715: a client can have more than one enquiry.
--
-- contacts.lead_id holds one lead, so linking a client's second enquiry took
-- the link away from the first, which then offered "Add to clients" again.
-- contact_leads holds every enquiry of every client.
--
-- A table rather than a leads.contact_id column: a lead may be a client of both
-- its owner and the teammate it is assigned to, each in their own records
-- (contacts_one_per_lead has always been per agent), and a column holds one.
-- It also leaves the column grants on leads (US-254) alone.
--
-- contacts.lead_id stays what it is read as (workflows, buyer matches, sample
-- data): the lead the client was made from, or the first one linked. Writing it
-- still links the lead, so an app from before this migration keeps working.
--
-- A link opens nothing. A locked lead's details are sealed by its ciphertext
-- (locked_lead_ciphertexts), not by who it is linked to.
--
-- merge_contacts() (20261223000738) moves these rows.

CREATE TABLE IF NOT EXISTS public.contact_leads (
  -- The data export pages through every table by id.
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_leads_one_client_per_lead UNIQUE (user_id, lead_id)
);

CREATE INDEX IF NOT EXISTS idx_contact_leads_contact ON public.contact_leads (contact_id);
CREATE INDEX IF NOT EXISTS idx_contact_leads_lead ON public.contact_leads (lead_id);

COMMENT ON TABLE public.contact_leads IS
  'US-715: which enquiries are which client''s. Many leads to a client; one client to a lead, for each agent. contacts.lead_id is only the first of them.';

ALTER TABLE public.contact_leads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.contact_leads FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.contact_leads TO service_role;
-- UPDATE is for merge_contacts(), which runs as the agent.
GRANT SELECT, INSERT, UPDATE (contact_id) ON public.contact_leads TO authenticated;

DROP POLICY IF EXISTS "Agents read their own client enquiries" ON public.contact_leads;
CREATE POLICY "Agents read their own client enquiries"
  ON public.contact_leads FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Agents link their leads to their clients" ON public.contact_leads;
CREATE POLICY "Agents link their leads to their clients"
  ON public.contact_leads FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = contact_id AND c.user_id = auth.uid())
    AND EXISTS (SELECT 1 FROM public.leads l
                 WHERE l.id = lead_id AND (l.user_id = auth.uid() OR l.assigned_to = auth.uid()))
  );

-- The lead is not looked at: it cannot change, and it may have been assigned to
-- somebody else since it was linked.
DROP POLICY IF EXISTS "Agents move links between their clients" ON public.contact_leads;
CREATE POLICY "Agents move links between their clients"
  ON public.contact_leads FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = contact_id AND c.user_id = auth.uid())
  );

-- ---------------------------------------------------------------------------
-- What is linked today, then the links that were taken away: a deal says which
-- client it is for and which of their leads it came from.
-- ---------------------------------------------------------------------------
INSERT INTO public.contact_leads (user_id, contact_id, lead_id)
SELECT c.user_id, c.id, c.lead_id FROM public.contacts c WHERE c.lead_id IS NOT NULL
ON CONFLICT (user_id, lead_id) DO NOTHING;

INSERT INTO public.contact_leads (user_id, contact_id, lead_id)
SELECT DISTINCT ON (d.user_id, d.lead_id) d.user_id, d.contact_id, d.lead_id
  FROM public.deals d
 WHERE d.lead_id IS NOT NULL AND d.contact_id IS NOT NULL
 ORDER BY d.user_id, d.lead_id, d.created_at, d.id
ON CONFLICT (user_id, lead_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- The two stay in step. Both run as the writer, so the policies above decide.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.contacts_link_lead()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_contact uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.lead_id IS NOT DISTINCT FROM OLD.lead_id THEN
    RETURN NULL;
  END IF;
  SELECT contact_id INTO v_contact FROM public.contact_leads
   WHERE user_id = NEW.user_id AND lead_id = NEW.lead_id;
  IF v_contact = NEW.id THEN
    RETURN NULL;
  END IF;
  -- Already another client's: refused by contact_leads_one_client_per_lead, as
  -- contacts_one_per_lead refuses it, and the app takes that client instead.
  INSERT INTO public.contact_leads (user_id, contact_id, lead_id)
  VALUES (NEW.user_id, NEW.id, NEW.lead_id);
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS contacts_link_lead ON public.contacts;
CREATE TRIGGER contacts_link_lead
  AFTER INSERT OR UPDATE OF lead_id ON public.contacts
  FOR EACH ROW WHEN (NEW.lead_id IS NOT NULL)
  EXECUTE FUNCTION public.contacts_link_lead();

CREATE OR REPLACE FUNCTION public.contact_leads_first_lead()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  UPDATE public.contacts SET lead_id = NEW.lead_id WHERE id = NEW.contact_id AND lead_id IS NULL;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS contact_leads_first_lead ON public.contact_leads;
CREATE TRIGGER contact_leads_first_lead
  AFTER INSERT ON public.contact_leads
  FOR EACH ROW EXECUTE FUNCTION public.contact_leads_first_lead();

REVOKE EXECUTE ON FUNCTION public.contacts_link_lead() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.contact_leads_first_lead() FROM PUBLIC, anon, authenticated;
