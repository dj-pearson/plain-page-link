/**
 * US-116: setAsActivePage never cleared the other active pages.
 *
 * So an agent who marked a second page active had two rows with
 * is_active = true, and the `.single()` lookups that ask "which page is
 * active?" then failed with PGRST116 — leaving them with neither. savePage also
 * toasted on every call, which is how the autosave loop announced itself every
 * three seconds.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

interface Call {
  table: string;
  op: string;
  payload?: unknown;
  filters: Array<[string, string, unknown]>;
}

// vi.mock factories are hoisted above the module body, so anything they close
// over has to be hoisted with them.
const { calls, toastSuccess, listResult, db } = vi.hoisted(() => ({
  // The overlap tests (US-683) park each write until they release it, and
  // answer from the rows stored so far rather than "the page exists".
  db: { rows: null as null | Map<string, unknown>, parked: [] as Array<() => void> },
  calls: [] as Call[],
  toastSuccess: vi.fn(),
  // What an awaited (non-single) query resolves to; loadUserPages tests set it.
  listResult: { current: null as null | { data: unknown; error: unknown } },
}));

vi.mock('sonner', () => ({
  toast: { success: toastSuccess, error: vi.fn() },
}));

vi.mock('@/integrations/supabase/client', () => {
  const builder = (call: Call) => {
    const chain: Record<string, unknown> = {};
    for (const method of ['eq', 'neq', 'order', 'limit', 'select']) {
      chain[method] = (...args: unknown[]) => {
        if (method === 'eq' || method === 'neq') {
          call.filters.push([method, String(args[0]), args[1]]);
        }
        return chain;
      };
    }
    // Every terminal resolves to the row being addressed.
    const answer = async () => {
      if (!db.rows) return { data: { id: 'page-1' }, error: null };
      if (call.op === 'select') {
        return { data: db.rows.has('page-1') ? { id: 'page-1' } : null, error: null };
      }
      await new Promise<void>((resolve) => db.parked.push(resolve));
      if (call.op === 'insert' && db.rows.has('page-1')) {
        return { data: null, error: { code: '23505', message: 'custom_pages_pkey' } };
      }
      db.rows.set('page-1', call.payload);
      return { data: { id: 'page-1' }, error: null };
    };
    chain.maybeSingle = answer;
    chain.single = answer;
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      (db.rows
        ? answer()
        : Promise.resolve(listResult.current ?? { data: [{ id: 'page-1' }], error: null })
      ).then(resolve, reject);
    return chain;
  };

  return {
    supabaseConfig: { url: 'https://db.test', anonKey: 'anon', functionsUrl: 'https://fn.test' },
    supabase: {
      auth: {
        getUser: () => Promise.resolve({ data: { user: { id: 'agent-1' } }, error: null }),
      },
      from: (table: string) => ({
        select: (...args: unknown[]) => {
          const call: Call = { table, op: 'select', payload: args[0], filters: [] };
          calls.push(call);
          return builder(call);
        },
        update: (payload: unknown) => {
          const call: Call = { table, op: 'update', payload, filters: [] };
          calls.push(call);
          return builder(call);
        },
        insert: (payload: unknown) => {
          const call: Call = { table, op: 'insert', payload, filters: [] };
          calls.push(call);
          return builder(call);
        },
      }),
    },
  };
});

const { auth } = vi.hoisted(() => ({
  auth: { current: {} as { user?: { id: string }; session?: { access_token: string } } },
}));
vi.mock('@/stores/useAuthStore', () => ({ useAuthStore: { getState: () => auth.current } }));

// Auto-population is the network wait inside addBlockToPage. Each call parks
// until the test releases it, so the tests can interleave edits with it.
const { populateQueue } = vi.hoisted(() => ({
  populateQueue: [] as Array<{ config: unknown; release: () => void }>,
}));
vi.mock('@/lib/autoPopulateBlocks', () => ({
  autoPopulateBlockConfig: (config: unknown) =>
    new Promise((resolve) => {
      populateQueue.push({ config, release: () => resolve(config) });
    }),
}));

import { usePageBuilderStore } from './pageBuilderStore';
import { pageSnapshot } from '@/lib/pageSnapshot';
import type { PageConfig } from '@/types/pageBuilder';

describe('setAsActivePage', () => {
  beforeEach(() => {
    calls.length = 0;
    toastSuccess.mockReset();
  });

  it('deactivates the siblings before activating the chosen page', async () => {
    await usePageBuilderStore.getState().setAsActivePage('page-1');

    const updates = calls.filter((c) => c.table === 'custom_pages' && c.op === 'update');
    expect(updates.length).toBe(2);

    const [clear, activate] = updates;
    expect(clear.payload).toEqual({ is_active: false });
    // Scoped to the agent, and excluding the page being activated.
    expect(clear.filters).toContainEqual(['eq', 'user_id', 'agent-1']);
    expect(clear.filters).toContainEqual(['neq', 'id', 'page-1']);

    expect(activate.payload).toEqual({ is_active: true });
    expect(activate.filters).toContainEqual(['eq', 'id', 'page-1']);
    expect(activate.filters).toContainEqual(['eq', 'user_id', 'agent-1']);
  });
});

describe('savePage', () => {
  beforeEach(() => {
    calls.length = 0;
    toastSuccess.mockReset();
    usePageBuilderStore.setState({
      page: {
        id: 'page-1',
        userId: 'agent-1',
        slug: 'spring-listings',
        title: 'Spring Listings',
        description: '',
        blocks: [],
        theme: {},
        seo: {},
        published: false,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      } as never,
      lastSavedSnapshot: null,
    });
  });

  it('does not toast — autosave calls it, and announced every background write', async () => {
    await usePageBuilderStore.getState().savePage();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it('records the saved snapshot, so autosave stops asking', async () => {
    await usePageBuilderStore.getState().savePage();
    const snapshot = usePageBuilderStore.getState().lastSavedSnapshot;
    expect(snapshot).toBeTruthy();
    expect(snapshot).toContain('spring-listings');
  });

  it('scopes the existence check to the owner', async () => {
    await usePageBuilderStore.getState().savePage();
    const lookup = calls.find((c) => c.table === 'custom_pages' && c.op === 'select');
    expect(lookup?.filters).toContainEqual(['eq', 'id', 'page-1']);
    expect(lookup?.filters).toContainEqual(['eq', 'user_id', 'agent-1']);
  });
});

describe('loadUserPages (US-630)', () => {
  beforeEach(() => {
    calls.length = 0;
    listResult.current = null;
  });

  it('carries is_active through, so the page list can say which page is live', async () => {
    listResult.current = {
      data: [
        {
          id: 'page-1',
          user_id: 'agent-1',
          slug: 'spring',
          title: 'Spring',
          description: null,
          blocks: [],
          theme: {},
          seo: {},
          published: true,
          is_active: true,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
      error: null,
    };
    const pages = await usePageBuilderStore.getState().loadUserPages();
    expect(pages[0].isActive).toBe(true);
  });

  it('rethrows a failed query instead of answering "no pages"', async () => {
    listResult.current = { data: null, error: new Error('permission denied') };
    await expect(usePageBuilderStore.getState().loadUserPages()).rejects.toThrow(
      'permission denied'
    );
  });
});

// US-671: lost edits and silent failures in the editor.
const basePage = (overrides: Partial<PageConfig> = {}): PageConfig =>
  ({
    id: 'page-1',
    userId: 'agent-1',
    slug: 'spring-listings',
    title: 'Spring Listings',
    description: '',
    blocks: [],
    theme: {},
    seo: {},
    published: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  }) as PageConfig;

/** Let the awaited getUser() inside addBlockToPage settle. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('setPage baseline (US-671)', () => {
  beforeEach(() => usePageBuilderStore.getState().resetBuilder());

  it('treats a page opened from the database as saved, so autosave does not rewrite it', () => {
    const page = basePage();
    usePageBuilderStore.getState().setPage(page, { saved: true });
    expect(usePageBuilderStore.getState().lastSavedSnapshot).toBe(pageSnapshot(page));
  });

  it('treats a page that has never been written as unsaved', () => {
    usePageBuilderStore.getState().setPage(basePage(), { saved: true });
    usePageBuilderStore.getState().setPage(basePage({ id: 'page-2', slug: 'new-page' }));
    // Not the previous page's snapshot carried over.
    expect(usePageBuilderStore.getState().lastSavedSnapshot).toBeNull();
  });

  it('clears the baseline when the editor closes', () => {
    usePageBuilderStore.getState().setPage(basePage(), { saved: true });
    usePageBuilderStore.getState().setPage(null);
    expect(usePageBuilderStore.getState().lastSavedSnapshot).toBeNull();
  });
});

describe('addBlockToPage (US-671)', () => {
  beforeEach(() => {
    populateQueue.length = 0;
    usePageBuilderStore.getState().resetBuilder();
    usePageBuilderStore.getState().setPage(basePage(), { saved: true });
  });

  it('keeps both blocks when a second is added before the first has populated', async () => {
    const store = usePageBuilderStore.getState();
    const first = store.addBlockToPage('text');
    const second = store.addBlockToPage('divider');
    await flush();
    expect(populateQueue).toHaveLength(2);

    populateQueue[0].release();
    await first;
    populateQueue[1].release();
    await second;

    const blocks = usePageBuilderStore.getState().page?.blocks ?? [];
    expect(blocks.map((b) => b.type)).toEqual(['text', 'divider']);
    expect(blocks.map((b) => b.order)).toEqual([0, 1]);
    expect(usePageBuilderStore.getState().selectedBlockId).toBe(blocks[1].id);
  });

  it('does not roll back an edit made while the block populated', async () => {
    const adding = usePageBuilderStore.getState().addBlockToPage('text');
    await flush();
    usePageBuilderStore.getState().updatePageMeta({ title: 'Typed meanwhile' });

    populateQueue[0].release();
    await adding;

    const page = usePageBuilderStore.getState().page;
    expect(page?.title).toBe('Typed meanwhile');
    expect(page?.blocks).toHaveLength(1);
  });

  it('drops the block if the agent opened another page meanwhile', async () => {
    const adding = usePageBuilderStore.getState().addBlockToPage('text');
    await flush();
    usePageBuilderStore.getState().setPage(basePage({ id: 'page-2', slug: 'other' }), {
      saved: true,
    });

    populateQueue[0].release();
    await adding;

    const page = usePageBuilderStore.getState().page;
    expect(page?.id).toBe('page-2');
    expect(page?.blocks).toHaveLength(0);
  });

  it('inserts at a position without mutating blocks held in the undo history', async () => {
    const adding = usePageBuilderStore.getState().addBlockToPage('text');
    await flush();
    populateQueue[0].release();
    await adding;
    const firstBlock = usePageBuilderStore.getState().page!.blocks[0];

    const inserting = usePageBuilderStore.getState().addBlockToPage('divider', 0);
    await flush();
    populateQueue[1].release();
    await inserting;

    const blocks = usePageBuilderStore.getState().page!.blocks;
    expect(blocks.map((b) => b.type)).toEqual(['divider', 'text']);
    expect(blocks[1].order).toBe(1);
    // The object in the previous history entry still says order 0.
    expect(firstBlock.order).toBe(0);

    usePageBuilderStore.getState().undo();
    expect(usePageBuilderStore.getState().page!.blocks.map((b) => b.type)).toEqual(['text']);
  });
});

describe('publishPage (US-671)', () => {
  const realSavePage = usePageBuilderStore.getState().savePage;

  beforeEach(() => {
    usePageBuilderStore.getState().resetBuilder();
    usePageBuilderStore.setState({ savePage: realSavePage });
  });

  it('puts the page back to draft when the write fails', async () => {
    usePageBuilderStore.getState().setPage(basePage(), { saved: true });
    usePageBuilderStore.setState({
      savePage: vi.fn().mockRejectedValue(new Error('network down')),
    });

    await expect(usePageBuilderStore.getState().publishPage()).rejects.toThrow('network down');

    const state = usePageBuilderStore.getState();
    expect(state.page?.published).toBe(false);
    expect(state.history[state.historyIndex].published).toBe(false);
    // Back to what is stored, so autosave has nothing to publish behind the
    // agent's back.
    expect(pageSnapshot(state.page)).toBe(state.lastSavedSnapshot);
  });

  it('keeps an already-published page published when a re-publish fails', async () => {
    usePageBuilderStore.getState().setPage(basePage({ published: true }), { saved: true });
    usePageBuilderStore.setState({
      savePage: vi.fn().mockRejectedValue(new Error('network down')),
    });

    await expect(usePageBuilderStore.getState().publishPage()).rejects.toThrow();
    expect(usePageBuilderStore.getState().page?.published).toBe(true);
  });

  it('stays published when the write succeeds', async () => {
    usePageBuilderStore.getState().setPage(basePage(), { saved: true });
    await usePageBuilderStore.getState().publishPage();
    const state = usePageBuilderStore.getState();
    expect(state.page?.published).toBe(true);
    expect(state.lastSavedSnapshot).toBe(pageSnapshot(state.page));
  });
});

describe('saves that overlap (US-683)', () => {
  beforeEach(() => {
    calls.length = 0;
    db.rows = new Map();
    db.parked = [];
    usePageBuilderStore.getState().resetBuilder();
    // Never stored: no `saved: true`.
    usePageBuilderStore.getState().setPage(basePage());
  });
  afterEach(() => {
    db.rows = null;
  });

  const writes = () => calls.filter((c) => c.op === 'insert' || c.op === 'update');
  /** Let every write through as it arrives until `work` settles. */
  const release = async (work: Promise<unknown>) => {
    let done = false;
    const settled = work.finally(() => {
      done = true;
    });
    while (!done) {
      await flush();
      db.parked.splice(0).forEach((go) => go());
    }
    return settled;
  };

  it('insert a new page once when autosave and Save run together', async () => {
    const store = usePageBuilderStore.getState();
    await release(Promise.all([store.savePage(), store.savePage(), store.savePage()]));

    expect(writes().map((c) => c.op)).toEqual(['insert', 'update']);
    expect(usePageBuilderStore.getState().isSaving).toBe(false);
  });

  it('write the newest state of the page last', async () => {
    const autosave = usePageBuilderStore.getState().savePage();
    await flush();
    usePageBuilderStore.getState().updatePageMeta({ title: 'Typed while saving' });
    const publish = usePageBuilderStore.getState().publishPage();
    await release(Promise.all([autosave, publish]));

    expect(db.rows!.get('page-1')).toMatchObject({ title: 'Typed while saving', published: true });
    const { page, lastSavedSnapshot } = usePageBuilderStore.getState();
    expect(lastSavedSnapshot).toBe(pageSnapshot(page));
  });

  it('do not fail because the one before them failed', async () => {
    db.rows!.set = () => {
      db.rows = new Map();
      throw new Error('network down');
    };
    const first = usePageBuilderStore.getState().savePage();
    const second = usePageBuilderStore.getState().savePage();
    const outcome = await release(Promise.allSettled([first, second]));
    expect((outcome as PromiseSettledResult<void>[]).map((r) => r.status)).toEqual([
      'rejected',
      'fulfilled',
    ]);
  });
});

describe('flushPendingEdits (US-682)', () => {
  const V1 = '2026-12-01T10:00:00.123456+00:00';
  const V2 = '2026-12-01T10:05:00.654321+00:00';
  let fetchMock: ReturnType<typeof vi.fn>;
  const answer = (rows: unknown[], status = 200) => ({
    ok: status < 400,
    status,
    json: async () => rows,
  });

  beforeEach(() => {
    calls.length = 0;
    auth.current = { user: { id: 'agent-1' }, session: { access_token: 'agent-token' } };
    fetchMock = vi.fn().mockResolvedValue(answer([{ updated_at: V2 }]));
    vi.stubGlobal('fetch', fetchMock);
    usePageBuilderStore.getState().resetBuilder();
    usePageBuilderStore.getState().setPage(basePage({ storedVersion: V1 }), { saved: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  const sent = () => {
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    return { url: new URL(url), init, headers: init.headers as Record<string, string> };
  };

  it('sends the edit in the same tick, signed in, and lets it outlive the tab', () => {
    usePageBuilderStore.getState().updatePageMeta({ title: 'Last words' });
    void usePageBuilderStore.getState().flushPendingEdits();

    // Nothing awaited: a closing tab may not run another task.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { init, headers } = sent();
    expect(init.keepalive).toBe(true);
    expect(headers.Authorization).toBe('Bearer agent-token');
    expect(JSON.parse(init.body as string)).toMatchObject({ title: 'Last words' });
  });

  it('only matches the version this tab last saw', async () => {
    usePageBuilderStore.getState().updatePageMeta({ title: 'Edited' });
    await expect(usePageBuilderStore.getState().flushPendingEdits()).resolves.toBe(true);

    const { url, init } = sent();
    expect(init.method).toBe('PATCH');
    expect(url.searchParams.get('id')).toBe('eq.page-1');
    expect(url.searchParams.get('user_id')).toBe('eq.agent-1');
    expect(url.searchParams.get('updated_at')).toBe(`eq.${V1}`);
    expect(usePageBuilderStore.getState().storedVersion).toBe(V2);
    expect(usePageBuilderStore.getState().isSaving).toBe(false);
  });

  it('leaves a newer save from another tab alone and keeps the edits here', async () => {
    fetchMock.mockResolvedValue(answer([]));
    usePageBuilderStore.getState().updatePageMeta({ title: 'Mine' });
    await expect(usePageBuilderStore.getState().flushPendingEdits()).resolves.toBe(false);

    const state = usePageBuilderStore.getState();
    expect(state.savedElsewhere).toBe(true);
    expect(state.page?.title).toBe('Mine');
    expect(state.lastSavedSnapshot).not.toBe(pageSnapshot(state.page));

    // Asking again does not slip past the refusal; saving on purpose settles it.
    await usePageBuilderStore.getState().flushPendingEdits();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await usePageBuilderStore.getState().savePage();
    expect(usePageBuilderStore.getState().savedElsewhere).toBe(false);
  });

  it('inserts a page that was never stored', async () => {
    usePageBuilderStore.getState().setPage(basePage());
    await usePageBuilderStore.getState().flushPendingEdits();
    const { init, url } = sent();
    expect(init.method).toBe('POST');
    expect(url.searchParams.get('on_conflict')).toBe('id');
    expect(JSON.parse(init.body as string)).toMatchObject({ id: 'page-1', user_id: 'agent-1' });
  });

  it('sends nothing when nothing is pending, signed out, or the address is not valid', async () => {
    const { flushPendingEdits, updatePageMeta } = usePageBuilderStore.getState();
    await expect(flushPendingEdits()).resolves.toBe(true);

    updatePageMeta({ slug: '' });
    await expect(flushPendingEdits()).resolves.toBe(false);

    updatePageMeta({ slug: 'fine-again' });
    auth.current = {};
    await expect(flushPendingEdits()).resolves.toBe(false);
    auth.current = { user: { id: 'agent-2' }, session: { access_token: 'other' } };
    await expect(flushPendingEdits()).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops keepalive for a page over the browser limit, so it still goes when hidden', async () => {
    usePageBuilderStore.getState().updatePageMeta({ description: 'x'.repeat(70_000) });
    await usePageBuilderStore.getState().flushPendingEdits();
    expect(sent().init.keepalive).toBe(false);
  });
});
