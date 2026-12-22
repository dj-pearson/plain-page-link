-- US-717: clients come due without being set one by one.
--
-- contacts.touch_frequency_days was per client, and nothing but the form set
-- it, so an imported list never came due. A client with no number of their own
-- now follows the agent's number for that relationship, or the suggested one
-- until the agent changes it (Settings, "Staying in touch").
--
--   touch_frequency_days set        that number, as before
--   touch_never                     never remind; what an agent now picks for
--                                   "never", which used to be the same NULL as
--                                   "nobody has chosen"
--   neither                         the default for the relationship
--
-- A few hundred people must not come due on one day. touch_spread_from marks a
-- client who joined the schedule with a crowd: everyone in an import, everyone
-- already in the database when this runs, and everyone a changed default moves.
-- Their first date lands on one of the days from then to one full interval
-- later, picked from their id, so 800 past clients at 90 days is about nine a
-- day. Once contacted they follow the ordinary interval.
--
-- Existing clients: those with their own number are untouched. The rest had
-- NULL, which was the form's untouched starting value, so they follow the
-- defaults from today, spread as above. None of them is due the day this runs.

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS touch_never boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS touch_spread_from timestamptz;

COMMENT ON COLUMN public.contacts.touch_never IS
  'The agent said never to remind them about this client (US-717). A number in touch_frequency_days clears it.';
COMMENT ON COLUMN public.contacts.touch_spread_from IS
  'Set by trigger when the client joined the touch schedule with many others; their first date is spread over one interval from here (US-717).';

-- contacts carries a column grant (20261108000629).
-- touch_spread_from too: contact_touch_defaults_apply() reads it as the agent.
GRANT SELECT (touch_never, touch_spread_from) ON public.contacts TO authenticated;

CREATE TABLE IF NOT EXISTS public.contact_touch_defaults (
  -- The data export pages through every table by id.
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  relationship text NOT NULL CHECK (relationship IN (
    'active_buyer', 'active_seller', 'past_client', 'sphere', 'prospect',
    'referral_partner', 'vendor'
  )),
  -- NULL: never, for this relationship.
  days integer CHECK (days IS NULL OR days BETWEEN 1 AND 730),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, relationship)
);

COMMENT ON TABLE public.contact_touch_defaults IS
  'How often an agent wants to be reminded about each kind of client, where they changed it. No row means suggested_touch_days(relationship) (US-717).';

ALTER TABLE public.contact_touch_defaults ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.contact_touch_defaults FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.contact_touch_defaults TO authenticated;
GRANT ALL ON public.contact_touch_defaults TO service_role;

CREATE POLICY "Agents read their own touch defaults"
  ON public.contact_touch_defaults FOR SELECT TO authenticated
  USING (auth.uid() = user_id);
CREATE POLICY "Agents add their own touch defaults"
  ON public.contact_touch_defaults FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Agents change their own touch defaults"
  ON public.contact_touch_defaults FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Mirrored by SUGGESTED_TOUCH_DAYS in src/lib/touchDefaults.ts; a test holds
-- the two together. NULL: never.
CREATE OR REPLACE FUNCTION public.suggested_touch_days(_relationship text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions, pg_temp
AS $function$
  SELECT CASE _relationship
    WHEN 'active_buyer' THEN 7
    WHEN 'active_seller' THEN 7
    WHEN 'past_client' THEN 90
    WHEN 'sphere' THEN 60
    WHEN 'prospect' THEN 30
    WHEN 'referral_partner' THEN 60
  END;
$function$;

-- Still SECURITY INVOKER: the default is read as the caller, who can read only
-- their own rows.
CREATE OR REPLACE FUNCTION public.contacts_set_next_touch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_days integer;
  v_first timestamptz;
BEGIN
  IF TG_OP = 'INSERT' AND NEW.touch_spread_from IS NULL AND NEW.source = 'Spreadsheet import' THEN
    -- The source import_contacts() writes.
    NEW.touch_spread_from := now();
  END IF;

  IF NEW.touch_frequency_days IS NOT NULL THEN
    NEW.touch_never := false;
    NEW.next_touch_at := COALESCE(NEW.last_contacted_at, NEW.created_at, now())
      + make_interval(days => NEW.touch_frequency_days);
  ELSE
    IF NOT NEW.touch_never THEN
      SELECT d.days INTO v_days FROM public.contact_touch_defaults d
       WHERE d.user_id = NEW.user_id AND d.relationship = NEW.relationship;
      IF NOT FOUND THEN
        v_days := public.suggested_touch_days(NEW.relationship);
      END IF;
    END IF;

    -- NULL when v_days is: never.
    NEW.next_touch_at := COALESCE(NEW.last_contacted_at, NEW.created_at, now())
      + make_interval(days => v_days);
    IF v_days IS NOT NULL AND NEW.touch_spread_from IS NOT NULL
       AND (NEW.last_contacted_at IS NULL OR NEW.last_contacted_at <= NEW.touch_spread_from) THEN
      v_first := NEW.touch_spread_from
        + make_interval(days => 1 + ((hashtextextended(NEW.id::text, 0) & 2147483647) % v_days)::integer);
      NEW.next_touch_at := CASE
        WHEN NEW.last_contacted_at IS NULL THEN v_first
        ELSE GREATEST(NEW.next_touch_at, v_first)
      END;
    END IF;
  END IF;

  -- A schedule change made for a crowd is not an edit of the client.
  IF TG_OP = 'INSERT' OR NEW.touch_spread_from IS NOT DISTINCT FROM OLD.touch_spread_from THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$function$;

-- A changed default moves everyone who follows it. Shortening one, or turning
-- one on, would otherwise make years of clients due at once, so whoever is not
-- already due is spread from now. Whoever is due stays measured from where
-- they were: changing a setting must not hide them.
CREATE OR REPLACE FUNCTION public.contact_touch_defaults_apply()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_before integer;
BEGIN
  v_before := CASE WHEN TG_OP = 'UPDATE' THEN OLD.days
                   ELSE public.suggested_touch_days(NEW.relationship) END;
  IF NEW.days IS DISTINCT FROM v_before THEN
    UPDATE public.contacts
       SET touch_spread_from = CASE WHEN next_touch_at <= now() THEN touch_spread_from ELSE now() END
     WHERE user_id = NEW.user_id
       AND relationship = NEW.relationship
       AND touch_frequency_days IS NULL
       AND NOT touch_never;
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS trg_contact_touch_defaults_apply ON public.contact_touch_defaults;
CREATE TRIGGER trg_contact_touch_defaults_apply
  AFTER INSERT OR UPDATE OF days ON public.contact_touch_defaults
  FOR EACH ROW EXECUTE FUNCTION public.contact_touch_defaults_apply();

UPDATE public.contacts
   SET touch_spread_from = now()
 WHERE touch_frequency_days IS NULL
   AND touch_spread_from IS NULL;
