-- US-716: a call, text, email or meeting logged on a client's enquiry counts as
-- being in touch with the client.
--
-- contacts.last_contacted_at moved only with contact_interactions, so a client
-- the agent had just phoned from the lead still came up as due.
--
-- The rules:
--   * What counts is what the agent did: not a note, a task, what the visitor
--     sent, or the "new lead" email notify-lead sends the agent, which it
--     records on the lead as an email too.
--   * It counts for the person who did it. A teammate the lead is assigned to
--     has their own client record, and their call is not the owner's.
--   * It moves the date forward, never back.
--   * It never costs the activity: an error here is a warning.
--   * Taking the entry back takes the date back, as for contact_interactions
--     (US-610), but only when that entry is what set it. Deleting the lead is
--     not taking back the calls made on it.
--
-- Needs contact_leads (20261223000715).

CREATE OR REPLACE FUNCTION public.lead_activity_is_touch(_activity_type text, _metadata jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions, pg_temp
AS $function$
  SELECT coalesce(_activity_type IN ('call', 'sms', 'email', 'meeting'), false)
     AND coalesce(_metadata ->> 'source', '') <> 'notify-lead';
$function$;

COMMENT ON FUNCTION public.lead_activity_is_touch(text, jsonb) IS
  'US-716: whether a lead_activities row is the agent being in touch with the person.';

-- The latest touch on record for a client, in either log. NULL when none.
CREATE OR REPLACE FUNCTION public.latest_contact_touch(_contact_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public, extensions, pg_temp
AS $function$
  SELECT greatest(
    (SELECT max(i.occurred_at) FROM public.contact_interactions i
      WHERE i.contact_id = _contact_id AND i.kind <> 'note'),
    (SELECT max(a.activity_at) FROM public.contact_leads k
       JOIN public.lead_activities a ON a.lead_id = k.lead_id AND a.user_id = k.user_id
      WHERE k.contact_id = _contact_id
        AND public.lead_activity_is_touch(a.activity_type, a.metadata)));
$function$;

-- All three run as the writer: the client is theirs, and row level security
-- keeps it to that.
REVOKE EXECUTE ON FUNCTION public.lead_activity_is_touch(text, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.latest_contact_touch(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lead_activity_is_touch(text, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.latest_contact_touch(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.lead_activity_touches_client()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  BEGIN
    IF TG_OP = 'INSERT' THEN
      UPDATE public.contacts c
         SET last_contacted_at = NEW.activity_at
        FROM public.contact_leads k
       WHERE k.lead_id = NEW.lead_id AND k.user_id = NEW.user_id
         AND c.id = k.contact_id
         AND (c.last_contacted_at IS NULL OR c.last_contacted_at < NEW.activity_at);
    ELSIF EXISTS (SELECT 1 FROM public.leads WHERE id = OLD.lead_id) THEN
      UPDATE public.contacts c
         SET last_contacted_at = public.latest_contact_touch(c.id)
        FROM public.contact_leads k
       WHERE k.lead_id = OLD.lead_id AND k.user_id = OLD.user_id
         AND c.id = k.contact_id
         AND c.last_contacted_at = OLD.activity_at;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'last contact was not updated for the client of lead % (%)', coalesce(NEW.lead_id, OLD.lead_id), SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.lead_activity_touches_client() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS lead_activity_touches_client_insert ON public.lead_activities;
CREATE TRIGGER lead_activity_touches_client_insert
  AFTER INSERT ON public.lead_activities
  FOR EACH ROW WHEN (NEW.lead_id IS NOT NULL AND public.lead_activity_is_touch(NEW.activity_type, NEW.metadata))
  EXECUTE FUNCTION public.lead_activity_touches_client();

DROP TRIGGER IF EXISTS lead_activity_touches_client_delete ON public.lead_activities;
CREATE TRIGGER lead_activity_touches_client_delete
  AFTER DELETE ON public.lead_activities
  FOR EACH ROW WHEN (OLD.lead_id IS NOT NULL AND public.lead_activity_is_touch(OLD.activity_type, OLD.metadata))
  EXECUTE FUNCTION public.lead_activity_touches_client();

-- ---------------------------------------------------------------------------
-- Linking an enquiry the agent has already called brings that call with it.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.contact_leads_first_lead()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_touch timestamptz;
BEGIN
  UPDATE public.contacts SET lead_id = NEW.lead_id WHERE id = NEW.contact_id AND lead_id IS NULL;
  SELECT max(a.activity_at) INTO v_touch FROM public.lead_activities a
   WHERE a.lead_id = NEW.lead_id AND a.user_id = NEW.user_id
     AND public.lead_activity_is_touch(a.activity_type, a.metadata);
  UPDATE public.contacts SET last_contacted_at = v_touch
   WHERE id = NEW.contact_id AND v_touch IS NOT NULL
     AND (last_contacted_at IS NULL OR last_contacted_at < v_touch);
  RETURN NULL;
END;
$function$;

-- And for those linked before now.
WITH touched AS (
  SELECT k.contact_id, max(a.activity_at) AS at
    FROM public.contact_leads k
    JOIN public.lead_activities a ON a.lead_id = k.lead_id AND a.user_id = k.user_id
   WHERE public.lead_activity_is_touch(a.activity_type, a.metadata)
   GROUP BY k.contact_id
)
UPDATE public.contacts c SET last_contacted_at = t.at
  FROM touched t
 WHERE t.contact_id = c.id AND (c.last_contacted_at IS NULL OR c.last_contacted_at < t.at);

-- ---------------------------------------------------------------------------
-- Deleting a logged touch goes back to the latest one left in either log. This
-- is 20261108000610 with latest_contact_touch() in place of a max over
-- contact_interactions alone. The trigger runs after the row is gone or
-- changed, so an edited entry is read as it now is.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.contact_interactions_touch_contact()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  -- The old version leaving: roll back if it was the latest touch.
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.kind <> 'note' THEN
    UPDATE public.contacts c
       SET last_contacted_at = public.latest_contact_touch(c.id)
     WHERE c.id = OLD.contact_id
       AND c.last_contacted_at IS NOT NULL
       AND c.last_contacted_at <= OLD.occurred_at;
  END IF;

  -- The new version arriving: move forward, never back.
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.kind <> 'note' THEN
    UPDATE public.contacts
       SET last_contacted_at = GREATEST(COALESCE(last_contacted_at, NEW.occurred_at), NEW.occurred_at)
     WHERE id = NEW.contact_id;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;
