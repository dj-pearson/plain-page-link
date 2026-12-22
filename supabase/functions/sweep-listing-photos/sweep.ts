/**
 * Finding, and when told to, removing listing photos nothing uses (US-462).
 *
 * Since US-451 a photo is removed when its listing, or its place in one, goes.
 * Everything orphaned before that is still public in the listing-photos bucket,
 * and so are the photos of accounts that have been erased: the erasure is a
 * database function and does not touch storage.
 *
 * The rules, all of them on the side of keeping a file:
 *
 *  - A photo and the smaller copies optimize-image writes beside it are one
 *    group. A group is kept if anything refers to any file in it, or if any
 *    file in it is newer than the grace period, so an upload whose listing has
 *    not been saved yet is safe.
 *  - "Refers to" is wider than the listing. Every row of {@link REFERENCE_TABLES}
 *    is read, for every agent, and any text in it that contains the file's
 *    path counts: a page-builder block, a post or a workflow email may show a
 *    listing's photo by its address. sweep.test.ts fails when a table that
 *    could hold one is added and not listed.
 *  - A file whose name or place the upload code would not have produced is kept
 *    and counted, never removed.
 *  - The files are listed first and the references read after, so a photo that
 *    came into use in between is seen.
 *  - Any read that fails stops the sweep before anything is removed. Tables are
 *    read by id until a page comes back empty, so a server row limit cannot cut
 *    one short, and the rows read are checked against the table's own count.
 *    No listings at all beside stored photos reads as a fault, not as a bucket
 *    full of orphans.
 *
 * No Deno globals here, so it runs under vitest.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';

export const PHOTO_BUCKET = 'listing-photos';
export const GRACE_MS = 7 * 24 * 60 * 60 * 1000;
export const REMOVE_BATCH = 100;

/** Every table whose rows may show a listing photo by its address. */
export const REFERENCE_TABLES = [
  'listings',
  'profiles',
  'custom_pages',
  'links',
  'testimonials',
  'articles',
  'workflows',
  'workflow_versions',
  'workflow_templates',
  'workflow_node_templates',
  'social_media_posts',
  'pseo_pages',
  'seo_settings',
  'article_comments',
  'lead_activities',
] as const;
export type ReferenceTable = (typeof REFERENCE_TABLES)[number];

export interface StoredFile {
  path: string;
  bytes: number;
  /** The later of created_at and updated_at, or null when storage gave neither. */
  changedAt: string | null;
}

export interface SweepStore {
  /** Every file in the bucket. Throws if any folder cannot be read. */
  listFiles(): Promise<StoredFile[]>;
  countRows(table: ReferenceTable): Promise<number>;
  /** Up to a page of whole rows with id greater than `afterId`, by id. */
  readRows(table: ReferenceTable, afterId: string | null): Promise<Record<string, unknown>[]>;
  /** Removes files; returns how many storage says it removed. */
  removeFiles(paths: string[]): Promise<number>;
}

interface Tally {
  files: number;
  bytes: number;
}

export interface SweepReport {
  dry_run: boolean;
  grace_days: number;
  stored: Tally;
  /** Kept because something refers to them. */
  in_use: Tally;
  /** Not in use, but too new to judge. */
  too_new: Tally;
  /** Not where the app puts photos; never touched. */
  not_ours: Tally;
  /** What a real run would remove (or was about to). */
  removable: Tally;
  removed: number;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/**
 * The two shapes the app has uploaded: `<user>/<listing or time>/<file>` and
 * onboarding's `<user>/<file>`. Plain characters only, so a path found in a row
 * is always the whole path.
 */
const UPLOADED = new RegExp(`^${UUID}(/[a-z0-9][a-z0-9_-]*)?/[a-z0-9][a-z0-9_.-]*$`, 'i');
const REFERENCE = new RegExp(`${UUID}(?:/[a-z0-9_.-]+)+`, 'gi');
const INNER_ID = new RegExp(`(?<=/)${UUID}/`, 'gi');

/** Adds every storage-path-shaped piece of `text` to `into`. */
export function collectPaths(text: string, into: Set<string>): void {
  // Addresses inside addresses are encoded, and JSON inside JSON may escape
  // its slashes.
  const plain = text.replace(/%2f|\\+\//gi, '/');
  for (const [match] of plain.matchAll(REFERENCE)) {
    const path = match.toLowerCase().replace(/\.+$/, '');
    into.add(path);
    // An id earlier in the address (a proxy's, say) must not hide the path.
    for (const inner of path.matchAll(INNER_ID)) into.add(path.slice(inner.index));
  }
}

/** The name a photo and its smaller copies share. */
export function photoGroup(path: string): string {
  return path
    .toLowerCase()
    .replace(/\.[^./]*$/, '')
    .replace(/-(200|400|800)$/, '');
}

export interface SweepPlan extends Pick<SweepReport, 'stored' | 'in_use' | 'too_new' | 'not_ours' | 'removable'> {
  paths: string[];
}

export function planSweep(files: StoredFile[], references: ReadonlySet<string>, now: Date, graceMs = GRACE_MS): SweepPlan {
  const tally = (): Tally => ({ files: 0, bytes: 0 });
  const plan: SweepPlan = {
    stored: tally(), in_use: tally(), too_new: tally(), not_ours: tally(), removable: tally(), paths: [],
  };
  const add = (to: Tally, file: StoredFile) => {
    to.files += 1;
    to.bytes += file.bytes;
  };

  const usedGroups = new Set([...references].map(photoGroup));
  const groups = new Map<string, StoredFile[]>();
  for (const file of files) {
    add(plan.stored, file);
    if (!UPLOADED.test(file.path)) {
      add(plan.not_ours, file);
      continue;
    }
    const key = photoGroup(file.path);
    groups.set(key, [...(groups.get(key) ?? []), file]);
  }

  const oldEnough = (file: StoredFile) => {
    const changed = file.changedAt ? new Date(file.changedAt).getTime() : NaN;
    return now.getTime() - changed >= graceMs;
  };
  for (const [key, group] of groups) {
    const to = usedGroups.has(key) ? plan.in_use : group.every(oldEnough) ? plan.removable : plan.too_new;
    for (const file of group) {
      add(to, file);
      if (to === plan.removable) plan.paths.push(file.path);
    }
  }
  return plan;
}

/** Every path any row of any reference table mentions. Throws unless all of them were read. */
export async function readReferences(store: SweepStore): Promise<{ paths: Set<string>; listings: number }> {
  const paths = new Set<string>();
  let listings = 0;
  for (const table of REFERENCE_TABLES) {
    const expected = await store.countRows(table);
    let read = 0;
    let after: string | null = null;
    for (;;) {
      const rows = await store.readRows(table, after);
      if (rows.length === 0) break;
      for (const row of rows) collectPaths(JSON.stringify(row), paths);
      read += rows.length;
      const last = rows[rows.length - 1].id;
      if (typeof last !== 'string' || last === after) throw new Error(`reading ${table}: rows came back without a usable id`);
      after = last;
    }
    if (read < expected) throw new Error(`reading ${table}: read ${read} of ${expected} rows`);
    if (table === 'listings') listings = read;
  }
  return { paths, listings };
}

export async function sweepListingPhotos(
  store: SweepStore,
  opts: { now: Date; remove: boolean; graceMs?: number }
): Promise<SweepReport> {
  const graceMs = opts.graceMs ?? GRACE_MS;
  const files = await store.listFiles();
  const { paths: references, listings } = await readReferences(store);
  if (files.length > 0 && listings === 0) {
    throw new Error('there are stored photos but no listings at all, which looks like a failed read');
  }
  const { paths, ...counts } = planSweep(files, references, opts.now, graceMs);

  let removed = 0;
  if (opts.remove) {
    for (let i = 0; i < paths.length; i += REMOVE_BATCH) {
      removed += await store.removeFiles(paths.slice(i, i + REMOVE_BATCH));
    }
  }
  return { dry_run: !opts.remove, grace_days: graceMs / 86_400_000, ...counts, removed };
}

export type SweepRequest = { remove: boolean } | { error: string; status: number };

/**
 * What was asked for. Removal needs both the body `{"delete": true}`, spelled
 * exactly, and LISTING_PHOTO_SWEEP_LIVE set to `true` on the functions app;
 * anything else is a dry run or a refusal, never a removal.
 */
export function parseSweepRequest(method: string, bodyText: string, liveSwitch: string | undefined): SweepRequest {
  if (method === 'GET') return { remove: false };
  if (method !== 'POST') return { error: 'Method not allowed', status: 405 };
  let body: unknown = {};
  if (bodyText.trim()) {
    try {
      body = JSON.parse(bodyText);
    } catch {
      return { error: 'The body is not valid JSON', status: 400 };
    }
  }
  const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : null;
  if (!keys || keys.some((k) => k !== 'delete')) return { error: 'Send {} or {"delete": true}', status: 400 };
  const asked = (body as { delete?: unknown }).delete;
  if (asked === undefined || asked === false) return { remove: false };
  if (asked !== true) return { error: '"delete" must be true or false', status: 400 };
  if (liveSwitch !== 'true') {
    return { error: 'Removing photos is switched off. Set LISTING_PHOTO_SWEEP_LIVE to true first.', status: 409 };
  }
  return { remove: true };
}

const LIST_PAGE = 1000;
/** Whole rows, so a page of articles stays a sensible size. */
const ROW_PAGE = 200;

/** The store over a service-role client. */
export function supabaseSweepStore(db: SupabaseClient): SweepStore {
  const bucket = () => db.storage.from('listing-photos');

  /** One folder's entries. Files have an id; folders do not. */
  async function entries(folder: string) {
    const all = [];
    for (let offset = 0; ; ) {
      const { data, error } = await bucket().list(folder, {
        limit: LIST_PAGE,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      });
      if (error) throw new Error(`listing ${PHOTO_BUCKET}/${folder}: ${error.message}`);
      if (!data || data.length === 0) return all;
      all.push(...data);
      offset += data.length;
    }
  }

  return {
    async listFiles() {
      const files: StoredFile[] = [];
      const folders = [''];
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
    },
    async countRows(table) {
      const { count, error } = await db.from(table).select('id', { count: 'exact', head: true });
      if (error || count === null) throw new Error(`counting ${table}: ${error?.message || 'no count came back'}`);
      return count;
    },
    async readRows(table, afterId) {
      let query = db.from(table).select('*').order('id', { ascending: true }).limit(ROW_PAGE);
      if (afterId) query = query.gt('id', afterId);
      const { data, error } = await query;
      if (error || !data) throw new Error(`reading ${table}: ${error?.message || 'nothing came back'}`);
      return data as Record<string, unknown>[];
    },
    async removeFiles(paths) {
      const { data, error } = await bucket().remove(paths);
      if (error) throw new Error(`removing photos: ${error.message}`);
      return data?.length ?? 0;
    },
  };
}
