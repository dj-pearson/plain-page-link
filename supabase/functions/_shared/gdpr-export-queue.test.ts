/**
 * US-397 (US-291 slice 1): a POSTed data export is built, stored privately,
 * emailed as an expiring link, and closed — or retried, or failed with a reason.
 */
import { createClient } from '@supabase/supabase-js';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import {
  exportObjectPath,
  exportReadyEmail,
  EXPORT_BUCKET,
  EXPORT_LINK_TTL_SECONDS,
  GIVE_UP_AFTER_MS,
  MIN_RESEND_LINK_SECONDS,
  processExportQueue,
  purgeExpiredExports,
  resendExportLink,
  STALE_PROCESSING_MS,
  type ExportQueueStore,
  type ExportResendStore,
  type HeldExport,
  supabaseExportQueueStore,
  type QueuedExport,
} from './gdpr-export-queue.ts';
import { writeExportDocument, type ExportReader, type ReadResult, type Row, type SectionSpec } from './gdpr-export.ts';

const NOW = new Date('2026-11-07T12:00:00.000Z');
const SITE = 'https://agentbio.net';

function request(overrides: Partial<QueuedExport> = {}): QueuedExport {
  return {
    id: 'req-1',
    userId: 'user-1',
    status: 'pending',
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    processedAt: null,
    ...overrides,
  };
}

/** Rows per section key; every other section is empty. */
const TABLES: Record<string, Row[]> = {
  leads: [{ id: 'l1', name: 'Ann', encrypted_email: 'enc:v1:ann', encrypted_phone: null }],
  listings: [{ id: 'x1' }],
  profile: [{ id: 'user-1', username: 'ann' }],
};

/** A reader over TABLES; `fail` names a read that errors. */
function tableReader(fail: (spec: SectionSpec, userId: string) => string | null = () => null) {
  const result = <T>(spec: SectionSpec, userId: string, data: T): Promise<ReadResult<T>> => {
    const message = fail(spec, userId);
    return Promise.resolve(message ? { data: null, error: { message } } : { data, error: null });
  };
  return {
    page: vi.fn((spec: SectionSpec, userId: string, from: number, to: number) =>
      result(spec, userId, (TABLES[spec.key] ?? []).slice(from, to + 1))
    ),
    one: vi.fn((spec: SectionSpec, userId: string) => result(spec, userId, TABLES[spec.key]?.[0] ?? null)),
  } satisfies ExportReader;
}

function fakeStore(queued: QueuedExport[], overrides: Partial<ExportQueueStore> = {}) {
  const uploads = new Map<string, string>();
  const sizes = new Map<string, number>();
  const store = {
    listQueued: vi.fn(async () => queued),
    claim: vi.fn(async () => true),
    getSubject: vi.fn(async (id: string) => ({ id, email: 'ann@example.com', created_at: '2026-01-01T00:00:00Z' })),
    reader: tableReader(),
    decrypt: vi.fn(async (v: string | null) => (v ? v.replace('enc:v1:', 'plain:') : v)),
    upload: vi.fn(async (path: string, chunks: string[]) => void uploads.set(path, chunks.join(''))),
    uploadStream: vi.fn(async (path: string, body: ReadableStream<Uint8Array>) => {
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      uploads.set(path, new TextDecoder().decode(bytes));
      sizes.set(path, bytes.byteLength);
    }),
    storedSize: vi.fn(async (path: string) => sizes.get(path) ?? null),
    signedUrl: vi.fn(async (path: string) => `https://api.example/storage/v1/object/sign/gdpr-exports/${path}?token=t`),
    complete: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
    fail: vi.fn(async () => undefined),
    audit: vi.fn(async () => undefined),
    sendEmail: vi.fn(async () => ({ ok: true })),
    listExpired: vi.fn(async () => []),
    removeFiles: vi.fn(async () => undefined),
    clearFiles: vi.fn(async () => undefined),
    ...overrides,
  };
  return { store: store as ExportQueueStore & typeof store, uploads };
}

describe('processExportQueue', () => {
  it('builds the export into private storage, emails an expiring link, and completes the request', async () => {
    const { store, uploads } = fakeStore([request()]);
    const report = await processExportQueue(store, { now: NOW, siteUrl: SITE });

    expect(report).toMatchObject({ completed: 1, retried: 0, failed: 0, errors: [] });
    const path = 'user-1/req-1.json';
    const doc = JSON.parse(uploads.get(path) as string);
    // The same document as the GET download, PII decrypted for the subject.
    expect(doc.user).toMatchObject({ id: 'user-1', email: 'ann@example.com' });
    expect(doc.leads[0]).toMatchObject({ name: 'Ann', email: 'plain:ann', phone: null });
    expect(doc.leads[0]).not.toHaveProperty('encrypted_email');
    expect(doc.listings).toEqual([{ id: 'x1' }]);

    expect(store.signedUrl).toHaveBeenCalledWith(path, EXPORT_LINK_TTL_SECONDS);
    const email = vi.mocked(store.sendEmail).mock.calls[0]?.[0];
    expect(email?.to).toBe('ann@example.com');
    expect(email?.body).toContain(`/gdpr-exports/${path}?token=t`);

    const expiresAt = new Date(NOW.getTime() + EXPORT_LINK_TTL_SECONDS * 1000).toISOString();
    // file_url holds the path, never the signed link.
    expect(store.complete).toHaveBeenCalledWith('req-1', path, expiresAt, NOW.toISOString());
    expect(store.audit).toHaveBeenCalledWith(
      'user-1',
      'success',
      expect.objectContaining({
        request_id: 'req-1',
        records_exported: expect.objectContaining({ leads: 1, listings: 1, profile: 1, settings: 0 }),
        truncated: [],
      })
    );
  });

  it('asks only for pending requests and processing ones claimed before the stale cutoff', async () => {
    const { store } = fakeStore([]);
    await processExportQueue(store, { now: NOW, siteUrl: SITE, maxPerRun: 2 });
    expect(store.listQueued).toHaveBeenCalledWith(new Date(NOW.getTime() - STALE_PROCESSING_MS).toISOString(), 2);
  });

  it('skips a request another run claimed first', async () => {
    const { store } = fakeStore([request()], { claim: vi.fn(async () => false) });
    const report = await processExportQueue(store, { now: NOW, siteUrl: SITE });
    expect(report.skipped).toBe(1);
    expect(store.reader.page).not.toHaveBeenCalled();
    expect(store.reader.one).not.toHaveBeenCalled();
    expect(store.complete).not.toHaveBeenCalled();
  });

  it('puts a request back in the queue, with the reason, when a section cannot be read', async () => {
    const { store } = fakeStore([request()], {
      reader: tableReader((spec) => (spec.key === 'leads' ? 'timeout' : null)),
    });
    const report = await processExportQueue(store, { now: NOW, siteUrl: SITE });
    expect(report).toMatchObject({ completed: 0, retried: 1, failed: 0 });
    expect(store.release).toHaveBeenCalledWith('req-1', 'Could not read: leads');
    expect(store.upload).not.toHaveBeenCalled();
    expect(store.sendEmail).not.toHaveBeenCalled();
  });

  it('does not complete a request whose email was not sent', async () => {
    const { store } = fakeStore([request()], { sendEmail: vi.fn(async () => ({ ok: false, error: 'resend 500' })) });
    const report = await processExportQueue(store, { now: NOW, siteUrl: SITE });
    expect(report.retried).toBe(1);
    expect(store.complete).not.toHaveBeenCalled();
    expect(store.release).toHaveBeenCalledWith('req-1', 'email not sent: resend 500');
  });

  it('fails a request after a day of retries, and tells the subject', async () => {
    const old = request({ createdAt: new Date(NOW.getTime() - GIVE_UP_AFTER_MS).toISOString() });
    const { store } = fakeStore([old], {
      upload: vi.fn(async () => {
        throw new Error('storing the export: 413');
      }),
    });
    const report = await processExportQueue(store, { now: NOW, siteUrl: SITE });
    expect(report).toMatchObject({ retried: 0, failed: 1 });
    expect(store.fail).toHaveBeenCalledWith('req-1', 'storing the export: 413', NOW.toISOString());
    expect(store.release).not.toHaveBeenCalled();
    expect(store.sendEmail).toHaveBeenCalledTimes(1);
    expect(vi.mocked(store.sendEmail).mock.calls[0]?.[0]?.subject).toMatch(/could not prepare/i);
  });

  it('fails at once, without retrying, when the account no longer exists', async () => {
    const { store } = fakeStore([request()], { getSubject: vi.fn(async () => null) });
    const report = await processExportQueue(store, { now: NOW, siteUrl: SITE });
    expect(report.failed).toBe(1);
    expect(store.fail).toHaveBeenCalledWith('req-1', 'The account no longer exists.', NOW.toISOString());
    expect(store.reader.page).not.toHaveBeenCalled();
  });

  it('keeps going after one request fails', async () => {
    const { store } = fakeStore([request(), request({ id: 'req-2', userId: 'user-2' })], {
      reader: tableReader((_spec, userId) => (userId === 'user-1' ? 'boom' : null)),
    });
    const report = await processExportQueue(store, { now: NOW, siteUrl: SITE });
    expect(report).toMatchObject({ completed: 1, retried: 1 });
    expect(store.complete).toHaveBeenCalledWith('req-2', 'user-2/req-2.json', expect.any(String), expect.any(String));
  });

  it('reports, rather than throws, when the queue cannot be read', async () => {
    const { store } = fakeStore([], {
      listQueued: vi.fn(async () => {
        throw new Error('db down');
      }),
    });
    const report = await processExportQueue(store, { now: NOW, siteUrl: SITE });
    expect(report.errors).toEqual(['listing queued exports: db down']);
  });
});

describe('streaming a large export to storage (US-583)', () => {
  const PATH = 'user-1/req-1.json';
  const SUBJECT = { id: 'user-1', email: 'ann@example.com', created_at: '2026-01-01T00:00:00Z' };
  const opts = { now: NOW, siteUrl: SITE, streamAfter: 200 };
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  const wholeFile = async (store: ExportQueueStore) =>
    (await writeExportDocument(store.reader, SUBJECT, store.decrypt, NOW)).chunks.join('');

  it('sends a large export as a stream, byte-identical to the whole file', async () => {
    const { store, uploads } = fakeStore([request()]);
    const report = await processExportQueue(store, opts);
    expect(report).toMatchObject({ completed: 1, errors: [] });
    expect(store.uploadStream).toHaveBeenCalledTimes(1);
    expect(store.upload).not.toHaveBeenCalled();
    expect(uploads.get(PATH)).toBe(await wholeFile(store));
    expect(store.audit).toHaveBeenCalledWith(
      'user-1',
      'success',
      expect.objectContaining({ records_exported: expect.objectContaining({ leads: 1, listings: 1 }) })
    );
  });

  it('uploads a small export whole, as before', async () => {
    const { store } = fakeStore([request()]);
    await processExportQueue(store, { now: NOW, siteUrl: SITE });
    expect(store.uploadStream).not.toHaveBeenCalled();
    expect(store.upload).toHaveBeenCalledTimes(1);
  });

  const refusals: [string, Partial<ExportQueueStore>][] = [
    ['refuses a streamed body', { uploadStream: async () => { throw new Error('411 Length Required'); } }],
    ['answers without reading the file', { uploadStream: async () => undefined, storedSize: async () => 0 }],
    ['holds a different number of bytes', { storedSize: async () => 12 }],
    ['does not say how much it holds', { storedSize: async () => null }],
    ['never answers', { uploadStream: () => new Promise<void>(() => undefined) }],
  ];
  it.each(refusals)('uploads the file whole when storage %s', async (_name, overrides) => {
    const { store, uploads } = fakeStore([request()], overrides);
    const report = await processExportQueue(store, { ...opts, streamTimeoutMs: 20 });
    expect(report).toMatchObject({ completed: 1, retried: 0, errors: [] });
    expect(store.upload).toHaveBeenCalledTimes(1);
    expect(uploads.get(PATH)).toBe(await wholeFile(store));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('uploading the file whole'));
  });

  it('releases the request for retry when the upload fails both ways', async () => {
    const down = async () => {
      throw new Error('storage is down');
    };
    const { store } = fakeStore([request()], { uploadStream: down, upload: vi.fn(down) });
    const report = await processExportQueue(store, opts);
    expect(report).toMatchObject({ completed: 0, retried: 1 });
    expect(store.release).toHaveBeenCalledWith('req-1', expect.stringContaining('storage is down'));
    expect(store.sendEmail).not.toHaveBeenCalled();
  });

  it('releases the request, naming the section, when a read fails after sending began', async () => {
    const { store } = fakeStore([request()], {
      reader: tableReader((spec) => (spec.key === 'auditLogs' ? 'timeout' : null)),
    });
    const report = await processExportQueue(store, opts);
    expect(report).toMatchObject({ completed: 0, retried: 1 });
    expect(store.release).toHaveBeenCalledWith('req-1', 'Could not read: auditLogs');
    expect(store.upload).not.toHaveBeenCalled();
    expect(store.complete).not.toHaveBeenCalled();
  });

  describe('over HTTP, through the real storage client', () => {
    /** Stands in for the storage API: reads slowly, keeps count, lists what it holds. */
    async function withStorage(
      run: (url: string, seen: { bytes: number; encoding?: string; type?: string }) => Promise<void>
    ) {
      const seen: { bytes: number; encoding?: string; type?: string } = { bytes: 0 };
      const server = createServer((req: IncomingMessage, res: ServerResponse) => {
        void (async () => {
          const isList = req.url!.includes('/object/list/');
          if (!isList) {
            seen.encoding = req.headers['transfer-encoding'];
            seen.type = req.headers['content-type'];
          }
          for await (const part of req) if (!isList) seen.bytes += (part as Buffer).length;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify(
              isList ? [{ name: 'req-1.json', metadata: { size: seen.bytes } }] : { Id: '1', Key: `gdpr-exports/${PATH}` }
            )
          );
        })();
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen);
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    }

    it('holds a few pages at most, however large the export', async () => {
      await withStorage(async (url, seen) => {
        const PAGES = 40;
        const page = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), text: 'x'.repeat(1000) }));
        let produced = 0;
        let mostHeld = 0;
        const reader: ExportReader = {
          async page(spec, _user, from) {
            if (spec.key !== 'analyticsEvents' || from >= PAGES * 1000) return { data: [], error: null };
            produced += 1_000_000;
            mostHeld = Math.max(mostHeld, produced - seen.bytes);
            return { data: page, error: null };
          },
          one: async () => ({ data: null, error: null }),
        };
        const client = createClient(url, 'test-key', { auth: { persistSession: false } });
        const real = supabaseExportQueueStore(client as never, { decrypt: async (v) => v, sendEmail: async () => ({ ok: true }) });
        const { store } = fakeStore([request()], {
          reader,
          uploadStream: real.uploadStream,
          storedSize: real.storedSize,
        });
        const report = await processExportQueue(store, { now: NOW, siteUrl: SITE });
        expect(report).toMatchObject({ completed: 1, errors: [] });
        expect(store.upload).not.toHaveBeenCalled();
        expect(seen.encoding).toBe('chunked');
        expect(seen.type).toBe('application/json');
        expect(seen.bytes).toBeGreaterThan(40_000_000);
        expect(mostHeld).toBeLessThan(15_000_000);
      });
    }, 30_000);
  });
});

describe('purgeExpiredExports', () => {
  it('deletes expired files and forgets their path', async () => {
    const { store } = fakeStore([], {
      listExpired: vi.fn(async () => [{ id: 'req-1', path: 'user-1/req-1.json' }]),
    });
    expect(await purgeExpiredExports(store, NOW)).toBe(1);
    expect(store.listExpired).toHaveBeenCalledWith(NOW.toISOString(), 100);
    expect(store.removeFiles).toHaveBeenCalledWith(['user-1/req-1.json']);
    expect(store.clearFiles).toHaveBeenCalledWith(['req-1']);
  });

  it('does nothing when no file has expired', async () => {
    const { store } = fakeStore([]);
    expect(await purgeExpiredExports(store, NOW)).toBe(0);
    expect(store.removeFiles).not.toHaveBeenCalled();
  });
});

describe('resendExportLink (US-404)', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  const EXPIRES = new Date(NOW.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString();

  function resendStore(held: HeldExport | null, overrides: Partial<ExportResendStore> = {}) {
    return {
      findOwnExport: vi.fn(async () => held),
      getSubject: vi.fn(async (id: string) => ({ id, email: 'ann@example.com', created_at: '2026-01-01T00:00:00Z' })),
      signedUrl: vi.fn(async (path: string) => `https://api.example/sign/${path}?token=fresh`),
      sendEmail: vi.fn(async () => ({ ok: true })),
      audit: vi.fn(async () => undefined),
      ...overrides,
    };
  }
  const held = (over: Partial<HeldExport> = {}): HeldExport => ({
    id: ID,
    userId: 'user-1',
    status: 'completed',
    path: `user-1/${ID}.json`,
    expiresAt: EXPIRES,
    ...over,
  });
  const run = (store: ExportResendStore, requestId: unknown = ID, userId = 'user-1') =>
    resendExportLink(store, { requestId, userId, now: NOW, siteUrl: SITE });

  it('signs a fresh link that expires with the file and emails it to the account address', async () => {
    const store = resendStore(held());
    const outcome = await run(store);

    expect(outcome).toEqual({ ok: true, expiresAt: EXPIRES });
    expect(store.findOwnExport).toHaveBeenCalledWith(ID, 'user-1');
    expect(store.signedUrl).toHaveBeenCalledWith(`user-1/${ID}.json`, 3 * 24 * 60 * 60);
    const email = store.sendEmail.mock.calls[0][0] as { to: string; body: string };
    expect(email.to).toBe('ann@example.com');
    expect(email.body).toContain('token=fresh');
    expect(email.body).toContain(new Date(EXPIRES).toUTCString());
    expect(store.audit).toHaveBeenCalledWith('user-1', 'success', { request_id: ID, link_resent: true });
  });

  it("someone else's export reads as not found and sends nothing", async () => {
    const store = resendStore(held({ userId: 'someone-else' }));
    expect(await run(store)).toMatchObject({ ok: false, status: 404 });
    expect(store.signedUrl).not.toHaveBeenCalled();
    expect(store.sendEmail).not.toHaveBeenCalled();
  });

  it('rejects a malformed id without a lookup', async () => {
    const store = resendStore(held());
    expect(await run(store, "x' or 1=1")).toMatchObject({ ok: false, status: 404 });
    expect(await run(store, null)).toMatchObject({ ok: false, status: 404 });
    expect(store.findOwnExport).not.toHaveBeenCalled();
  });

  it('an export that is not built yet is a 409', async () => {
    const store = resendStore(held({ status: 'processing', path: null, expiresAt: null }));
    expect(await run(store)).toMatchObject({ ok: false, status: 409 });
    expect(store.sendEmail).not.toHaveBeenCalled();
  });

  it('an expired, purged or nearly expired export is a 410', async () => {
    for (const over of [
      { expiresAt: new Date(NOW.getTime() - 1000).toISOString() },
      { path: null },
      { expiresAt: null },
      { expiresAt: new Date(NOW.getTime() + (MIN_RESEND_LINK_SECONDS - 1) * 1000).toISOString() },
    ]) {
      const store = resendStore(held(over));
      expect(await run(store)).toMatchObject({ ok: false, status: 410 });
      expect(store.signedUrl).not.toHaveBeenCalled();
    }
  });

  it('an account with no email is told so', async () => {
    const store = resendStore(held(), { getSubject: vi.fn(async () => ({ id: 'user-1', email: undefined })) });
    expect(await run(store)).toMatchObject({ ok: false, status: 422 });
  });

  it('an email that did not send is reported, not claimed as sent', async () => {
    const store = resendStore(held(), { sendEmail: vi.fn(async () => ({ ok: false, error: 'smtp down' })) });
    expect(await run(store)).toMatchObject({ ok: false, status: 502 });
    expect(store.audit).not.toHaveBeenCalled();
  });

  it('a failed audit write does not turn a sent email into an error', async () => {
    const store = resendStore(held(), {
      audit: vi.fn(async () => {
        throw new Error('audit down');
      }),
    });
    expect(await run(store)).toMatchObject({ ok: true });
  });
});

describe('export email and storage', () => {
  it('keys each file under the subject id, one per request', () => {
    expect(exportObjectPath({ id: 'r', userId: 'u' })).toBe('u/r.json');
  });

  it('escapes the link in the HTML body', () => {
    const email = exportReadyEmail('a@b.c', 'https://x/y?a=1&b="2"', NOW, SITE);
    expect(email.html).toContain('href="https://x/y?a=1&amp;b=&quot;2&quot;"');
    expect(email.body).toContain(NOW.toUTCString());
  });

  it('the gdpr-export function routes resend_link to resendExportLink under its own rate limit', () => {
    const src = readFileSync(join(process.cwd(), 'supabase/functions/gdpr-export/index.ts'), 'utf8');
    expect(src).toMatch(/action === 'resend_link'/);
    expect(src).toMatch(/'gdpr-export-resend'/);
    expect(src).toMatch(/userId: user\.id/);
    // The link goes only in the email: the response carries no URL.
    expect(src).not.toMatch(/signedUrl|link:/);
  });

  it('the bucket is created private by a migration and no storage policy opens it', () => {
    const dir = join(process.cwd(), 'supabase/migrations');
    const sql = readFileSync(join(dir, '20261107000397_gdpr_exports_bucket.sql'), 'utf8');
    expect(sql).toMatch(new RegExp(`\\('${EXPORT_BUCKET}', '${EXPORT_BUCKET}', false,`));
    expect(sql).not.toMatch(/CREATE POLICY/i);
  });
});
