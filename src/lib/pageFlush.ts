/**
 * Store a page-builder page from a tab that may be about to disappear (US-682).
 *
 * supabase-js cannot do this: it waits on the auth lock before it sends, and a
 * closing tab does not get that far. This sends one request at once, with the
 * session the app already holds and `keepalive`, which lets the browser finish
 * it after the tab has gone.
 *
 * Nobody is there to answer a question, so it never overwrites a newer save.
 * An update only matches while the row still carries the `updated_at` this tab
 * last read or wrote; another tab's save has moved it on, and then no row
 * matches. RLS applies as for any other write by this agent.
 */
import { supabaseConfig } from '@/integrations/supabase/client';

/** Browsers refuse a keepalive body over 64 KB; leave room for the headers. */
const KEEPALIVE_MAX_BYTES = 60_000;

export interface PageFlush {
  pageId: string;
  userId: string;
  accessToken: string;
  /** The custom_pages columns to write. */
  row: Record<string, unknown>;
  /** The stored `updated_at` this tab last saw; null for a page never stored. */
  storedVersion: string | null;
}

/** The new `updated_at`, or null when another tab or device saved since. */
export async function sendPageFlush(
  { pageId, userId, accessToken, row, storedVersion }: PageFlush,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  const isNew = storedVersion === null;
  const query = new URLSearchParams({ select: 'updated_at' });
  if (isNew) {
    query.set('on_conflict', 'id');
  } else {
    query.set('id', `eq.${pageId}`);
    query.set('user_id', `eq.${userId}`);
    query.set('updated_at', `eq.${storedVersion}`);
  }
  const body = JSON.stringify(isNew ? { ...row, id: pageId } : row);

  const response = await fetchImpl(`${supabaseConfig.url}/rest/v1/custom_pages?${query}`, {
    method: isNew ? 'POST' : 'PATCH',
    headers: {
      apikey: supabaseConfig.anonKey,
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Prefer: isNew ? 'resolution=merge-duplicates,return=representation' : 'return=representation',
    },
    body,
    // A longer page still goes out when the tab is only hidden, which is what
    // switching apps on a phone does first.
    keepalive: new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BYTES,
  });
  if (!response.ok) throw new Error(`Saving the page answered ${response.status}`);
  const rows = (await response.json()) as Array<{ updated_at: string }>;
  return rows[0]?.updated_at ?? null;
}
