/** US-719: a sign-in taken without a signal is sent once, then forgotten. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {},
  supabaseConfig: { url: '', functionsUrl: '', anonKey: '' },
}));

import { EdgeFunctionError } from '@/lib/edgeFunctions';
import { readHeldSignInsFlag } from '@/lib/heldSignInsFlag';
import {
  createSignInQueue,
  isNetworkFailure,
  type HeldSignIn,
  type SendSignIn,
} from './openHouseSignInQueue';

const HOUR = 60 * 60 * 1000;
const TAKEN = new Date('2026-10-03T19:00:00Z').getTime();

const entry = (id: string, takenAt = TAKEN): HeldSignIn => ({
  id,
  takenAt,
  signIn: { agentId: 'agent-1', openHouseId: 'oh-1', name: 'Dana', email: `${id}@example.com` },
});
const refused = () =>
  new EdgeFunctionError('Validation failed', {
    functionName: 'submit-lead',
    status: 400,
    code: 'REQUEST_VALIDATION_FAILED',
  });

describe('the open house sign-in queue (US-719)', () => {
  const rows = new Map<string, HeldSignIn>();
  const send = vi.fn<SendSignIn>();
  let now = TAKEN;
  const queue = createSignInQueue(
    {
      all: async () => [...rows.values()],
      put: async (e) => void rows.set(e.id, e),
      remove: async (id) => void rows.delete(id),
    },
    send,
    () => now
  );

  beforeEach(() => {
    rows.clear();
    localStorage.clear();
    now = TAKEN;
    send.mockReset().mockResolvedValue(undefined);
  });

  it('sends each one once, oldest first, saying how long it waited, and deletes it', async () => {
    await queue.hold(entry('b', TAKEN + 1000));
    await queue.hold(entry('a'));
    expect(readHeldSignInsFlag()).toEqual({ waiting: 2, lost: 0 });
    now = TAKEN + HOUR;

    expect((await queue.flush()).waiting).toBe(0);
    expect(send.mock.calls.map(([, attempt]) => attempt)).toEqual([
      { submissionId: 'a', heldMs: HOUR },
      { submissionId: 'b', heldMs: HOUR - 1000 },
    ]);
    expect(rows.size).toBe(0);
    await queue.flush();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('puts only counts where the rest of the app can see them', async () => {
    await queue.hold(entry('a'));
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/Dana|example\.com/);
  });

  it('keeps everything while there is still no connection, trying only one', async () => {
    await queue.hold(entry('a'));
    await queue.hold(entry('b'));
    send.mockRejectedValue(new TypeError('Failed to fetch'));
    expect((await queue.flush()).waiting).toBe(2);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps them through a server error, and waits as long as it is asked to', async () => {
    await queue.hold(entry('a'));
    send.mockRejectedValueOnce(
      new EdgeFunctionError('down', { functionName: 'submit-lead', status: 502 })
    );
    expect(await queue.flush()).toEqual({ waiting: 1, retryAfterMs: undefined });
    send.mockRejectedValueOnce(
      new EdgeFunctionError('slow down', {
        functionName: 'submit-lead',
        status: 429,
        retryAfterSeconds: 60,
      })
    );
    expect(await queue.flush()).toEqual({ waiting: 1, retryAfterMs: 60_000 });
  });

  it('drops one that is refused, counts it, and goes on to the next', async () => {
    await queue.hold(entry('a'));
    await queue.hold(entry('b', TAKEN + 1));
    send.mockRejectedValueOnce(refused());
    expect((await queue.flush()).waiting).toBe(0);
    expect(send).toHaveBeenCalledTimes(2);
    expect(readHeldSignInsFlag()).toEqual({ waiting: 0, lost: 1 });
  });

  it('removes details after three days without sending them, even with no signal', async () => {
    await queue.hold(entry('new', TAKEN + 71 * HOUR));
    await queue.hold(entry('old'));
    now = TAKEN + 72 * HOUR + 1;
    send.mockRejectedValue(new TypeError('Failed to fetch'));
    expect((await queue.flush()).waiting).toBe(1);
    expect([...rows.keys()]).toEqual(['new']);
    expect(send.mock.calls.every(([, attempt]) => attempt.submissionId === 'new')).toBe(true);
    expect(readHeldSignInsFlag().lost).toBe(1);
  });

  it('tells the visitor when the device cannot keep it', async () => {
    const broken = createSignInQueue(
      {
        all: async () => [],
        put: () => Promise.reject(new Error('full')),
        remove: async () => undefined,
      },
      send
    );
    await expect(broken.hold(entry('a'))).rejects.toThrow('full');
  });

  it('counts only a missing answer as a network failure', () => {
    expect(isNetworkFailure(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkFailure(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(isNetworkFailure(refused())).toBe(false);
    expect(isNetworkFailure(new EdgeFunctionError('x', { functionName: 'f', status: 503 }))).toBe(
      false
    );
    expect(isNetworkFailure(new SyntaxError('bad json'))).toBe(false);
  });
});
