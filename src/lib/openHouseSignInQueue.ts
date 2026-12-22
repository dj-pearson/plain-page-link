/**
 * Open house sign-ins kept on the device until there is a connection (US-719).
 *
 * The kiosk posted straight to submit-lead, so a visitor who signed in where
 * the signal is poor was lost. A sign-in is held here only when the network
 * failed; one that submit-lead refused is never kept.
 *
 * These are strangers' contact details on a tablet other people pick up, so:
 *  - only the sign-in itself is stored, in IndexedDB, and nothing in the app
 *    reads it back except to send it. Screens get a count;
 *  - it is deleted as soon as submit-lead has it, or has refused it;
 *  - it is deleted HELD_SIGN_IN_MAX_HOURS after it was taken in any case, the
 *    next time a kiosk or dashboard page is opened.
 *
 * Sending is at-least-once from here and once at the other end: every attempt
 * carries the same id, which submit-lead turns into the lead's own id.
 */
import { EdgeFunctionError } from '@/lib/edgeFunctions';
import { errorHandler } from '@/lib/errorHandler';
import { readHeldSignInsFlag, writeHeldSignInsFlag } from '@/lib/heldSignInsFlag';
import type { OpenHouseSignIn } from '@/lib/openHouseSignIn';
import { HELD_SIGN_IN_MAX_MS } from '../../supabase/functions/_shared/open-house-sign-in';

export interface HeldSignIn {
  /** Sent with every attempt, the first included. */
  id: string;
  /** Epoch milliseconds on this device's clock. */
  takenAt: number;
  signIn: OpenHouseSignIn;
}

export interface SignInStore {
  all(): Promise<HeldSignIn[]>;
  put(entry: HeldSignIn): Promise<void>;
  remove(id: string): Promise<void>;
}

/** Sends one sign-in; throws as submitOpenHouseSignIn does. */
export type SendSignIn = (
  signIn: OpenHouseSignIn,
  attempt: { submissionId: string; heldMs: number }
) => Promise<void>;

export interface FlushResult {
  waiting: number;
  /** Set when submit-lead asked for a pause. */
  retryAfterMs?: number;
}

/**
 * True when no answer came back at all: offline, a dropped connection, or our
 * own timeout. An answer of any kind, a refusal or a server error, is not.
 */
export function isNetworkFailure(error: unknown): boolean {
  if (error instanceof EdgeFunctionError) return false;
  // fetch rejects with a TypeError when the request could not be completed.
  if (error instanceof TypeError) return true;
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'AbortError' || name === 'TimeoutError';
}

/** submit-lead read this sign-in and will never take it. */
function isRefusal(error: unknown): boolean {
  return error instanceof EdgeFunctionError && error.code === 'REQUEST_VALIDATION_FAILED';
}

export function createSignInQueue(store: SignInStore, send: SendSignIn, now = Date.now) {
  const recordLost = (n: number) => {
    const flag = readHeldSignInsFlag();
    writeHeldSignInsFlag({ ...flag, lost: flag.lost + n });
  };

  const countWaiting = async (): Promise<number> => {
    const waiting = (await store.all()).length;
    writeHeldSignInsFlag({ ...readHeldSignInsFlag(), waiting });
    return waiting;
  };

  return {
    countWaiting,

    /** Rejects when the device cannot keep it: the visitor must be told. */
    async hold(entry: HeldSignIn): Promise<number> {
      await store.put(entry);
      return countWaiting();
    },

    /**
     * Send what is waiting, oldest first, stopping at the first sign that the
     * connection or the server is not ready for more.
     */
    async flush(): Promise<FlushResult> {
      const entries = (await store.all()).sort((a, b) => a.takenAt - b.takenAt);
      let retryAfterMs: number | undefined;
      let stopped = false;
      for (const entry of entries) {
        const heldMs = Math.max(0, now() - entry.takenAt);
        if (heldMs > HELD_SIGN_IN_MAX_MS) {
          await store.remove(entry.id);
          recordLost(1);
          continue;
        }
        // Keep looking for expired ones even when nothing can be sent.
        if (stopped) continue;
        try {
          await send(entry.signIn, { submissionId: entry.id, heldMs });
          await store.remove(entry.id);
        } catch (error) {
          if (isRefusal(error)) {
            await store.remove(entry.id);
            recordLost(1);
            continue;
          }
          stopped = true;
          if (error instanceof EdgeFunctionError && error.retryAfterSeconds) {
            retryAfterMs = error.retryAfterSeconds * 1000;
          }
        }
      }
      return { waiting: await countWaiting(), retryAfterMs };
    },
  };
}

const DB_NAME = 'agentbio-open-house';
const STORE_NAME = 'held-sign-ins';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('IndexedDB is blocked'));
  });
}

async function inStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const request = run(tx.objectStore(STORE_NAME));
      // Resolved on the transaction, not the request: only then is it on disk.
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const deviceStore: SignInStore = {
  all: () => inStore<HeldSignIn[]>('readonly', (s) => s.getAll()),
  put: async (entry) => {
    await inStore('readwrite', (s) => s.put(entry));
  },
  remove: async (id) => {
    await inStore('readwrite', (s) => s.delete(id));
  },
};

/**
 * One flush at a time across the tabs of this device: a kiosk and a dashboard
 * can both be open. Without the Locks API two tabs may both send, which
 * submit-lead still stores once.
 */
export async function flushExclusively(
  flush: () => Promise<FlushResult>
): Promise<FlushResult | null> {
  try {
    if (!navigator.locks) return await flush();
    return await navigator.locks.request('open-house-sign-ins', { ifAvailable: true }, (lock) =>
      lock ? flush() : null
    );
  } catch (error) {
    errorHandler.captureException(error as Error, {
      action: 'send_held_sign_ins',
      component: 'openHouseSignInQueue',
    });
    return null;
  }
}
