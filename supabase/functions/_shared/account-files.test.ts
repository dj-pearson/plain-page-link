/**
 * US-732: an erased account's files go with it. Removal cannot be undone, so
 * most of these are about what is NOT removed.
 */
import { describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import {
  ACCOUNT_BUCKETS,
  removeErasedAccountFiles,
  supabaseAccountFileStore,
  type AccountFileStore,
} from './account-files.ts';
import { erasureNeedsRetry, processDueDeletions, summarizeErasureReport, type DeletionStore } from './account-deletion.ts';

const NOW = new Date('2026-12-22T12:00:00Z');
const LONG_AGO = '2026-12-01T00:00:00Z';
const ANN = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';

type Buckets = Record<string, string[]>;
const everyBucket = (user: string): Buckets =>
  Object.fromEntries(ACCOUNT_BUCKETS.map((bucket) => [bucket, [`${user}/a.jpg`, `${user}/folder/b.jpg`]]));
const merge = (a: Buckets, b: Buckets): Buckets =>
  Object.fromEntries(ACCOUNT_BUCKETS.map((k) => [k, [...(a[k] ?? []), ...(b[k] ?? [])]]));

function memoryStore(stored: Buckets, erased: [string, string][], over: Partial<AccountFileStore> = {}) {
  const marked: string[] = [];
  const store: AccountFileStore = {
    listErasedAccounts: async () =>
      erased.filter(([id]) => !marked.includes(`log-${id}`)).map(([userId, erasedAt]) => ({ logId: `log-${userId}`, userId, erasedAt })),
    userExists: async () => false,
    listFiles: async (bucket, folder) => (stored[bucket] ?? []).filter((p) => p.startsWith(`${folder}/`)),
    removeFiles: async (bucket, paths) => {
      stored[bucket] = stored[bucket].filter((p) => !paths.includes(p));
    },
    markFilesRemoved: async (id) => {
      marked.push(id);
    },
    ...over,
  };
  return { store, stored, marked };
}

describe('removing the files of an erased account', () => {
  it('empties its folder in every bucket and touches nobody else', async () => {
    const { store, stored, marked } = memoryStore(merge(everyBucket(ANN), everyBucket(BOB)), [[ANN, LONG_AGO]]);
    const report = await removeErasedAccountFiles(store, NOW);
    expect(report).toEqual({ filesRemoved: ACCOUNT_BUCKETS.length * 2, accountsLeft: 0, errors: [] });
    expect(stored).toEqual(everyBucket(BOB));
    expect(marked).toEqual([`log-${ANN}`]);
  });

  it('covers every bucket a migration creates', () => {
    const dir = join(process.cwd(), 'supabase/migrations');
    const declared = new Set<string>();
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql'))) {
      const sql = readFileSync(join(dir, file), 'utf8').replace(/--.*$/gm, '');
      for (const [statement] of sql.matchAll(/INSERT INTO storage\.buckets[\s\S]*?;/gi)) {
        for (const [, id] of statement.matchAll(/\(\s*'([a-z0-9-]+)'/g)) declared.add(id);
      }
    }
    expect(declared.size).toBeGreaterThanOrEqual(4);
    expect([...declared].filter((id) => !(ACCOUNT_BUCKETS as readonly string[]).includes(id))).toEqual([]);
  });

  it.each(['', '/', '..', ANN.slice(0, 8), `${ANN}/..`, `${ANN} `])('never asks storage about the id %j', async (id) => {
    const listFiles = vi.fn(async () => [`${BOB}/a.jpg`]);
    const removeFiles = vi.fn(async () => {});
    const { store, marked } = memoryStore({}, [[id, LONG_AGO]], { listFiles, removeFiles });
    const report = await removeErasedAccountFiles(store, NOW);
    expect(report.accountsLeft).toBe(1);
    expect(listFiles).not.toHaveBeenCalled();
    expect(removeFiles).not.toHaveBeenCalled();
    expect(marked).toEqual([]);
  });

  it('removes nothing if storage lists a file outside the folder', async () => {
    const removeFiles = vi.fn(async () => {});
    const { store } = memoryStore({}, [[ANN, LONG_AGO]], { listFiles: async () => [`${ANN}/a.jpg`, `${BOB}/a.jpg`], removeFiles });
    expect((await removeErasedAccountFiles(store, NOW)).accountsLeft).toBe(1);
    expect(removeFiles).not.toHaveBeenCalled();
  });

  it.each([
    ['still exists', async () => true],
    ['cannot be checked', async () => Promise.reject(new Error('auth is down'))],
  ])('keeps everything when the account %s', async (_name, userExists) => {
    const { store, stored, marked } = memoryStore(everyBucket(ANN), [[ANN, LONG_AGO]], { userExists });
    expect(await removeErasedAccountFiles(store, NOW)).toMatchObject({ filesRemoved: 0, accountsLeft: 1 });
    expect(stored).toEqual(everyBucket(ANN));
    expect(marked).toEqual([]);
  });

  it('carries on past a failing bucket and finishes on the next run', async () => {
    let down = true;
    const { store, stored, marked } = memoryStore(merge(everyBucket(ANN), everyBucket(BOB)), [[ANN, LONG_AGO], [BOB, LONG_AGO]]);
    const remove = store.removeFiles;
    store.removeFiles = async (bucket, paths) => {
      if (down && bucket === 'avatars' && paths[0].startsWith(ANN)) throw new Error('storage is down');
      await remove(bucket, paths);
    };
    const first = await removeErasedAccountFiles(store, NOW);
    expect(first).toMatchObject({ accountsLeft: 1, errors: [expect.stringContaining('storage is down')] });
    expect(stored.avatars).toEqual([`${ANN}/a.jpg`, `${ANN}/folder/b.jpg`]);
    expect(stored['listing-photos']).toEqual([]);
    expect(marked).toEqual([`log-${BOB}`]);

    down = false;
    expect(await removeErasedAccountFiles(store, NOW)).toMatchObject({ filesRemoved: 2, accountsLeft: 0 });
    expect(stored.avatars).toEqual([]);
    expect(marked).toEqual([`log-${BOB}`, `log-${ANN}`]);
  });

  it('is not fooled by a removal storage accepts and does not do', async () => {
    const { store, marked } = memoryStore({ avatars: [`${ANN}/a.jpg`] }, [[ANN, LONG_AGO]], { removeFiles: async () => {} });
    expect(await removeErasedAccountFiles(store, NOW)).toMatchObject({ filesRemoved: 0, accountsLeft: 1 });
    expect(marked).toEqual([]);
  });

  it('looks again later at an account erased moments ago, whose sign-in may still upload', async () => {
    const { store, stored, marked } = memoryStore({ avatars: [`${ANN}/a.jpg`] }, [[ANN, '2026-12-22T11:59:00Z']]);
    expect(await removeErasedAccountFiles(store, NOW)).toEqual({ filesRemoved: 1, accountsLeft: 0, errors: [] });
    expect(marked).toEqual([]);
    stored.avatars.push(`${ANN}/late.jpg`);
    expect((await removeErasedAccountFiles(store, new Date('2026-12-22T14:17:00Z'))).filesRemoved).toBe(1);
    expect(marked).toEqual([`log-${ANN}`]);
  });
});

describe('with the erasure', () => {
  const erase = (over: Partial<DeletionStore>, files: AccountFileStore) =>
    processDueDeletions({
      store: { dueDeletions: async () => [], eraseDue: async () => 0, ...over } as DeletionStore,
      stripe: null,
      files,
      now: NOW,
      log: () => {},
    });

  it('runs after the accounts are gone, and only for those the log says were erased', async () => {
    const log: [string, string][] = [];
    const { store, stored } = memoryStore(merge(everyBucket(ANN), everyBucket(BOB)), log);
    const due = [ANN, BOB].map((userId) => ({ userId, gdprRequestId: null, scheduledFor: LONG_AGO, requestedAt: null }));
    await erase(
      {
        dueDeletions: async () => due,
        liveSubscriptionIds: async () => [],
        // Bob's erasure rolled back in the database.
        eraseDue: async () => {
          expect(stored).toEqual(merge(everyBucket(ANN), everyBucket(BOB)));
          log.push([ANN, NOW.toISOString()]);
          return 1;
        },
      },
      store
    );
    expect(stored).toEqual(everyBucket(BOB));
  });

  it('a storage failure is reported beside the erasure, not instead of it', async () => {
    const { store } = memoryStore(everyBucket(ANN), [[ANN, LONG_AGO]], {
      listFiles: async () => Promise.reject(new Error('storage is down')),
    });
    const report = await erase({ eraseDue: async () => 1 }, store);
    expect(report).toMatchObject({ processed: 1, blocked: 0, files: { accountsLeft: 1 } });
    expect(erasureNeedsRetry(report)).toBe(true);
    expect(summarizeErasureReport(report)).toBe(
      'processed 1, held for retry 0, removed 0 files of erased accounts, 1 erased accounts may still have files'
    );
  });
});

describe('the real store', () => {
  function server(answer: (method: string, url: URL, body: string) => { status?: number; body: unknown }) {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { status = 200, body } = answer(init?.method ?? 'GET', new URL(String(input)), String(init?.body ?? ''));
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    });
    const db = createClient('http://db.test', 'k', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fetchImpl as unknown as typeof fetch },
    });
    return { store: supabaseAccountFileStore(db as unknown as Parameters<typeof supabaseAccountFileStore>[0]), fetchImpl };
  }
  const row = { id: 'log-1', user_id: ANN, deleted_at: LONG_AGO };

  it('still finds erased accounts, and cleans them, before the marker column exists', async () => {
    const { store } = server((_method, url) =>
      url.search.includes('files_removed_at') || _method === 'PATCH'
        ? { status: 400, body: { code: _method === 'PATCH' ? 'PGRST204' : '42703', message: 'column does not exist' } }
        : { body: [row] }
    );
    expect(await store.listErasedAccounts()).toEqual([{ logId: 'log-1', userId: ANN, erasedAt: LONG_AGO }]);
    await expect(store.markFilesRemoved('log-1')).resolves.toBeUndefined();
  });

  it('reads nested folders, and treats a bucket that does not exist as empty', async () => {
    const { store } = server((_method, url, body) => {
      if (url.pathname.endsWith('/listings')) return { status: 400, body: { message: 'Bucket not found' } };
      const { prefix, offset } = JSON.parse(body);
      if (offset > 0) return { body: [] };
      return { body: prefix === ANN ? [{ name: 'sub', id: null }, { name: 'a.jpg', id: '1' }] : [{ name: 'b.jpg', id: '2' }] };
    });
    expect(await store.listFiles('avatars', ANN)).toEqual([`${ANN}/a.jpg`, `${ANN}/sub/b.jpg`]);
    expect(await store.listFiles('listings', ANN)).toEqual([]);
  });

  it('believes only auth itself that a user is gone', async () => {
    expect(await server(() => ({ status: 404, body: { msg: 'User not found' } })).store.userExists(ANN)).toBe(false);
    expect(await server(() => ({ body: { id: ANN } })).store.userExists(ANN)).toBe(true);
    await expect(server(() => ({ status: 404, body: { message: 'no Route matched' } })).store.userExists(ANN)).rejects.toThrow();
    await expect(server(() => ({ status: 401, body: { msg: 'no' } })).store.userExists(ANN)).rejects.toThrow();
  });
});
