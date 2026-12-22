/**
 * Whether this device has anything to say about held open house sign-ins
 * (US-719), readable without opening IndexedDB or loading the code that sends
 * them. The dashboard asks on every page; the answer is nearly always no.
 *
 * `waiting` and `lost` are counts and nothing else: no visitor's details are
 * ever put here.
 */
const KEY = 'open-house-held-sign-ins';

export interface HeldSignInsFlag {
  waiting: number;
  /** Could not be delivered; their details have been removed from the device. */
  lost: number;
}

const NONE: HeldSignInsFlag = { waiting: 0, lost: 0 };
const count = (v: unknown): number => (typeof v === 'number' && v > 0 ? Math.floor(v) : 0);

export function readHeldSignInsFlag(): HeldSignInsFlag {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<HeldSignInsFlag> | null;
    return raw ? { waiting: count(raw.waiting), lost: count(raw.lost) } : NONE;
  } catch {
    return NONE;
  }
}

export function writeHeldSignInsFlag(flag: HeldSignInsFlag): void {
  try {
    if (flag.waiting || flag.lost) localStorage.setItem(KEY, JSON.stringify(flag));
    else localStorage.removeItem(KEY);
  } catch {
    // Storage is off: the kiosk page itself still shows and sends them.
  }
}
