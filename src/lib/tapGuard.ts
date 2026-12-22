/**
 * Tapping Call twice is one call. A tel:, sms: or mailto: link can be tapped
 * again while the phone is opening, or after a wrong tap, and each one would be
 * logged (US-716).
 */
const REPEAT_MS = 60_000;

export interface TapGuard {
  /** False when this was already claimed less than a minute ago. */
  claim(key: string): boolean;
  /** It was not logged after all, or was undone: the next tap counts. */
  release(key: string): void;
}

export function createTapGuard(): TapGuard {
  const claimed = new Map<string, number>();
  return {
    claim(key) {
      const last = claimed.get(key);
      if (last !== undefined && Date.now() - last < REPEAT_MS) return false;
      claimed.set(key, Date.now());
      return true;
    },
    release: (key) => void claimed.delete(key),
  };
}
