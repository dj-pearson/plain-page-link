/**
 * The open house sign-ins waiting on this device (US-719): how many there are,
 * and sending them while a page that uses this is open. Used by the kiosk and
 * by the dashboard, so a tablet that went home still delivers them.
 */
import { useCallback, useEffect, useState } from 'react';
import { submitOpenHouseSignIn } from '@/lib/openHouseSignIn';
import {
  createSignInQueue,
  deviceStore,
  flushExclusively,
  type HeldSignIn,
} from '@/lib/openHouseSignInQueue';
import { readHeldSignInsFlag, writeHeldSignInsFlag } from '@/lib/heldSignInsFlag';

/** Between tries while something is waiting; the `online` event is not reliable. */
const RETRY_MS = 30_000;

const queue = createSignInQueue(deviceStore, submitOpenHouseSignIn);

export function useHeldSignIns() {
  const [flag, setFlag] = useState(readHeldSignInsFlag);
  const refresh = useCallback(() => setFlag(readHeldSignInsFlag()), []);

  const hold = useCallback(
    async (entry: HeldSignIn) => {
      await queue.hold(entry);
      refresh();
    },
    [refresh]
  );

  const clearLost = useCallback(() => {
    writeHeldSignInsFlag({ ...readHeldSignInsFlag(), lost: 0 });
    refresh();
  }, [refresh]);

  // Once on opening the page, whatever the flag says, and on every sign that
  // the connection may be back.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const run = async () => {
      clearTimeout(timer);
      const result = await flushExclusively(queue.flush);
      if (stopped) return;
      refresh();
      if (result?.waiting || readHeldSignInsFlag().waiting) {
        timer = setTimeout(() => void run(), Math.max(RETRY_MS, result?.retryAfterMs ?? 0));
      }
    };
    const onVisible = () => document.visibilityState === 'visible' && void run();
    const onOnline = () => void run();
    void run();
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // A new hold restarts the clock from the count it changed.
  }, [refresh, flag.waiting]);

  return { waiting: flag.waiting, lost: flag.lost, hold, clearLost };
}
