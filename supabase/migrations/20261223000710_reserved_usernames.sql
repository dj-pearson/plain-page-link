-- US-710: a username that is also a page on the site is refused.
--
-- A built page wins over an agent at the same path (US-692), so an agent called
-- "press" would have an account and no public page. The browser refused a list
-- of words; the database refused none on an update, and its own shorter list at
-- signup had already drifted from the browser's.
--
-- is_reserved_username() is now the one list here, and
-- src/lib/usernameValidation.test.ts holds it equal to RESERVED_USERNAMES in the
-- browser and to the pages the site really has.
--
-- Nothing changes for an agent who already holds such a name. They are reported
-- at the end of this file, never renamed: the trigger looks only at a username
-- that is new or changing, so they can still edit everything else.

CREATE OR REPLACE FUNCTION public.is_reserved_username(_username text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions, pg_temp
AS $function$
  SELECT COALESCE(lower(btrim(_username)) = ANY (ARRAY[
    '404', '_headers', '_redirects', 'about', 'acceptable-use', 'accessibility',
    'admin', 'administrator', 'agent', 'agentbio', 'api', 'assets', 'auth', 'bio',
    'blog', 'contact', 'cookies', 'dashboard', 'dev', 'dmca', 'features', 'for',
    'for-real-estate-agents', 'ftp', 'help', 'icons', 'index',
    'instagram-bio-for-realtors', 'legal', 'listing', 'login', 'logout', 'mail',
    'offline', 'onboarding', 'open-house', 'press', 'pricing', 'privacy',
    'privacy-choices', 'prod', 'profile', 'realestate', 'realtor', 'register', 'root',
    'scripts', 'settings', 'signup', 'smtp', 'staging', 'support', 'team', 'terms',
    'test', 'tools', 'unsubscribe', 'www'
  ]), false);
$function$;

COMMENT ON FUNCTION public.is_reserved_username(text) IS
  'US-710: words an agent cannot take as a username because the site uses them. Same list as RESERVED_USERNAMES in src/lib/usernameValidation.ts.';

CREATE OR REPLACE FUNCTION public.refuse_reserved_username()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.username IS NOT DISTINCT FROM OLD.username THEN
    RETURN NEW;
  END IF;
  IF public.is_reserved_username(NEW.username) THEN
    RAISE EXCEPTION 'This username is reserved'
      USING ERRCODE = 'check_violation', DETAIL = 'reserved_username';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS refuse_reserved_username ON public.profiles;
CREATE TRIGGER refuse_reserved_username
  BEFORE INSERT OR UPDATE OF username ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.refuse_reserved_username();

-- Signup: unchanged except that the list is the shared one.
CREATE OR REPLACE FUNCTION public.derive_available_username(
  p_requested text,
  p_email text,
  p_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  base      text;
  candidate text;
  suffix    int := 1;
BEGIN
  -- Prefer what the user chose; fall back to the local part of their email.
  base := COALESCE(NULLIF(trim(p_requested), ''), split_part(COALESCE(p_email, ''), '@', 1));
  base := lower(base);

  -- Drop anything usernameSchema would reject.
  base := regexp_replace(base, '[^a-z0-9_-]', '', 'g');
  base := left(base, 30);

  -- Too short (or emptied out entirely) and reserved names both fall back to a
  -- stable, collision-resistant value derived from the user id.
  IF length(base) < 3 OR public.is_reserved_username(base) THEN
    base := 'user-' || left(replace(p_user_id::text, '-', ''), 8);
  END IF;

  candidate := base;

  -- Deterministic suffixing on collision. Bounded so a pathological case cannot
  -- spin: after 50 tries fall back to the user id, which is unique by
  -- construction.
  WHILE EXISTS (SELECT 1 FROM public.profiles WHERE lower(username) = candidate) LOOP
    suffix := suffix + 1;
    IF suffix > 50 THEN
      RETURN left(replace(p_user_id::text, '-', ''), 20);
    END IF;
    -- Keep room for the suffix inside the 30-char limit.
    candidate := left(base, 30 - (length(suffix::text) + 1)) || '-' || suffix::text;
  END LOOP;

  RETURN candidate;
END;
$function$;

-- The live check while typing: unchanged except for reserved words.
CREATE OR REPLACE FUNCTION public.check_username_available(
  _username text,
  _current_user_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
BEGIN
  -- An empty or absent name is not "available" — it is not a username.
  IF _username IS NULL OR btrim(_username) = '' THEN
    RETURN false;
  END IF;

  -- Free or not, nobody new may take it. Its present holder may keep it.
  IF public.is_reserved_username(_username)
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles
       WHERE lower(username) = lower(btrim(_username)) AND id = _current_user_id
     ) THEN
    RETURN false;
  END IF;

  -- IS DISTINCT FROM, not !=: with a NULL _current_user_id (the signup case)
  -- `id != NULL` is NULL for every row, so the EXISTS found nothing and every
  -- username read as available.
  RETURN NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE lower(username) = lower(btrim(_username))
      AND id IS DISTINCT FROM _current_user_id
  );
END;
$function$;

-- Report, do not rename. To list them again at any time:
--   SELECT id, username, is_published FROM public.profiles
--    WHERE public.is_reserved_username(username);
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT id, username, is_published FROM public.profiles
    WHERE public.is_reserved_username(username)
    ORDER BY username
  LOOP
    RAISE WARNING 'US-710: profile % holds the reserved username "%" (published: %). Not renamed.',
      r.id, r.username, r.is_published;
  END LOOP;
END;
$$;
