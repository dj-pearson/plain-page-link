-- US-745: setup emails go only to agents who agreed to them.
--
-- The privacy policy promises tips by email only to people who opted in, and
-- US-702 sent them to everybody who had not switched them off. When the agent
-- agreed and the words they were shown are kept here. NULL means they never
-- agreed, which is everybody who signed up before this; nothing assumes
-- otherwise. Turning tips off keeps the record and sets
-- notification_preferences.setup_tips, as before.

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS setup_tips_agreed_at timestamptz;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS setup_tips_wording text;
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_setup_tips_agreement;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_setup_tips_agreement CHECK (
  (setup_tips_agreed_at IS NULL AND setup_tips_wording IS NULL)
  OR (setup_tips_agreed_at IS NOT NULL AND length(btrim(setup_tips_wording)) BETWEEN 1 AND 500)
);

COMMENT ON COLUMN public.profiles.setup_tips_agreed_at IS
  'When the agent agreed to setup emails (US-745); NULL = never. Written by handle_new_user and set_setup_tips only.';
COMMENT ON COLUMN public.profiles.setup_tips_wording IS 'The words they agreed to, as shown.';

-- As in 20260930000010, plus the agreement. Anything unusable is no agreement:
-- it must never cost anybody their signup.
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  resolved_username text;
  referrer text;
  agreed_wording text;
BEGIN
  resolved_username := public.derive_available_username(
    new.raw_user_meta_data ->> 'username',
    new.email,
    new.id
  );

  -- Only a username that exists counts as a referral.
  SELECT p.username INTO referrer
    FROM public.profiles p
   WHERE lower(p.username) = lower(nullif(btrim(new.raw_user_meta_data ->> 'ref'), ''))
   LIMIT 1;

  agreed_wording := nullif(btrim(new.raw_user_meta_data ->> 'setup_tips_wording'), '');
  IF length(agreed_wording) > 500 THEN
    agreed_wording := NULL;
  END IF;

  INSERT INTO public.profiles
    (id, username, full_name, referred_by, signup_source, setup_tips_agreed_at, setup_tips_wording)
  VALUES (
    new.id,
    resolved_username,
    COALESCE(new.raw_user_meta_data ->> 'full_name', ''),
    referrer,
    left(nullif(btrim(new.raw_user_meta_data ->> 'signup_source'), ''), 100),
    CASE WHEN agreed_wording IS NOT NULL THEN now() END,
    agreed_wording
  );

  -- ON CONFLICT so re-running against a partially-provisioned account (or a
  -- database where the trigger fired once already) is not fatal.
  INSERT INTO public.user_roles (user_id, role)
  VALUES (new.id, 'user')
  ON CONFLICT DO NOTHING;

  RETURN new;
END;
$function$;

-- The site can be live before this migration is applied. Whoever ticked the box
-- in between has their answer in the signup metadata, dated by the account.
UPDATE public.profiles p
   SET setup_tips_agreed_at = u.created_at,
       setup_tips_wording = btrim(u.raw_user_meta_data ->> 'setup_tips_wording')
  FROM auth.users u
 WHERE u.id = p.id
   AND p.setup_tips_agreed_at IS NULL
   AND u.created_at IS NOT NULL
   AND length(btrim(u.raw_user_meta_data ->> 'setup_tips_wording')) BETWEEN 1 AND 500;

-- The record says when it was made and what was shown, so an agent changes it
-- through set_setup_tips and not by writing the columns.
CREATE OR REPLACE FUNCTION public.guard_setup_tips_agreement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    NEW.setup_tips_agreed_at := CASE WHEN TG_OP = 'UPDATE' THEN OLD.setup_tips_agreed_at END;
    NEW.setup_tips_wording := CASE WHEN TG_OP = 'UPDATE' THEN OLD.setup_tips_wording END;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS guard_setup_tips_agreement ON public.profiles;
CREATE TRIGGER guard_setup_tips_agreement
  BEFORE INSERT OR UPDATE OF setup_tips_agreed_at, setup_tips_wording ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_setup_tips_agreement();

-- The switch in Settings, and the box in the setup wizard for an agent who
-- signed up with Google or Apple.
CREATE OR REPLACE FUNCTION public.set_setup_tips(p_on boolean, p_wording text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = '42501';
  END IF;
  IF p_on AND coalesce(length(btrim(p_wording)), 0) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'The words agreed to are missing' USING ERRCODE = '22023';
  END IF;
  UPDATE public.profiles
     SET notification_preferences = coalesce(notification_preferences, '{}'::jsonb)
           || jsonb_build_object('setup_tips', CASE WHEN p_on THEN 'on' ELSE 'off' END),
         setup_tips_agreed_at = CASE WHEN p_on THEN now() ELSE setup_tips_agreed_at END,
         setup_tips_wording = CASE WHEN p_on THEN btrim(p_wording) ELSE setup_tips_wording END
   WHERE id = auth.uid();
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.set_setup_tips(boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_setup_tips(boolean, text) TO authenticated, service_role;
