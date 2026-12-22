/**
 * US-462: a mistake here deletes an agent's photos for good, so most of these
 * are about what is NOT removed.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  collectPaths,
  parseSweepRequest,
  planSweep,
  REFERENCE_TABLES,
  supabaseSweepStore,
  sweepListingPhotos,
  type ReferenceTable,
  type StoredFile,
  type SweepStore,
} from './sweep.ts';

const NOW = new Date('2026-12-22T12:00:00Z');
const OLD = '2026-01-01T00:00:00Z';
const ANN = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const LISTING = '33333333-3333-4333-8333-333333333333';
const url = (path: string) => `https://api.example/storage/v1/object/public/listing-photos/${path}`;
const file = (path: string, changedAt: string | null = OLD, bytes = 10): StoredFile => ({ path, bytes, changedAt });
const photo = (user: string, name: string) => [
  file(`${user}/${LISTING}/${name}.jpg`),
  ...[200, 400, 800].map((w) => file(`${user}/${LISTING}/${name}-${w}.webp`)),
];

function memoryStore(files: StoredFile[], tables: Partial<Record<ReferenceTable, Record<string, unknown>[]>>, over: Partial<SweepStore> = {}) {
  const removed: string[] = [];
  const store: SweepStore = {
    listFiles: async () => files,
    countRows: async (table) => (tables[table] ?? []).length,
    readRows: async (table, after) => (tables[table] ?? []).filter((r) => !after || String(r.id) > after).slice(0, 2),
    removeFiles: async (paths) => {
      removed.push(...paths);
      return paths.length;
    },
    ...over,
  };
  return { store, removed };
}
const someListing = [{ id: '1', photos: [], image: null }];
const run = (store: SweepStore, remove = true) => sweepListingPhotos(store, { now: NOW, remove });

describe('what a sweep removes (US-462)', () => {
  it('removes an unused photo with its smaller copies, and nothing that is used', async () => {
    const { store, removed } = memoryStore([...photo(ANN, 'used'), ...photo(ANN, 'orphan')], {
      listings: [{ id: '1', photos: [url(`${ANN}/${LISTING}/used.jpg`)] }],
    });
    const report = await run(store);
    expect(removed.sort()).toEqual(photo(ANN, 'orphan').map((f) => f.path).sort());
    expect(report).toMatchObject({
      dry_run: false,
      stored: { files: 8, bytes: 80 },
      in_use: { files: 4, bytes: 40 },
      removable: { files: 4, bytes: 40 },
      removed: 4,
    });
  });

  it('a dry run gives the same count and size, and removes nothing', async () => {
    const { store, removed } = memoryStore(photo(ANN, 'orphan'), { listings: someListing });
    expect(await run(store, false)).toMatchObject({ dry_run: true, removable: { files: 4, bytes: 40 }, removed: 0 });
    expect(removed).toEqual([]);
  });

  it.each([
    ['the cover photo', { listings: [{ id: '1', image: url(`${ANN}/${LISTING}/p.jpg`) }] }],
    ['a smaller copy stored as the photo', { listings: [{ id: '1', photos: [url(`${ANN}/${LISTING}/p-800.webp`)] }] }],
    ['a bare storage path', { listings: [{ id: '1', photos: [`${ANN}/${LISTING}/p.jpg`] }] }],
    ["another agent's listing", { listings: [{ id: '1', user_id: BOB, photos: [url(`${ANN}/${LISTING}/p.jpg`)] }] }],
    ['a query string', { listings: [{ id: '1', photos: [`${url(`${ANN}/${LISTING}/p.jpg`)}?v=2`] }] }],
    ['a page-builder block', { custom_pages: [{ id: '1', blocks: [{ config: { src: url(`${ANN}/${LISTING}/p.jpg`) } }] }] }],
    ['a workflow email', { workflows: [{ id: '1', nodes: [{ data: { body: `See ${url(`${ANN}/${LISTING}/p.jpg`)}.` } }] }] }],
    ['a blog post', { articles: [{ id: '1', content: `<img src="${url(`${ANN}/${LISTING}/p.jpg`)}">` }] }],
    ['an address inside an address', { profiles: [{ id: '1', og_image: `https://x.example/i?u=${encodeURIComponent(url(`${ANN}/${LISTING}/p.jpg`))}` }] }],
    ['an address with an id before it', { profiles: [{ id: '1', og_image: `https://x.example/${BOB}/${ANN}/${LISTING}/p.jpg` }] }],
    ['JSON kept as text', { workflows: [{ id: '1', nodes: JSON.stringify({ a: url(`${ANN}/${LISTING}/p.jpg`).replace(/\//g, '\\/') }) }] }],
  ])('keeps a photo and its copies when used by %s', async (_name, tables) => {
    const { store, removed } = memoryStore(photo(ANN, 'p'), { listings: someListing, ...tables });
    expect(await run(store)).toMatchObject({ in_use: { files: 4 }, removable: { files: 0 } });
    expect(removed).toEqual([]);
  });

  it('keeps a whole group while any file in it is new, or has no date', () => {
    for (const recent of ['2026-12-16T00:00:00Z', null]) {
      const group = [file(`${ANN}/${LISTING}/n.jpg`), file(`${ANN}/${LISTING}/n-200.webp`, recent)];
      const plan = planSweep(group, new Set(), NOW);
      expect(plan.paths).toEqual([]);
      expect(plan.too_new.files).toBe(2);
    }
  });

  it('keeps anything the app did not put there', () => {
    const odd = [
      'loose.jpg',
      `${ANN}/.emptyFolderPlaceholder`,
      `${ANN}/${LISTING}/my photo.jpg`,
      `${ANN}/${LISTING}/deeper/still/a.jpg`,
      'not-an-id/x/a.jpg',
    ].map((p) => file(p));
    const plan = planSweep(odd, new Set(), NOW);
    expect(plan.paths).toEqual([]);
    expect(plan.not_ours.files).toBe(5);
  });

  it("removes an erased account's photos, and the photo onboarding stored one folder up", () => {
    const plan = planSweep([...photo(BOB, 'gone'), file(`${ANN}/1735000000000.jpg`)], new Set(), NOW);
    expect(plan.paths).toHaveLength(5);
  });
});

describe('what stops a sweep before anything is removed', () => {
  const failing: [string, Partial<SweepStore>][] = [
    ['the files cannot be listed', { listFiles: async () => { throw new Error('x'); } }],
    ['a table cannot be counted', { countRows: async (t) => { if (t === 'custom_pages') throw new Error('x'); return 0; } }],
    ['the last table cannot be read', { readRows: async (t) => { if (t === REFERENCE_TABLES.at(-1)) throw new Error('x'); return []; } }],
    ['a table is cut short', { countRows: async (t) => (t === 'listings' ? 500 : 0) }],
    ['a page repeats', { countRows: async () => 1, readRows: async () => [{ id: '1' }] }],
  ];
  it.each(failing)('%s', async (_name, over) => {
    const { store, removed } = memoryStore(photo(ANN, 'orphan'), { listings: someListing }, over);
    await expect(run(store)).rejects.toThrow();
    expect(removed).toEqual([]);
  });

  it('no listings at all, beside stored photos', async () => {
    const { store, removed } = memoryStore(photo(ANN, 'orphan'), {});
    await expect(run(store)).rejects.toThrow(/no listings at all/);
    expect(removed).toEqual([]);
  });

  it('references are read after the files are listed', async () => {
    const order: string[] = [];
    const { store } = memoryStore([], { listings: someListing });
    await run({
      ...store,
      listFiles: async () => (order.push('files'), []),
      countRows: async (t) => (order.push(t), 0),
      readRows: async () => [],
    });
    expect(order[0]).toBe('files');
    expect(order.slice(1)).toEqual([...REFERENCE_TABLES]);
  });
});

describe('REFERENCE_TABLES', () => {
  /** Tables with a column that sounds like it could hold a picture, and why it is not read. */
  const NOT_READ: Record<string, string> = {
    workflow_executions: 'completed_nodes is a list of step ids',
  };

  it('covers every table that could show a photo', () => {
    const types = readFileSync(join(process.cwd(), 'src/integrations/supabase/types.ts'), 'utf8');
    const tables = types.slice(0, types.indexOf('    Views: {'));
    const uncovered: string[] = [];
    for (const m of tables.matchAll(/\n {6}(\w+): \{\n {8}Row: \{\n([\s\S]*?)\n {8}\}/g)) {
      const [, name, columns] = m;
      // seo_* are measurements of pages, not pages; seo_settings is read.
      if (name.startsWith('seo_') && name !== 'seo_settings') continue;
      const shows = /^ {10}\w*(image|photo|avatar|logo|picture|banner|cover|content|blocks|nodes|html|body|css|icon)\w*\??:/m.test(columns);
      if (shows && !(name in NOT_READ) && !(REFERENCE_TABLES as readonly string[]).includes(name)) uncovered.push(name);
      if ((REFERENCE_TABLES as readonly string[]).includes(name)) expect(columns, name).toMatch(/^ {10}id: string;/m);
    }
    expect(uncovered).toEqual([]);
  });
});

describe('parseSweepRequest', () => {
  it('is a dry run unless removal is asked for exactly', () => {
    for (const [method, body] of [['GET', ''], ['GET', '{"delete": true}'], ['POST', ''], ['POST', '{}'], ['POST', '{"delete": false}']]) {
      expect(parseSweepRequest(method, body, 'true')).toEqual({ remove: false });
    }
    expect(parseSweepRequest('POST', '{"delete": true}', 'true')).toEqual({ remove: true });
  });

  it('refuses anything unclear, and removal while the switch is off', () => {
    for (const body of ['{"delete": "true"}', '{"delete": 1}', '{"dry_run": false}', '[]', 'null', 'nope']) {
      expect(parseSweepRequest('POST', body, 'true'), body).toMatchObject({ status: 400 });
    }
    for (const live of [undefined, '', 'false', 'TRUE', '1']) {
      expect(parseSweepRequest('POST', '{"delete": true}', live)).toMatchObject({ status: 409 });
    }
    expect(parseSweepRequest('DELETE', '', 'true')).toMatchObject({ status: 405 });
  });

  it('the function answers the service role only, before anything else', () => {
    const src = readFileSync(join(process.cwd(), 'supabase/functions/sweep-listing-photos/index.ts'), 'utf8');
    expect(src).toMatch(/serve\(async \(req\) => \{\n {2}if \(!isServiceRoleRequest\(req\)\) return errorResponse\('Unauthorized'/);
  });
});

describe('supabaseSweepStore', () => {
  it('walks every folder and page of the bucket', async () => {
    const tree: Record<string, { name: string; id: string | null; created_at?: string; updated_at?: string; metadata?: { size: number } }[]> = {
      '': [{ name: ANN, id: null }],
      [ANN]: [{ name: LISTING, id: null }, { name: 'a.jpg', id: 'f1', created_at: OLD, updated_at: '2026-02-01T00:00:00Z', metadata: { size: 5 } }],
      [`${ANN}/${LISTING}`]: Array.from({ length: 5 }, (_, i) => ({ name: `${i}.jpg`, id: `x${i}`, created_at: OLD })),
    };
    const list = vi.fn(async (folder: string, o: { offset: number }) => ({ data: tree[folder].slice(o.offset, o.offset + 2), error: null }));
    const files = await supabaseSweepStore({ storage: { from: () => ({ list }) } } as never).listFiles();
    expect(files).toHaveLength(6);
    expect(files).toContainEqual({ path: `${ANN}/a.jpg`, bytes: 5, changedAt: '2026-02-01T00:00:00Z' });

    const broken = { storage: { from: () => ({ list: async () => ({ data: null, error: { message: 'down' } }) }) } };
    await expect(supabaseSweepStore(broken as never).listFiles()).rejects.toThrow(/down/);
  });
});

it('collectPaths leaves ordinary text alone', () => {
  const found = new Set<string>();
  collectPaths(`{"id":"${ANN}","city":"Ames","url":"https://x.example/${ANN}"}`, found);
  expect([...found]).toEqual([]);
});
