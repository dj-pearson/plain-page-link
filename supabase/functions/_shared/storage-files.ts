/**
 * Listing what is stored in a bucket, folder by folder. Storage lists one
 * folder at a time and a page at a time; this reads all of it or throws.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';

export interface StoredFile {
  path: string;
  bytes: number;
  /** The later of created_at and updated_at, or null when storage gave neither. */
  changedAt: string | null;
}

const LIST_PAGE = 1000;

/** Every file under `root` ('' is the whole bucket), however deep. Throws if any folder cannot be read. */
export async function listStoredFiles(db: SupabaseClient, bucket: string, root: string): Promise<StoredFile[]> {
  /** One folder's entries. Files have an id; folders do not. */
  async function entries(folder: string) {
    const all = [];
    for (let offset = 0; ; ) {
      const { data, error } = await db.storage.from(bucket).list(folder, {
        limit: LIST_PAGE,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      });
      if (error) throw new Error(`listing ${bucket}/${folder}: ${error.message}`);
      if (!data || data.length === 0) return all;
      all.push(...data);
      offset += data.length;
    }
  }

  const files: StoredFile[] = [];
  const folders = [root];
  while (folders.length > 0) {
    const folder = folders.pop()!;
    for (const entry of await entries(folder)) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (!entry.id) {
        folders.push(path);
        continue;
      }
      const times = [entry.created_at, entry.updated_at].filter((t) => t && !Number.isNaN(Date.parse(t)));
      files.push({
        path,
        bytes: Number(entry.metadata?.size) || 0,
        changedAt: times.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null,
      });
    }
  }
  return files;
}
