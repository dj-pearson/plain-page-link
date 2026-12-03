-- US-710: refuse ciphertext written into profiles.phone from the browser.
--
-- PENDING. Move this file up to supabase/migrations/ only when BOTH hold:
--   1. The Pages build carrying US-706 (which stopped encrypting the phone
--      on save) has been live for at least 7 days, so no open tab still runs
--      a bundle that encrypts it. Until then such a tab's save would be
--      refused (with the message below, which tells the agent to reload).
--   2. Nothing else writes an enc: value to profiles.phone on purpose:
--        grep -rn "profiles.phone" supabase/functions src
--      shows only reads, the US-706 unseal (service role) and pii-crypto's
--      decrypt_profile.
-- See supabase/migrations/pending/README.md.
--
-- Why. profiles.phone is the agent's public number, plaintext since US-706.
-- Nothing stopped a browser from writing an enc: value into it, and a
-- published agent's phone ciphertext was readable by anyone while it was
-- still sealed. Pasting another agent's ciphertext into your own row made the
-- victim's row a "copy", which the unseal job holds rather than opens, so
-- their page showed no number until they retyped it. Pasting an old enc:v1
-- value from elsewhere (a locked lead's, say) and asking pii-crypto to
-- decrypt_profile it would open a value the caller should not see.
--
-- Scope. Only a CHANGE of phone to an enc: value is refused, so a row that
-- still holds ciphertext from before the unseal can save its other fields.
-- Only anon/authenticated are refused, including through a SECURITY DEFINER
-- function they call (the `role` setting survives the definer switch);
-- service_role (the unseal job) is exempt.

CREATE OR REPLACE FUNCTION public.refuse_profile_phone_ciphertext()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF NEW.phone IS NULL OR NEW.phone NOT LIKE 'enc:%' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.phone IS NOT DISTINCT FROM OLD.phone THEN
    RETURN NEW;
  END IF;
  IF current_user IN ('anon', 'authenticated')
     OR current_setting('role', true) IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'Enter your phone number itself. If you did not type an encrypted value, reload the page and save again.'
      USING ERRCODE = 'check_violation',
            DETAIL = 'profile_phone_ciphertext';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.refuse_profile_phone_ciphertext() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS refuse_profile_phone_ciphertext ON public.profiles;
CREATE TRIGGER refuse_profile_phone_ciphertext
  BEFORE INSERT OR UPDATE OF phone ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.refuse_profile_phone_ciphertext();
