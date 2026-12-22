-- US-732: erasing an account removes its files.
--
-- process_scheduled_account_deletions() cannot reach storage, so the job that
-- calls it (supabase/functions/_shared/account-files.ts) removes the files
-- afterwards. account_deletion_log is what outlives the account, so it is also
-- where the job finds erased accounts whose files are still to go. NULL means
-- not finished: every account erased before this is NULL, and so is picked up.

ALTER TABLE public.account_deletion_log
  ADD COLUMN IF NOT EXISTS files_removed_at timestamptz;

COMMENT ON COLUMN public.account_deletion_log.files_removed_at IS
  'US-732: when storage was confirmed to hold no file of this erased account. NULL on a completed row means the hourly job still has to look.';
