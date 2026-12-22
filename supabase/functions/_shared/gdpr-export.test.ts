import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildExportDocument,
  collectSections,
  ExportIncompleteError,
  exportDocumentChunks,
  exportDownloadStream,
  layoutSectionKeys,
  maskLoginAttempt,
  readAllRows,
  sectionCounts,
  SECTIONS,
  supabaseExportReader,
  startExportDownload,
  withAuditSource,
  writeExportDocument,
  type CollectedSections,
  type ExportReader,
  type ReadResult,
  type Row,
  type SectionSpec,
} from './gdpr-export.ts';
import { isClientReported } from '../../../src/lib/auditSource.ts';

/** Row columns per relation, from the generated types (as schema-references.test.ts does). */
function parseSchema(): Map<string, Set<string>> {
  const lines = readFileSync(join(process.cwd(), 'src/integrations/supabase/types.ts'), 'utf-8').split('\n');
  const schema = new Map<string, Set<string>>();
  let relation: string | null = null;
  let inRow = false;
  for (const line of lines) {
    if (/^ {4}Functions: \{$/.test(line)) break;
    const start = /^ {6}([a-z_0-9]+): \{$/.exec(line);
    if (start) {
      relation = start[1];
      inRow = false;
      continue;
    }
    if (relation && /^ {8}Row: \{$/.test(line)) {
      inRow = true;
      continue;
    }
    if (inRow) {
      if (/^ {8}\}/.test(line)) {
        inRow = false;
        continue;
      }
      const column = /^ {10}([a-z_0-9]+)\??:/.exec(line);
      if (column && relation) {
        if (!schema.has(relation)) schema.set(relation, new Set());
        schema.get(relation)!.add(column[1]);
      }
    }
  }
  return schema;
}

const SCHEMA = parseSchema();
const columnsOf = (spec: SectionSpec) =>
  spec.columns === '*' ? [...(SCHEMA.get(spec.table) ?? [])] : spec.columns.split(',').map((c) => c.trim());

/** A reader over in-memory tables, recording each page request. */
function fakeReader(
  tables: Record<string, Row[]>,
  fail: (spec: SectionSpec, from: number) => string | null = () => null
) {
  const calls: { table: string; from: number; to: number }[] = [];
  const reader: ExportReader = {
    page(spec, _userId, from, to) {
      calls.push({ table: spec.table, from, to });
      const message = fail(spec, from);
      const result: ReadResult<Row[]> = message
        ? { data: null, error: { message } }
        : { data: (tables[spec.table] ?? []).slice(from, to + 1), error: null };
      return Promise.resolve(result);
    },
    one(spec) {
      const message = fail(spec, 0);
      const result: ReadResult<Row> = message
        ? { data: null, error: { message } }
        : { data: tables[spec.table]?.[0] ?? null, error: null };
      return Promise.resolve(result);
    },
  };
  return { reader, calls };
}

const rowsOf = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ id: String(i) }));

describe('SECTIONS (US-269)', () => {
  it('names only tables and columns that exist', () => {
    const missing: string[] = [];
    for (const spec of SECTIONS) {
      const columns = SCHEMA.get(spec.table);
      if (!columns) {
        missing.push(spec.table);
        continue;
      }
      if (!columns.has(spec.ownerColumn)) missing.push(`${spec.table}.${spec.ownerColumn}`);
      // Paging orders by id.
      if (!spec.single && !columns.has('id')) missing.push(`${spec.table}.id`);
      if (spec.columns !== '*') {
        for (const c of columnsOf(spec)) if (!columns.has(c)) missing.push(`${spec.table}.${c}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('never hands back a secret', () => {
    const SECRETS = [
      'key_hash',
      'session_token_hash',
      'totp_secret',
      'backup_codes',
      'verification_token_hash',
      'invite_token_hash',
    ];
    const leaked = SECTIONS.flatMap((spec) =>
      columnsOf(spec).filter((c) => SECRETS.includes(c)).map((c) => `${spec.table}.${c}`)
    );
    expect(leaked).toEqual([]);
  });

  it('covers the agent data the old export left out', () => {
    const tables = SECTIONS.map((s) => s.table);
    for (const t of [
      'lead_activities',
      'custom_pages',
      'workflows',
      'notifications',
      'invoices',
      'user_subscriptions',
      'team_members',
      'api_keys',
      'analytics_events',
      'deals',
      'deal_stage_history',
      'appointments',
      'listing_private_prices',
    ]) {
      expect(tables).toContain(t);
    }
  });

  it('has unique keys', () => {
    const keys = SECTIONS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('supabaseExportReader (US-704)', () => {
  const answering = (error: { code: string; message: string }) => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      range: async () => ({ data: null, error }),
    };
    return supabaseExportReader({ from: () => chain } as never);
  };
  const spec = (key: string) => SECTIONS.find((s) => s.key === key)!;
  const missing = { code: 'PGRST205', message: 'Could not find the table' };

  it('exports deals and appointments as empty while the database has no such table', async () => {
    const reader = answering(missing);
    for (const key of ['deals', 'dealStageHistory', 'appointments', 'hiddenSalePrices']) {
      expect(await reader.page(spec(key), 'u', 0, 9)).toEqual({ data: [], error: null });
    }
  });

  it('still fails on any other error, and for any other table', async () => {
    expect((await answering({ code: '57014', message: 'timeout' }).page(spec('deals'), 'u', 0, 9)).error).toBeTruthy();
    expect((await answering(missing).page(spec('leads'), 'u', 0, 9)).error).toBeTruthy();
  });
});

describe('readAllRows', () => {
  const spec: SectionSpec = { key: 'leads', table: 'leads', columns: '*', ownerColumn: 'user_id' };

  it('pages past the 1,000-row cap instead of stopping at the first page', async () => {
    const { reader, calls } = fakeReader({ leads: rowsOf(2500) });
    const { rows, truncated } = await readAllRows(reader, spec, 'u', 1000);
    expect(rows).toHaveLength(2500);
    expect(truncated).toBe(false);
    expect(calls.map((c) => [c.from, c.to])).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
  });

  it('stops on an empty page when the count is an exact multiple', async () => {
    const { reader, calls } = fakeReader({ leads: rowsOf(2000) });
    const { rows } = await readAllRows(reader, spec, 'u', 1000);
    expect(rows).toHaveLength(2000);
    expect(calls).toHaveLength(3);
  });

  it('reports a section that reaches the ceiling as truncated', async () => {
    const { reader } = fakeReader({ leads: rowsOf(50) });
    const { rows, truncated } = await readAllRows(reader, spec, 'u', 10, 30);
    expect(rows).toHaveLength(30);
    expect(truncated).toBe(true);
  });

  it('throws when a later page fails rather than returning the first page', async () => {
    const { reader } = fakeReader({ leads: rowsOf(2500) }, (_s, from) => (from === 1000 ? 'timeout' : null));
    await expect(readAllRows(reader, spec, 'u', 1000)).rejects.toThrow('timeout');
  });
});

describe('collectSections', () => {
  const sections: SectionSpec[] = [
    { key: 'profile', table: 'profiles', columns: '*', ownerColumn: 'id', single: true },
    { key: 'settings', table: 'user_settings', columns: '*', ownerColumn: 'user_id', single: true },
    { key: 'listings', table: 'listings', columns: '*', ownerColumn: 'user_id' },
    { key: 'leads', table: 'leads', columns: '*', ownerColumn: 'user_id' },
    { key: 'loginAttempts', table: 'login_attempts', columns: 'id', ownerColumn: 'user_id' },
  ];

  it('returns every section, with a missing single row as null', async () => {
    const { reader } = fakeReader({ profiles: [{ id: 'u' }], listings: rowsOf(3), leads: rowsOf(1200) });
    const collected = await collectSections(reader, 'u', sections, 1000);
    expect(collected.singles).toEqual({ profile: { id: 'u' }, settings: null });
    expect(collected.rows.listings).toHaveLength(3);
    expect(collected.rows.leads).toHaveLength(1200);
    expect(collected.rows.loginAttempts).toEqual([]);
    expect(collected.truncated).toEqual([]);
    expect(sectionCounts(collected)).toEqual({
      profile: 1,
      settings: 0,
      listings: 3,
      leads: 1200,
      loginAttempts: 0,
    });
  });

  it('fails the whole export, naming each failed section, instead of exporting it as empty', async () => {
    const { reader } = fakeReader({ listings: rowsOf(3) }, (spec) =>
      spec.table === 'leads' || spec.table === 'user_settings' ? 'permission denied' : null
    );
    const error = await collectSections(reader, 'u', sections).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ExportIncompleteError);
    const incomplete = error as ExportIncompleteError;
    expect(incomplete.failed.map((f) => f.section)).toEqual(['settings', 'leads']);
    expect(incomplete.message).toContain('settings, leads');
    expect(incomplete.message).toContain('Nothing was downloaded');
  });

  it('lists truncated sections', async () => {
    const { reader } = fakeReader({ listings: rowsOf(40), leads: rowsOf(5) });
    const collected = await collectSections(reader, 'u', sections, 10, 20);
    expect(collected.truncated).toEqual(['listings']);
    expect(collected.rows.leads).toHaveLength(5);
  });
});

describe('maskLoginAttempt', () => {
  it('reports a fingerprint as present without returning it', () => {
    expect(maskLoginAttempt({ id: '1', device_fingerprint: 'abc' }).device_fingerprint).toBe('[PRESENT]');
    expect(maskLoginAttempt({ id: '2', device_fingerprint: null }).device_fingerprint).toBeNull();
  });
});

describe('the source of an audit entry (US-688)', () => {
  const DETAILS = [
    { client_reported: true, page: '/x' },
    { client_reported: false },
    { client_reported: 'true' },
    { records: 3 },
    null,
    undefined,
    'text',
    [{ client_reported: true }],
  ];

  it('says browser exactly where the dashboard says the browser reported it', () => {
    for (const details of DETAILS) {
      const row = { id: '1', action: 'login', details };
      const expected = isClientReported(details as Parameters<typeof isClientReported>[0]) ? 'browser' : 'server';
      expect(withAuditSource(row), JSON.stringify(details)).toEqual({ ...row, source: expected });
    }
    expect(withAuditSource({ details: DETAILS[0] }).source).toBe('browser');
  });

  it('is the only change to the exported file', async () => {
    const audit = [
      { id: 'a', action: 'login', details: { client_reported: true } },
      { id: 'b', action: 'gdpr_data_export', details: null },
    ];
    const now = new Date('2026-12-22T00:00:00Z');
    const { reader } = fakeReader({ audit_logs: audit, links: rowsOf(2) });
    const written = await writeExportDocument(reader, { id: 'u' }, async (v) => v, now);
    const text = written.chunks.join('');
    expect(JSON.parse(text).security.auditLogs.map((r: Row) => [r.id, r.source])).toEqual([
      ['a', 'browser'],
      ['b', 'server'],
    ]);
    const { reader: bare } = fakeReader({ links: rowsOf(2) });
    const without = JSON.parse((await writeExportDocument(bare, { id: 'u' }, async (v) => v, now)).chunks.join(''));
    const parsed = JSON.parse(text);
    parsed.security.auditLogs = [];
    parsed.meta.counts.auditLogs = 0;
    expect(parsed).toEqual(without);
  });
});

describe('writeExportDocument (US-576)', () => {
  const NOW = new Date('2026-11-08T09:00:00.000Z');
  const subject = { id: 'u', email: 'ann@example.com', created_at: '2026-01-01T00:00:00Z', last_sign_in_at: null };
  const decrypt = async (v: string | null) => (v ? v.replace('enc:', 'plain:') : v);

  /** A row for every section, with nesting and characters JSON has to escape. */
  const tables = (): Record<string, Row[]> => {
    const t: Record<string, Row[]> = {};
    for (const spec of SECTIONS) t[spec.table] = spec.single ? [{ id: `${spec.key}-1` }] : rowsOf(3);
    t.profiles = [{ id: 'u', bio: 'Line one\nline "two"', specialties: ['luxury', { nested: [1, null] }] }];
    t.user_settings = [];
    t.leads = Array.from({ length: 25 }, (_, i) => ({
      id: String(i),
      name: `Lead ${i}`,
      encrypted_email: `enc:${i}@example.com`,
      encrypted_phone: i % 2 ? null : `enc:555-${i}`,
      form_data: { answers: [{ q: 'Budget?', a: '$1M\t+' }] },
    }));
    t.contacts = [];
    t.login_attempts = [
      { id: 'a1', device_fingerprint: 'fp' },
      { id: 'a2', device_fingerprint: null },
    ];
    t.notifications = rowsOf(12);
    return t;
  };

  /** CollectedSections as collectSections returns them, built directly so key order is fixed. */
  const collectedFrom = (t: Record<string, Row[]>, maxRows = Infinity): CollectedSections => {
    const collected: CollectedSections = { rows: {}, singles: {}, truncated: [] };
    for (const spec of SECTIONS.filter((s) => !s.single)) {
      const all = t[spec.table] ?? [];
      collected.rows[spec.key] = all.slice(0, maxRows);
      if (all.length >= maxRows) collected.truncated.push(spec.key);
    }
    for (const spec of SECTIONS.filter((s) => s.single)) collected.singles[spec.key] = t[spec.table]?.[0] ?? null;
    collected.truncated.sort();
    return collected;
  };

  it('writes exactly the bytes of the in-memory document, pretty-printed', async () => {
    const t = tables();
    const { reader } = fakeReader(t);
    const written = await writeExportDocument(reader, subject, decrypt, NOW, 10);
    const expected = await buildExportDocument(subject, collectedFrom(t), decrypt, NOW);
    expect(written.chunks.join('')).toBe(JSON.stringify(expected, null, 2));
    expect(written.counts).toEqual(sectionCounts(collectedFrom(t)));

    const doc = JSON.parse(written.chunks.join(''));
    expect(doc.leads[0]).toMatchObject({ email: 'plain:0@example.com', phone: 'plain:555-0' });
    expect(doc.leads[0]).not.toHaveProperty('encrypted_email');
    expect(doc.security.loginAttempts[0].device_fingerprint).toBe('[PRESENT]');
  });

  it('matches the in-memory document for truncated sections too', async () => {
    const t = tables();
    const { reader } = fakeReader(t);
    const written = await writeExportDocument(reader, subject, decrypt, NOW, 4, 10);
    const expected = await buildExportDocument(subject, collectedFrom(t, 10), decrypt, NOW);
    expect(written.chunks.join('')).toBe(JSON.stringify(expected, null, 2));
    expect(written.truncated).toEqual(['leads', 'notifications']);
  });

  it('reads one page at a time, never two sections at once', async () => {
    const base = fakeReader(tables()).reader;
    let inFlight = 0;
    let peak = 0;
    const track = <T,>(read: () => PromiseLike<T>): Promise<T> => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      return new Promise<T>((resolve) => setTimeout(() => resolve(read()), 0)).finally(() => {
        inFlight -= 1;
      });
    };
    const reader: ExportReader = {
      page: (spec, userId, from, to) => track(() => base.page(spec, userId, from, to)),
      one: (spec, userId) => track(() => base.one(spec, userId)),
    };
    await writeExportDocument(reader, subject, decrypt, NOW, 10);
    expect(peak).toBe(1);
  });

  it('fails, naming every section it could not read, instead of writing a partial document', async () => {
    const { reader } = fakeReader(tables(), (spec, from) =>
      (spec.table === 'leads' && from === 10) || spec.table === 'user_settings' ? 'timeout' : null
    );
    const error = await writeExportDocument(reader, subject, decrypt, NOW, 10).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ExportIncompleteError);
    expect((error as ExportIncompleteError).failed.map((f) => f.section)).toEqual(['settings', 'leads']);
  });

  it('writes every section exactly once', () => {
    const keys = layoutSectionKeys();
    expect([...keys].sort()).toEqual(SECTIONS.map((s) => s.key).sort());
    expect(new Set(keys).size).toBe(keys.length);
  });

  describe('the streamed GET download (US-584)', () => {
    const drain = async (stream: ReadableStream<Uint8Array>) => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let text = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return text;
        text += decoder.decode(value, { stream: true });
      }
    };

    it('with failFast, stops at the first failed section and never writes the closing brace', async () => {
      const { reader, calls } = fakeReader(tables(), (spec, from) =>
        spec.table === 'leads' && from === 10 ? 'timeout' : null
      );
      const seen: string[] = [];
      const it = exportDocumentChunks(reader, subject, decrypt, { now: NOW, pageSize: 10, failFast: true });
      const error = await (async () => {
        for (;;) {
          const step = await it.next();
          if (step.done) return null;
          seen.push(step.value);
        }
      })().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ExportIncompleteError);
      expect((error as ExportIncompleteError).failed.map((f) => f.section)).toEqual(['leads']);
      // Nothing after leads was read, and what was produced does not parse.
      expect(calls.some((c) => c.table === 'lead_activities')).toBe(false);
      expect(() => JSON.parse(seen.join(''))).toThrow();
      expect(seen.join('')).not.toMatch(/"meta"/);
    });

    it('without failFast, never yields the closing brace of a failed document either', async () => {
      const { reader } = fakeReader(tables(), (spec) => (spec.table === 'gdpr_data_requests' ? 'timeout' : null));
      const seen: string[] = [];
      const it = exportDocumentChunks(reader, subject, decrypt, { now: NOW, pageSize: 10 });
      const error = await (async () => {
        for (;;) {
          const step = await it.next();
          if (step.done) return null;
          seen.push(step.value);
        }
      })().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ExportIncompleteError);
      expect(() => JSON.parse(seen.join(''))).toThrow();
    });

    it('a document smaller than the buffer is answered whole, byte-identical to the in-memory one', async () => {
      const t = tables();
      const start = await startExportDownload(
        exportDocumentChunks(fakeReader(t).reader, subject, decrypt, { now: NOW, pageSize: 10, failFast: true })
      );
      expect(start.kind).toBe('complete');
      if (start.kind !== 'complete') return;
      const expected = await buildExportDocument(subject, collectedFrom(t), decrypt, NOW);
      expect(start.body).toBe(JSON.stringify(expected, null, 2));
      expect(start.summary.counts).toEqual(sectionCounts(collectedFrom(t)));
    });

    it('a failure before anything is sent is reported, so the function can still answer 503', async () => {
      const { reader } = fakeReader(tables(), (spec) => (spec.table === 'contacts' ? 'timeout' : null));
      const start = await startExportDownload(
        exportDocumentChunks(reader, subject, decrypt, { now: NOW, pageSize: 10, failFast: true })
      );
      expect(start.kind).toBe('failed');
      if (start.kind === 'failed') expect(start.error.failed.map((f) => f.section)).toEqual(['contacts']);
    });

    it('a larger document is streamed and arrives byte-identical', async () => {
      const t = tables();
      const start = await startExportDownload(
        exportDocumentChunks(fakeReader(t).reader, subject, decrypt, { now: NOW, pageSize: 10, failFast: true }),
        200
      );
      expect(start.kind).toBe('streaming');
      if (start.kind !== 'streaming') return;
      expect(start.head.length).toBeGreaterThanOrEqual(200);
      const outcomes: unknown[] = [];
      const text = await drain(exportDownloadStream(start.head, start.rest, (o) => void outcomes.push(o)));
      const expected = await buildExportDocument(subject, collectedFrom(t), decrypt, NOW);
      expect(text).toBe(JSON.stringify(expected, null, 2));
      expect(outcomes).toEqual([{ ok: true, summary: { counts: sectionCounts(collectedFrom(t)), truncated: [] } }]);
    });

    it('a section failing after streaming began errors the body instead of ending it as if complete', async () => {
      const { reader } = fakeReader(tables(), (spec) => (spec.table === 'audit_logs' ? 'timeout' : null));
      const start = await startExportDownload(
        exportDocumentChunks(reader, subject, decrypt, { now: NOW, pageSize: 10, failFast: true }),
        200
      );
      expect(start.kind).toBe('streaming');
      if (start.kind !== 'streaming') return;
      const outcomes: { ok: boolean; error?: unknown }[] = [];
      const error = await drain(exportDownloadStream(start.head, start.rest, (o) => void outcomes.push(o))).catch(
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(ExportIncompleteError);
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0].ok).toBe(false);
      expect((outcomes[0].error as ExportIncompleteError).failed.map((f) => f.section)).toEqual(['auditLogs']);
    });

    it('holds one chunk at a time once streaming: the database is read only as the body is consumed', async () => {
      const { reader, calls } = fakeReader(tables());
      const start = await startExportDownload(
        exportDocumentChunks(reader, subject, decrypt, { now: NOW, pageSize: 10, failFast: true }),
        200
      );
      if (start.kind !== 'streaming') throw new Error('expected a streamed download');
      const readsAtStart = calls.length;
      const body = exportDownloadStream(start.head, start.rest, () => undefined).getReader();
      await body.read(); // the held head
      expect(calls.length).toBe(readsAtStart);
      await body.cancel();
      // Cancelling stops the reads.
      expect(calls.length).toBeLessThanOrEqual(readsAtStart + 1);
    });

    it('a consumer cancelling a streamed body is reported, so the partial release is audited', async () => {
      const start = await startExportDownload(
        exportDocumentChunks(fakeReader(tables()).reader, subject, decrypt, { now: NOW, pageSize: 10, failFast: true }),
        200
      );
      if (start.kind !== 'streaming') throw new Error('expected a streamed download');
      const outcomes: unknown[] = [];
      const body = exportDownloadStream(start.head, start.rest, (o) => void outcomes.push(o)).getReader();
      await body.read(); // the held head
      await body.read(); // one more page
      await body.cancel('client timeout');
      expect(outcomes).toEqual([{ ok: false, cancelled: true, reason: 'client timeout' }]);
    });

    it('a cancelled body is reported once even if onDone throws', async () => {
      const start = await startExportDownload(
        exportDocumentChunks(fakeReader(tables()).reader, subject, decrypt, { now: NOW, pageSize: 10, failFast: true }),
        200
      );
      if (start.kind !== 'streaming') throw new Error('expected a streamed download');
      let calls = 0;
      const body = exportDownloadStream(start.head, start.rest, () => {
        calls += 1;
        throw new Error('audit down');
      }).getReader();
      await body.read();
      await expect(body.cancel()).resolves.toBeUndefined();
      expect(calls).toBe(1);
    });
  });
});

describe('a table newer than the database (US-701)', () => {
  const readerAnswering = (error: { code: string; message: string }) =>
    supabaseExportReader({
      from: () => ({ select: () => ({ eq: () => ({ order: () => ({ range: async () => ({ data: null, error }) }) }) }) }),
    } as unknown as Parameters<typeof supabaseExportReader>[0]);
  const spec = (table: string) => SECTIONS.find((s) => s.table === table)!;
  const gone = { code: 'PGRST205', message: 'not in the schema cache' };

  it('exports as empty, so a lagging database does not cost the agent their export', async () => {
    expect(await readerAnswering(gone).page(spec('activation_events'), 'u', 0, 9)).toEqual({ data: [], error: null });
  });

  it('still fails for any other error, and for every other table', async () => {
    const denied = { code: '42501', message: 'permission denied' };
    expect((await readerAnswering(denied).page(spec('activation_events'), 'u', 0, 9)).error).toEqual(denied);
    expect((await readerAnswering(gone).page(spec('leads'), 'u', 0, 9)).error).toEqual(gone);
  });
});

describe('sections whose table may not exist yet (US-703)', () => {
  const reader = (code: string) => {
    const query: Record<string, unknown> = {};
    const answer = Promise.resolve({ data: null, error: { code, message: 'no' } });
    for (const step of ['select', 'eq', 'order']) query[step] = () => query;
    query.range = query.maybeSingle = () => answer;
    return supabaseExportReader({ from: () => query } as never);
  };
  const spec = (key: string) => SECTIONS.find((s) => s.key === key)!;

  it('read a missing table as empty, and only there', async () => {
    for (const code of ['PGRST205', '42P01']) {
      expect(await reader(code).page(spec('clientEmailSends'), 'u', 0, 9)).toEqual({ data: [], error: null });
      expect(await reader(code).one(spec('clientEmailSettings'), 'u')).toEqual({ data: null, error: null });
      expect((await reader(code).page(spec('leads'), 'u', 0, 9)).error).toBeTruthy();
    }
    expect((await reader('57014').page(spec('clientEmailSends'), 'u', 0, 9)).error).toBeTruthy();
  });

  it('never hand out the keyed address hashes', () => {
    for (const s of SECTIONS.filter((s) => s.table.startsWith('client_email_'))) {
      expect(s.columns).not.toContain('hash');
      if (s.key !== 'clientEmailSettings') expect(s.columns).not.toBe('*');
    }
  });
});
