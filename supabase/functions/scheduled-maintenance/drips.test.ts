/** US-126: the free tools' follow-up emails go out on time, once, and never late. */
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import type { EmailOptions } from '../_shared/email.ts';
import { DRIPS, type DripList } from '../_shared/free-tool-drip.ts';
import { supabaseDripStore } from './drip-store.ts';
import {
  dripReadiness,
  MAX_FAILURES_IN_A_ROW,
  MAX_PER_RUN,
  previewDrips,
  sendDrips,
  type DripCapture,
  type DripStore,
} from './drips.ts';

/** 18:17 UTC: daytime across the US. */
const NOW = new Date('2026-12-22T18:17:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const before = (days: number, from = NOW) => new Date(from.getTime() - days * DAY).toISOString();

interface Row extends DripCapture {
  list: DripList;
  sent: Record<number, string>;
}

/** Tables in memory; `claim` is the one UPDATE the database would do. */
class Tables implements DripStore {
  rows: Row[] = [];
  mail: { to: string; list: DripList; number: number; at: string }[] = [];
  suppressed = new Set<string>();
  sendResult: () => { ok: boolean; error?: string } = () => ({ ok: true });
  clock = NOW;

  /** Someone who used a tool `days` ago and got its first email then. */
  add(list: DripList, days: number, email = `p${this.rows.length}@x.test`, first = true): Row {
    const created = before(days, this.clock);
    const row: Row = {
      list, email, created_at: created, completed: false,
      id: `${String(this.rows.length).padStart(8, '0')}-0000-4000-8000-000000000000`,
      sent: first ? { [DRIPS[list].firstEmail]: created } : {},
    };
    this.rows.push(row);
    return row;
  }
  find = (list: DripList, id: string) => this.rows.find((r) => r.list === list && r.id === id)!;

  async listCaptures(list: DripList, since: string, after: string | null, limit: number) {
    return this.rows
      .filter((r) => r.list === list && r.created_at > since && (!after || r.id > after))
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, limit);
  }
  async listSent(list: DripList, ids: string[]) {
    return ids.flatMap((captureId) =>
      Object.entries(this.find(list, captureId).sent).map(([n, sentAt]) => ({ captureId, number: Number(n), sentAt }))
    );
  }
  async mayEmail(email: string) {
    return !this.suppressed.has(email);
  }
  async prepare(list: DripList, number: number, _id: string, email: string): Promise<EmailOptions> {
    return { to: email, subject: `${list}:${number}`, body: '' };
  }
  async claim(list: DripList, id: string, number: number) {
    const row = this.find(list, id);
    if (row.sent[number]) return 'taken' as const;
    row.sent[number] = this.clock.toISOString();
    return 'claimed' as const;
  }
  async send(email: EmailOptions) {
    const result = this.sendResult();
    const [list, number] = email.subject.split(':');
    if (result.ok) {
      this.mail.push({ to: email.to, list: list as DripList, number: Number(number), at: this.clock.toISOString() });
    }
    return result;
  }
  async finish(list: DripList, id: string) {
    this.find(list, id).completed = true;
  }
  async run(at = NOW) {
    this.clock = at;
    return await sendDrips(this, { now: at });
  }
  /** Every hour for `days` days. */
  async runFor(days: number) {
    for (let h = 0; h < days * 24; h++) await this.run(new Date(NOW.getTime() + h * HOUR));
  }
}

describe('sendDrips', () => {
  it.each([
    ['bio', [2, 3, 4, 5, 6, 7]],
    ['listing', [1, 2, 3, 5, 6, 7]],
  ] as const)('sends all of the %s series, a day apart, then ends it', async (list, numbers) => {
    const db = new Tables();
    const row = db.add(list, 1);
    await db.runFor(12);
    expect(db.mail.map((m) => m.number)).toEqual(numbers);
    const gaps = db.mail.slice(1).map((m, i) => new Date(m.at).getTime() - new Date(db.mail[i].at).getTime());
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(20 * HOUR);
    expect(row.completed).toBe(true);
  });

  it('sends nothing on the first day', async () => {
    const db = new Tables();
    db.add('bio', 0.9);
    expect((await db.run()).due).toBe(0);
  });

  it('the first run emails nobody who used a tool more than three days ago, then or later', async () => {
    const db = new Tables();
    for (const days of [3, 5, 13, 40, 600]) {
      db.add('bio', days);
      db.add('listing', days);
    }
    await db.runFor(3);
    expect(db.mail).toEqual([]);
  });

  it('a late start catches up one a day, with no burst', async () => {
    const db = new Tables();
    db.add('bio', 2.9);
    for (let i = 0; i < 5; i++) await db.run();
    expect(db.mail.map((m) => m.number)).toEqual([2]);
    await db.run(new Date(NOW.getTime() + DAY));
    expect(db.mail.map((m) => m.number)).toEqual([2, 3]);
  });

  it('stops where it is when the capture is two weeks old', async () => {
    const db = new Tables();
    const row = db.add('bio', 14);
    row.sent[2] = before(13);
    expect((await db.run()).due).toBe(0);
  });

  it('two runs at once send one email', async () => {
    const db = new Tables();
    db.add('listing', 1);
    await Promise.all([db.run(), db.run()]);
    expect(db.mail).toHaveLength(1);
  });

  it('needs the first email to have gone out: a capture row alone is anybody\'s to write', async () => {
    const db = new Tables();
    db.add('bio', 1, 'victim@x.test', false);
    db.add('listing', 1, 'victim@x.test', false);
    await db.runFor(3);
    expect(db.mail).toEqual([]);
  });

  it('gives one address one series, whichever tools it used and however often', async () => {
    const db = new Tables();
    db.add('bio', 2, 'Dana@x.test');
    db.add('listing', 1.5, 'dana@x.test ');
    db.add('bio', 1, 'dana@x.test');
    await db.runFor(11);
    expect(db.mail.map((m) => m.list)).toEqual(Array(6).fill('bio'));
    expect(db.mail.map((m) => m.number)).toEqual([2, 3, 4, 5, 6, 7]);
  });

  it('sends nothing to someone who opted out, and ends their series', async () => {
    const db = new Tables();
    const row = db.add('bio', 1, 'gone@x.test');
    db.suppressed.add('gone@x.test');
    expect(await db.run()).toMatchObject({ sent: 0, optedOut: 1 });
    expect(row.completed).toBe(true);
    expect((await db.run()).due).toBe(0);
  });

  it('does not send when it cannot tell whether they opted out', async () => {
    const db = new Tables();
    const row = db.add('bio', 1);
    db.mayEmail = () => Promise.reject(new Error('email_suppressions lookup failed'));
    const report = await db.run();
    expect(report.errors).toHaveLength(1);
    expect(row.sent[2]).toBeUndefined();
    expect(db.mail).toEqual([]);
  });

  it('waits for the US daytime', async () => {
    const db = new Tables();
    db.add('bio', 1);
    expect(await db.run(new Date('2026-12-23T06:17:00Z'))).toMatchObject({ sent: 0, waitingForDaytime: 1 });
    expect(await db.run(new Date('2026-12-23T17:17:00Z'))).toMatchObject({ sent: 1 });
  });

  it('caps a run and leaves the rest, oldest first', async () => {
    const db = new Tables();
    for (let i = 0; i < MAX_PER_RUN + 5; i++) db.add('listing', 1 + i / 1000);
    expect(await db.run()).toMatchObject({ sent: MAX_PER_RUN, leftForNextRun: 5 });
    expect(await db.run(new Date(NOW.getTime() + HOUR))).toMatchObject({ sent: 5 });
    expect(db.mail[0].to).toBe(`p${MAX_PER_RUN + 4}@x.test`);
  });

  it('never repeats an email whose send failed, and stops when the provider is down', async () => {
    const db = new Tables();
    for (let i = 0; i < 6; i++) db.add('bio', 1);
    db.sendResult = () => ({ ok: false, error: 'Resend returned 500' });
    const report = await db.run();
    expect(report.errors).toHaveLength(MAX_FAILURES_IN_A_ROW);
    expect(report.leftForNextRun).toBe(6 - MAX_FAILURES_IN_A_ROW);
    db.sendResult = () => ({ ok: true });
    await db.run();
    expect(db.mail).toHaveLength(6 - MAX_FAILURES_IN_A_ROW);
  });
});

describe('dripReadiness', () => {
  it('is off, without a fault, until there is a postal address', () => {
    expect(dripReadiness({ address: undefined, secret: 'k', resendKey: 'r' })).toMatchObject({ ready: false, switchedOff: true });
    expect(dripReadiness({ address: 'PO Box 1', secret: undefined, resendKey: 'r' })).toEqual({
      ready: false, switchedOff: false, reason: 'PII_ENCRYPTION_KEY not set',
    });
    expect(dripReadiness({ address: 'PO Box 1', secret: 'k', resendKey: 'r' }).ready).toBe(true);
  });

  it('is what the job asks before it builds anything that sends', () => {
    const src = readFileSync('supabase/functions/scheduled-maintenance/index.ts', 'utf8');
    const task = src.slice(src.indexOf("run('free_tool_emails'"));
    expect(task.indexOf('if (!drips.ready)')).toBeGreaterThan(-1);
    expect(task.indexOf('if (!drips.ready)')).toBeLessThan(task.indexOf('supabaseDripStore('));
  });
});

describe('previewDrips', () => {
  const ready = dripReadiness({ address: 'PO Box 1', secret: 'k', resendKey: 'r' });

  it('says how many are due and sends none', async () => {
    const db = new Tables();
    db.add('bio', 1);
    db.add('listing', 2);
    db.add('listing', 9);
    const preview = await previewDrips(db, { now: NOW, readiness: ready });
    expect(preview).toMatchObject({ counts: { drips_due: 2, drips_now: 2, recent_captures: 3 }, errors: [] });
    expect(preview.detail).toMatch(/^2 free-tool follow-up emails are due; a run now would send up to 2\./);
    expect(db.mail).toEqual([]);
  });

  it('says nothing would go while no address is set', async () => {
    const db = new Tables();
    db.add('bio', 1);
    const readiness = dripReadiness({ address: undefined, secret: 'k', resendKey: 'r' });
    const preview = await previewDrips(db, { now: NOW, readiness });
    expect(preview.detail).toMatch(/^1 free-tool follow-up email is due; nothing would go, because COMPANY_POSTAL_ADDRESS is not set/);
    expect(preview.errors).toEqual([]);
  });
});

describe('the store', () => {
  const CAPTURE = '3f2b6c1e-9a4d-4e8b-8c2f-1a2b3c4d5e6f';
  const over = (answer: (url: URL) => unknown, send = vi.fn(async () => ({ ok: true }))) => {
    const requests: { method: string; url: URL; body: unknown }[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      requests.push({ method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify(answer(url)), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const db = createClient('http://db.test', 'k', { global: { fetch: fetchImpl } });
    const store = supabaseDripStore(
      db as unknown as Parameters<typeof supabaseDripStore>[0],
      { siteUrl: 'https://agentbio.net', functionsUrl: 'https://f.test', secret: 's', address: 'PO Box 1, Des Moines IA' },
      send
    );
    return { store, requests };
  };

  it('claims with one update that matches only an unsent row', async () => {
    const { store, requests } = over(() => [{ id: 'a' }]);
    expect(await store.claim('listing', CAPTURE, 5, 'Subject')).toBe('claimed');
    const [{ method, url, body }] = requests;
    expect(method).toBe('PATCH');
    expect(url.pathname).toBe('/rest/v1/listing_email_sequences');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      email_capture_id: `eq.${CAPTURE}`, sequence_number: 'eq.5', sent_at: 'is.null',
    });
    expect(body).toMatchObject({ email_subject: 'Subject', sent_at: expect.any(String) });
  });

  it('is told when another run took it', async () => {
    expect(await over(() => []).store.claim('bio', CAPTURE, 2, 's')).toBe('taken');
  });

  it('writes an email with the reason, a working unsubscribe link and the postal address in both parts', async () => {
    const { store } = over(() => ({ first_name: 'Dana', market: 'Austin', instagram_bio_analyses: { overall_score: 61 } }));
    for (const [list, number] of [['bio', 2], ['listing', 1]] as const) {
      const email = await store.prepare(list, number, CAPTURE, 'dana@x.test');
      expect(email).toMatchObject({ to: 'dana@x.test', replyTo: 'support@agentbio.net' });
      for (const part of [email.body, email.html!]) {
        expect(part).toMatch(/because you used AgentBio/);
        expect(part).toContain(`/unsubscribe?l=${list}&`.replace('&', part === email.html ? '&amp;' : '&'));
        expect(part).toContain('AgentBio, PO Box 1, Des Moines IA');
      }
      expect(email.headers?.['List-Unsubscribe']).toContain(`email-unsubscribe?l=${list}&c=${CAPTURE}`);
      expect(email.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    }
  });
});

describe('the first email', () => {
  it.each(['listing', 'bio'] as const)('%s is recorded, by the server, only after it went', (list) => {
    const name = list === 'bio' ? 'send-bio-analyzer-email' : 'send-listing-generator-email';
    const src = readFileSync(`supabase/functions/${name}/index.ts`, 'utf8');
    const record = src.indexOf(`.from('${DRIPS[list].sequences}')`);
    expect(record).toBeGreaterThan(src.indexOf('if (!sent.ok)'));
    expect(src.slice(record, record + 300)).toMatch(
      list === 'bio' ? /sequence_number: 1,/ : /sequence_number: DRIPS\.listing\.firstEmail/
    );
  });
});
