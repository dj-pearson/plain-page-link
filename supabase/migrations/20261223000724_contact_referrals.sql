-- US-724: know which client sent which client.
--
-- contacts.referred_by is free text, and stays: whoever sent somebody is often
-- not a client. referred_by_contact_id points at one of the agent's own
-- clients when they are. Deleting that client clears it.
--
-- merge_contacts() (20261223000738) moves it when two records become one.

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS referred_by_contact_id uuid
    REFERENCES public.contacts(id) ON DELETE SET NULL
    CONSTRAINT contacts_not_referred_by_self CHECK (referred_by_contact_id <> id);

COMMENT ON COLUMN public.contacts.referred_by_contact_id IS
  'The client who referred this one: another contact of the same agent, held to that by trigger (US-724). referred_by is what the agent typed, and both may be set.';

-- For "who did they refer", and for the foreign key when a client is deleted.
CREATE INDEX IF NOT EXISTS idx_contacts_referred_by_contact
  ON public.contacts (referred_by_contact_id)
  WHERE referred_by_contact_id IS NOT NULL;

-- contacts carries a column grant (20261108000629).
GRANT SELECT (referred_by_contact_id) ON public.contacts TO authenticated;

-- A foreign key does not look at row level security, so without this one agent
-- could point at another's client. Runs as the writer: an agent can read all
-- of their own clients, which is everyone allowed here.
CREATE OR REPLACE FUNCTION public.contacts_check_referrer()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  IF NEW.referred_by_contact_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.contacts WHERE id = NEW.referred_by_contact_id AND user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'The client who referred them no longer exists. Choose another.'
      USING ERRCODE = 'check_violation', DETAIL = 'contact_referrer';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_contacts_check_referrer ON public.contacts;
CREATE TRIGGER trg_contacts_check_referrer
  BEFORE INSERT OR UPDATE OF referred_by_contact_id, user_id ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.contacts_check_referrer();
