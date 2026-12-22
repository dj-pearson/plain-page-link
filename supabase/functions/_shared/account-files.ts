/**
 * The files of an erased account (US-732).
 *
 * Erasure is a database function (process_scheduled_account_deletions) and
 * cannot reach storage, so an erased agent's listing photos, headshot and logo
 * stayed public at their addresses.
 *
 * Order: the account first, then its files. Files cannot be put back, and the
 * erasure can still be refused or roll back after we ask for it, so files-first
 * could strip a live account. With the account gone, the worst a storage fault
 * can do is leave files for the next run: account_deletion_log outlives the
 * account, and its row stays on the list until files_removed_at is set. That
 * also picks up accounts erased before this existed.
 *
 * What may be deleted, and nothing else:
 *  - only for an id with a `completed` erasure in the log, and only once the
 *    auth API confirms there is no such user;
 *  - only paths inside that id's own folder, `<user id>/`, the first segment
 *    every upload path has and the storage policies require. The id must be a
 *    whole uuid, so an empty or short prefix can never be used.
 *
 * Free of Deno globals so vitest can run it.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { listStoredFiles } from './storage-files.ts';

/**
 * Every bucket with user folders. account-files.test.ts fails when a migration
 * adds one that is not here. The last two were used by older versions of the
 * upload code and may exist in production; one that does not is empty.
 */
export const ACCOUNT_BUCKETS = [
  'avatars',
  'listing-photos',
  'brokerage-logos',
  'gdpr-exports',
  'listings',
  'listing-images',
] as const;

/**
 * A sign-in token outlives the account by up to an hour and storage would still
 * take an upload from it, so an account is looked at again until this long
 * after its erasure before it is marked done.
 */
export const SETTLE_MS = 2 * 60 * 60 * 1000;
/** Erased accounts looked at in one run. */
export const MAX_ACCOUNTS_PER_RUN = 500;
const REMOVE_BATCH = 100;
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ErasedAccount {
  logId: string;
  userId: string;
  erasedAt: string;
}

export interface AccountFileStore {
  /** Completed erasures whose files are not recorded as removed. */
  listErasedAccounts(): Promise<ErasedAccount[]>;
  /** Whether auth still has this user. Throws when it cannot tell. */
  userExists(userId: string): Promise<boolean>;
  /** Every path under `folder` in the bucket. */
  listFiles(bucket: string, folder: string): Promise<string[]>;
  removeFiles(bucket: string, paths: string[]): Promise<void>;
  markFilesRemoved(logId: string): Promise<void>;
}

export interface FileRemovalReport {
  /** Files storage no longer has. */
  filesRemoved: number;
  /** Accounts some of whose files may remain; retried on the next run. */
  accountsLeft: number;
  errors: string[];
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One bucket's files of one account. Refuses any id that is not a whole uuid. */
async function ownFiles(store: Pick<AccountFileStore, 'listFiles'>, bucket: string, userId: string): Promise<string[]> {
  if (!USER_ID.test(userId)) throw new Error('not a user id, so no folder was read');
  const paths = await store.listFiles(bucket, userId);
  const stray = paths.find((path) => !path.startsWith(`${userId}/`) || path.split('/').includes('..'));
  if (stray !== undefined) throw new Error(`storage listed a file outside the account's own folder in ${bucket}`);
  return paths;
}

/** How many files one account has, over every bucket. */
export async function countAccountFiles(store: Pick<AccountFileStore, 'listFiles'>, userId: string): Promise<number> {
  let count = 0;
  for (const bucket of ACCOUNT_BUCKETS) count += (await ownFiles(store, bucket, userId)).length;
  return count;
}

/**
 * Removes the files of every erased account that may still have some. Never
 * throws: the accounts are already gone, and one that fails is tried again.
 */
export async function removeErasedAccountFiles(store: AccountFileStore, now: Date): Promise<FileRemovalReport> {
  const report: FileRemovalReport = { filesRemoved: 0, accountsLeft: 0, errors: [] };
  let accounts: ErasedAccount[];
  try {
    accounts = await store.listErasedAccounts();
  } catch (error) {
    report.errors.push(`reading erased accounts: ${errorText(error)}`);
    return report;
  }

  for (const account of accounts) {
    try {
      if (await store.userExists(account.userId)) {
        throw new Error('the log says erased but the account exists; its files were kept');
      }
      const failed: string[] = [];
      for (const bucket of ACCOUNT_BUCKETS) {
        try {
          const paths = await ownFiles(store, bucket, account.userId);
          if (paths.length === 0) continue;
          let failure: unknown = null;
          for (let i = 0; i < paths.length && !failure; i += REMOVE_BATCH) {
            await store.removeFiles(bucket, paths.slice(i, i + REMOVE_BATCH)).catch((error: unknown) => (failure = error));
          }
          // Storage answers a refused or partial removal with success, so ask it.
          const left = (await ownFiles(store, bucket, account.userId)).length;
          report.filesRemoved += Math.max(0, paths.length - left);
          if (failure) throw failure;
          if (left > 0) throw new Error(`${left} files still in ${bucket}`);
        } catch (error) {
          failed.push(errorText(error));
        }
      }
      if (failed.length > 0) throw new Error(failed.join('; '));
      if (now.getTime() - Date.parse(account.erasedAt) >= SETTLE_MS) await store.markFilesRemoved(account.logId);
    } catch (error) {
      report.accountsLeft++;
      report.errors.push(`files of erased account ${account.userId}: ${errorText(error)}`);
    }
  }
  return report;
}

/** The marker column arrives by migration 20261223000732, which production may not have yet. */
const isMissingColumn = (error: { code?: string }) => error.code === '42703' || error.code === 'PGRST204';

/** The store over a service-role client. */
export function supabaseAccountFileStore(db: SupabaseClient): AccountFileStore {
  const completed = () =>
    db
      .from('account_deletion_log')
      .select('id, user_id, deleted_at')
      .eq('status', 'completed')
      .order('deleted_at', { ascending: false })
      .limit(MAX_ACCOUNTS_PER_RUN);
  return {
    async listErasedAccounts() {
      let { data, error } = await completed().is('files_removed_at', null);
      // Without the marker the most recent erasures are looked at every run.
      if (error && isMissingColumn(error)) ({ data, error } = await completed());
      if (error) throw new Error(`account_deletion_log: ${error.message}`);
      return ((data ?? []) as { id: string; user_id: string; deleted_at: string }[]).map((row) => ({
        logId: row.id,
        userId: row.user_id,
        erasedAt: row.deleted_at,
      }));
    },
    async userExists(userId) {
      const { data, error } = await db.auth.admin.getUserById(userId);
      if (!error) return !!data.user;
      // Not any 404: a gateway that has lost its route answers one for everybody.
      if (/user not found/i.test(error.message)) return false;
      throw new Error(`checking the account is gone: ${error.message}`);
    },
    async listFiles(bucket, folder) {
      try {
        return (await listStoredFiles(db, bucket, folder)).map((file) => file.path);
      } catch (error) {
        if (/bucket not found/i.test(errorText(error))) return [];
        throw error;
      }
    },
    async removeFiles(bucket, paths) {
      const { error } = await db.storage.from(bucket).remove(paths);
      if (error) throw new Error(`removing files from ${bucket}: ${error.message}`);
    },
    async markFilesRemoved(logId) {
      const { error } = await db
        .from('account_deletion_log')
        .update({ files_removed_at: new Date().toISOString() })
        .eq('id', logId);
      if (error && !isMissingColumn(error)) throw new Error(`recording that the files are gone: ${error.message}`);
    },
  };
}
