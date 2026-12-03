-- US-710: refuse ciphertext written into profiles.phone from the browser.
--
-- Applied now rather than held in pending/: since US-706, pii-crypto refuses
-- to encrypt profiles.phone for a browser (BROWSER_ENCRYPT_FIELDS), so a tab
-- still running a pre-US-706 bundle already cannot save a sealed phone; this
-- trigger adds no new refusal for it. Only a pre-US-705 bundle (values-only
-- encrypt, enc:v1) could still produce ciphertext, and it gets the message
-- below, which tells the agent to reload.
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
-- Match. The marker anywhere in the value, any case: ' enc:v1:…' and
-- 'ENC:…' are refused too, because a reader that trims (agent-contact.ts
-- agentPhone did) would otherwise open them. A phone number never contains it.
--
-- Scope. Only a CHANGE of phone to an enc: value is refused, so a row that
-- still holds ciphertext from before the unseal can save its other fields.
-- Only anon/authenticated are refused, including through a SECURITY DEFINER
-- function they call (the `role` setting survives the definer switch);
-- service_role (the unseal job, apply_pii_rewrap) is exempt. An upsert
-- (INSERT … ON CONFLICT DO UPDATE) from the browser that resends a still
-- sealed phone is refused, as the INSERT branch has no OLD to compare; no
-- client upserts profiles.

CREATE OR REPLACE FUNCTION public.refuse_profile_phone_ciphertext()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF NEW.phone IS NULL OR position('enc:' in lower(NEW.phone)) = 0 THEN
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
