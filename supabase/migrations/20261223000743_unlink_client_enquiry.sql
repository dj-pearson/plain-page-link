-- US-743: an enquiry linked to the wrong client can be unlinked.
--
-- contact_leads (20261223000715) let an agent link and never undo it, and the
-- mistake grew: calls on the enquiry moved the wrong client's last contact and
-- its showings sat on the wrong record.
--
-- unlink_client_enquiry() undoes what the link did, in one transaction:
--   * contacts.lead_id moves to the client's earliest other enquiry, or NULL;
--   * the enquiry's appointments leave the client, and a meeting one of them
--     logged moves to the enquiry's own timeline, so linking the right client
--     later brings it along (appointments_follow_lead, latest_contact_touch).
--     An appointment made on a deal is the deal's, and stays;
--   * last contact goes back to the latest touch left, only when a touch on
--     this enquiry is what set it, as for an entry taken back (US-716).
-- Deals name their client themselves and are not changed.
--
-- A function and not a trigger on the link's deletion: deleting a lead, a
-- client or an account takes links away too, and none of those is this.

GRANT DELETE ON public.contact_leads TO authenticated;

DROP POLICY IF EXISTS "Agents unlink enquiries from their clients" ON public.contact_leads;
CREATE POLICY "Agents unlink enquiries from their clients"
  ON public.contact_leads FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- Runs as the agent, so row level security decides whose rows these are.
CREATE OR REPLACE FUNCTION public.unlink_client_enquiry(p_contact_id uuid, p_lead_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_appointments uuid[];
  v_touch timestamptz;
BEGIN
  PERFORM 1 FROM public.contacts WHERE id = p_contact_id AND user_id = v_uid FOR UPDATE;
  DELETE FROM public.contact_leads
   WHERE contact_id = p_contact_id AND lead_id = p_lead_id AND user_id = v_uid;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.contacts
     SET lead_id = (SELECT k.lead_id FROM public.contact_leads k
                     WHERE k.contact_id = p_contact_id AND k.user_id = v_uid
                     ORDER BY k.created_at, k.id LIMIT 1)
   WHERE id = p_contact_id AND lead_id = p_lead_id;

  -- Read before the meetings below join it: they set the date from the client's
  -- own log, and the trigger there puts it back.
  SELECT max(a.activity_at) INTO v_touch FROM public.lead_activities a
   WHERE a.lead_id = p_lead_id AND a.user_id = v_uid
     AND public.lead_activity_is_touch(a.activity_type, a.metadata);

  WITH moved AS (
    UPDATE public.appointments SET contact_id = NULL
     WHERE lead_id = p_lead_id AND contact_id = p_contact_id AND user_id = v_uid AND deal_id IS NULL
    RETURNING id
  )
  SELECT coalesce(array_agg(id), '{}') INTO v_appointments FROM moved;

  INSERT INTO public.lead_activities
    (lead_id, user_id, activity_type, title, meeting_type, meeting_scheduled_at, activity_at, is_internal, metadata)
  SELECT p_lead_id, v_uid, 'meeting', i.summary, 'in_person', a.starts_at, i.occurred_at, false,
         jsonb_build_object('appointment_id', a.id)
    FROM public.contact_interactions i
    JOIN public.appointments a ON a.id = i.appointment_id
   WHERE i.contact_id = p_contact_id AND i.user_id = v_uid AND a.id = ANY (v_appointments);

  DELETE FROM public.contact_interactions i
   WHERE i.contact_id = p_contact_id AND i.user_id = v_uid
     AND i.appointment_id = ANY (v_appointments);

  UPDATE public.contacts SET last_contacted_at = public.latest_contact_touch(id)
   WHERE id = p_contact_id AND last_contacted_at = v_touch;
  RETURN true;
END;
$function$;

COMMENT ON FUNCTION public.unlink_client_enquiry(uuid, uuid) IS
  'US-743: takes an enquiry off a client it was linked to by mistake, with the appointments and last contact it brought. False when it was not linked.';

REVOKE EXECUTE ON FUNCTION public.unlink_client_enquiry(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unlink_client_enquiry(uuid, uuid) TO authenticated, service_role;
