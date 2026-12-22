/**
 * What lets the open house kiosk open again with no signal (US-719).
 *
 * Two things are kept: the open house as visitors see it (public columns only,
 * the row get_public_open_house returned), and the page's own code.
 */
import type { Database } from '@/integrations/supabase/types';
import { PLACEHOLDER_PROPERTY_IMAGE } from '@/lib/images';
import { openHouseSignInClosesAt } from '../../supabase/functions/_shared/open-house-sign-in';

type KioskRow = Database['public']['Functions']['get_public_open_house']['Returns'][number];

const KEY = 'open-house-kiosk';

function readAll(): Record<string, KioskRow> {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as Record<string, KioskRow>;
  } catch {
    return {};
  }
}

export function readKioskCopy(openHouseId: string): KioskRow | null {
  return readAll()[openHouseId] ?? null;
}

/** Keep the latest answer. `null` (not taking sign-ins) forgets the copy. */
export function keepKioskCopy(openHouseId: string, row: KioskRow | null): void {
  const kept = Object.entries(readAll()).filter(
    ([id, r]) => id !== openHouseId && openHouseSignInClosesAt(String(r?.ends_at)) > Date.now()
  );
  if (row) kept.push([openHouseId, row]);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage is full or off: the kiosk works, but not opened afresh offline.
  }
}

/**
 * Have the service worker keep the files this page loaded.
 *
 * On a first visit the page downloads its code before the worker exists, so
 * the worker never saw it and a reload without a signal found a shell with no
 * kiosk to put in it. Asking for the same files again once the worker is in
 * charge stores them, from the browser's own cache rather than the network.
 * The worker decides what is kept, under its own rules.
 */
export async function keepKioskFiles(): Promise<void> {
  // In development nothing registers a worker, and `ready` would never settle.
  if (!('serviceWorker' in navigator)) return;
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    await new Promise<void>((resolve) =>
      navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true })
    );
  }
  const files = performance
    .getEntriesByType('resource')
    .map((entry) => entry.name)
    .filter((name) => name.startsWith(`${window.location.origin}/assets/`));
  await Promise.all([...new Set<string>(files)].map((url) => fetch(url).catch(() => undefined)));
  // Stands in for a listing photo that was not kept.
  new Image().src = PLACEHOLDER_PROPERTY_IMAGE;
}
