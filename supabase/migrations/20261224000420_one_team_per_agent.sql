-- US-420: an agent is on one team (owner decision, 2026-12).
--
-- Nothing stopped an agent accepting a second invitation, but the Team page
-- shows one team only, so the other one, and its leads, were out of sight.
--
-- Owning a team counts as being on it: the teams function gives every owner an
-- accepted 'owner' row, and the Team page shows an owner their own team before
-- any other. A pending invitation does not count, so anyone can be invited.
--
-- Agents already on two teams keep both. Only a new acceptance, a new team or a
-- change of owner is checked, never an existing row or a change of role.
--
-- Both tables are checked under one lock per agent, so two invitations opened
-- at the same moment, or one opened while creating a team, cannot both succeed.

CREATE OR REPLACE FUNCTION public.assert_no_other_team(p_user_id uuid, p_team_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  -- Held to the end of the transaction; the reads below then see whatever a
  -- transaction that held it before us committed.
  PERFORM pg_advisory_xact_lock(hashtextextended('one_team:' || p_user_id::text, 0));

  IF EXISTS (SELECT 1 FROM public.teams t WHERE t.owner_id = p_user_id AND t.id <> p_team_id)
     OR EXISTS (
       SELECT 1 FROM public.team_members m
        WHERE m.user_id = p_user_id AND m.accepted_at IS NOT NULL AND m.team_id <> p_team_id
     ) THEN
    RAISE EXCEPTION 'This agent is already on a team'
      USING ERRCODE = 'check_violation', DETAIL = 'already_on_a_team';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.refuse_second_membership()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  IF NEW.user_id IS NULL OR NEW.accepted_at IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.accepted_at IS NOT NULL
     AND OLD.user_id IS NOT DISTINCT FROM NEW.user_id AND OLD.team_id = NEW.team_id THEN
    RETURN NEW;
  END IF;
  PERFORM public.assert_no_other_team(NEW.user_id, NEW.team_id);
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.refuse_second_owned_team()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.owner_id IS DISTINCT FROM NEW.owner_id THEN
    PERFORM public.assert_no_other_team(NEW.owner_id, NEW.id);
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.assert_no_other_team(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.refuse_second_membership() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.refuse_second_owned_team() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_no_other_team(uuid, uuid) TO service_role;

DROP TRIGGER IF EXISTS refuse_second_membership ON public.team_members;
CREATE TRIGGER refuse_second_membership
  BEFORE INSERT OR UPDATE OF user_id, team_id, accepted_at ON public.team_members
  FOR EACH ROW EXECUTE FUNCTION public.refuse_second_membership();

DROP TRIGGER IF EXISTS refuse_second_owned_team ON public.teams;
CREATE TRIGGER refuse_second_owned_team
  BEFORE INSERT OR UPDATE OF owner_id ON public.teams
  FOR EACH ROW EXECUTE FUNCTION public.refuse_second_owned_team();
