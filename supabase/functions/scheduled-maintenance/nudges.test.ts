/**
 * US-702: at most two setup emails per agent, each at most once.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import {
  isDaytime,
  MAX_PER_RUN,
  nudgeReadiness,
  PAGE_SIZE,
  sendNudges,
  type ClaimedNudge,
  type NudgeMessage,
  type NudgeProfile,
  type NudgeStore,
} from './nudges.ts';
import { supabaseNudgeStore } from './nudge-store.ts';
import { emailLookupHash } from '../_shared/spam-guard.ts';
import * as widget from '../../../src/lib/profileCompletion';
import * as shared from '../_shared/profile-completion.ts';

/** 18:00 UTC: daytime for an agent with no zone. */
const NOW = new Date('2026-12-21T18:00:00Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const later = (days: number) => new Date(NOW.getTime() + days * DAY);

interface Agent {
  days: number;
  profile?: Partial<NudgeProfile>;
  leaving?: boolean;
  counts?: { listings: number; testimonials: number; links: number };
  /** null = suppressed, unconfirmed or no address. */
  email?: string | null;
}

const FINISHED: Partial<NudgeProfile> = {
  avatar_url: 'a.png', bio: 'x'.repeat(60), phone: '1', theme: 'default', brokerage_logo: 'l.png',
  service_cities: ['Austin'], is_published: true,
};

/** A database that behaves: claims are unique, as the table's constraint makes them. */
function world(agents: Record<string, Agent>) {
  const nudges: (ClaimedNudge & { step: string; sent?: boolean })[] = [];
  const sent: NudgeMessage[] = [];
  let clock = NOW;
  const store: NudgeStore = {
    async listSignups(from, to, afterId, limit) {
      return Object.entries(agents)
        .map(([id, a]) => ({ id, user_id: id, occurred_at: at(a.days) }))
        .filter((s) => s.occurred_at > from && s.occurred_at <= to && (!afterId || s.id > afterId))
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, limit);
    },
    listNudges: async (ids) => nudges.filter((n) => ids.includes(n.user_id)).map((n) => ({ ...n })),
    listProfiles: async (ids) =>
      ids.map((id) => ({
        id, full_name: id, notification_preferences: null, timezone: null, avatar_url: null, bio: null, phone: null,
        email_display: null, theme: 'default', brokerage_logo: null, service_cities: null, service_zip_codes: null,
        is_published: true, setup_tips_agreed_at: at(agents[id].days), ...agents[id].profile,
      })),
    listPendingDeletions: async (ids) => new Set(ids.filter((id) => agents[id].leaving)),
    countContent: async (id) => agents[id].counts ?? { listings: 0, testimonials: 0, links: 0, clients: 0, linkCopied: false },
    reachableEmail: async (id) => (agents[id].email === undefined ? `${id}@x.test` : agents[id].email!),
    async claim(user_id, nudge, step) {
      if (nudges.some((n) => n.user_id === user_id && n.nudge === nudge)) return 'duplicate';
      nudges.push({ user_id, nudge, step, claimed_at: clock.toISOString() });
      return 'claimed';
    },
    async send(message) {
      sent.push(message);
      return { ok: true };
    },
    async markSent(user_id, nudge) {
      nudges.find((n) => n.user_id === user_id && n.nudge === nudge)!.sent = true;
    },
  };
  const run = (now = NOW) => {
    clock = now;
    return sendNudges(store, { now });
  };
  return { store, nudges, sent, run };
}

describe('who is nudged, and when', () => {
  it('sends the first from day 3 and the second from day 7, and never a third', async () => {
    const w = world({ dana: { days: 0 } });
    const days: number[] = [];
    for (let hour = 0; hour < 24 * 30; hour++) {
      const before = w.sent.length;
      await w.run(new Date(NOW.getTime() + hour * 3_600_000));
      if (w.sent.length > before) days.push(hour / 24);
    }
    expect(days).toEqual([3, 7]);
    expect(w.sent.map((m) => m.nudge)).toEqual([1, 2]);
    expect(w.nudges.every((n) => n.sent)).toBe(true);
  });

  it('never nudges an agent who signed up 14 or more days ago', async () => {
    const w = world({ old: { days: 14 }, older: { days: 400 }, justInside: { days: 13.9 }, tooNew: { days: 2.9 } });
    await w.run();
    expect(w.sent.map((m) => m.userId)).toEqual(['justInside']);
  });

  it('waits three days between the two, however late the first was', async () => {
    const w = world({ dana: { days: 5.9 } });
    await w.run();
    await w.run(later(1.5));
    expect(w.sent).toHaveLength(1);
    await w.run(later(3));
    expect(w.sent).toHaveLength(2);
  });

  it('leaves out the finished, the opted out, the leaving and the unreachable', async () => {
    const w = world({
      finished: { days: 4, profile: FINISHED, counts: { listings: 1, testimonials: 1, links: 1, clients: 1, linkCopied: true } },
      off: { days: 4, profile: { notification_preferences: { setup_tips: 'off' } } },
      leaving: { days: 4, leaving: true },
      suppressed: { days: 4, email: null },
    });
    expect(await w.run()).toMatchObject({ first: 0, finished: 1, optedOut: 3, errors: [] });
    expect(w.nudges).toEqual([]);
  });

  it('emails nobody who did not agree, or whose agreement cannot be read (US-745)', async () => {
    const w = world({
      ticked: { days: 4 },
      unticked: { days: 4, profile: { setup_tips_agreed_at: null } },
      // As before US-745: "on" in Settings was the default, not an answer.
      onByDefault: { days: 4, profile: { setup_tips_agreed_at: null, notification_preferences: { setup_tips: 'on' } } },
      noColumn: { days: 4, profile: { setup_tips_agreed_at: undefined } },
    });
    expect(await w.run()).toMatchObject({ first: 1, notAgreed: 3, optedOut: 0, errors: [] });
    expect(w.sent.map((m) => m.userId)).toEqual(['ticked']);
  });

  it("holds an email through the agent's night and sends it in the morning", async () => {
    // 18:00 UTC is 03:00 in Tokyo.
    const w = world({ yuki: { days: 4, profile: { timezone: 'Asia/Tokyo' } } });
    expect(await w.run()).toMatchObject({ first: 0, waitingForDaytime: 1 });
    expect(w.nudges).toEqual([]);
    await w.run(new Date('2026-12-21T22:00:00Z')); // 07:00
    expect(w.sent).toHaveLength(1);
  });

  it('without a zone, sends only while it is day across the United States', () => {
    const hours = Array.from({ length: 24 }, (_, h) => h).filter((h) =>
      isDaytime(new Date(Date.UTC(2026, 11, 21, h, 59)), null)
    );
    expect(hours).toEqual([17, 18, 19, 20, 21, 22]);
  });
});

describe('which step it names', () => {
  it('is the one the dashboard widget would show', async () => {
    // The very same functions, not a copy that agrees today.
    expect(widget.nextCompletionStep).toBe(shared.nextCompletionStep);
    expect(widget.buildCompletionSteps).toBe(shared.buildCompletionSteps);
    const w = world({
      a: { days: 4 },
      b: { days: 4, profile: { avatar_url: 'a.png', bio: 'x'.repeat(60), phone: '1' } },
      c: { days: 4, profile: { avatar_url: 'a.png', bio: 'x'.repeat(60), phone: '1', is_published: false } },
    });
    await w.run();
    expect(w.sent.map((m) => m.step.id)).toEqual(['avatar', 'listings', 'publish']);
  });
});

describe('exactly once', () => {
  it('two overlapping runs send one email', async () => {
    const w = world({ dana: { days: 4 }, eli: { days: 8 } });
    await Promise.all([w.run(), w.run(), w.run()]);
    expect(w.sent.map((m) => m.userId).sort()).toEqual(['dana', 'eli']);
  });

  it('claims before it sends', async () => {
    const w = world({ dana: { days: 4 } });
    w.store.send = async () => {
      expect(w.nudges).toHaveLength(1);
      return { ok: true };
    };
    expect(await w.run()).toMatchObject({ first: 1, errors: [] });
  });

  it('sends nothing when the claim fails', async () => {
    const w = world({ dana: { days: 4 } });
    w.store.claim = () => Promise.reject(new Error('relation does not exist'));
    expect((await w.run()).errors).toHaveLength(1);
    expect(w.sent).toEqual([]);
  });

  it.each([
    ['reports failure', () => Promise.resolve({ ok: false, error: 'timeout' })],
    ['throws', () => Promise.reject(new Error('timeout'))],
  ])('does not retry a send that %s, and says so', async (_how, send) => {
    const w = world({ dana: { days: 4 } });
    const good = w.store.send;
    w.store.send = send;
    expect(await w.run()).toMatchObject({ first: 0, errors: [expect.stringMatching(/timeout \(not retried\)/)] });
    w.store.send = good;
    await w.run(later(1));
    expect(w.sent).toEqual([]);
    // The second nudge is separate and still goes.
    await w.run(later(4));
    expect(w.sent.map((m) => m.nudge)).toEqual([2]);
  });

  it('stops after three failures in a row, leaving the rest unclaimed', async () => {
    const w = world(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`a${i}`, { days: 4 }])));
    w.store.send = () => Promise.resolve({ ok: false, error: 'down' });
    expect(await w.run()).toMatchObject({ leftForNextRun: 7 });
    expect(w.nudges).toHaveLength(3);
  });

  it('reads every page and leaves what is over the limit for the next run', async () => {
    const count = PAGE_SIZE + 10;
    const w = world(
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`a${String(i).padStart(4, '0')}`, { days: 4 }]))
    );
    expect(await w.run()).toMatchObject({ recentSignups: count, first: MAX_PER_RUN, leftForNextRun: count - MAX_PER_RUN });
    await w.run();
    await w.run();
    expect(new Set(w.sent.map((m) => m.userId)).size).toBe(count);
    expect(w.sent).toHaveLength(count);
  });

  it('fails outright when a list cannot be read, rather than reading it as empty', async () => {
    const w = world({ dana: { days: 4 } });
    w.store.listNudges = () => Promise.reject(new Error('reading activation_nudges: gone'));
    await expect(w.run()).rejects.toThrow(/activation_nudges/);
    expect(w.sent).toEqual([]);
  });
});

describe('the switch', () => {
  const full = { enabled: 'true', address: '1 Main St', secret: 'k', resendKey: 'r' };
  it('needs the exact word true and a postal address', () => {
    expect(nudgeReadiness(full)).toMatchObject({ ready: true });
    for (const enabled of [undefined, '', 'TRUE', '1', 'false']) {
      expect(nudgeReadiness({ ...full, enabled })).toMatchObject({ ready: false, switchedOff: true });
    }
    expect(nudgeReadiness({ ...full, address: undefined })).toEqual({
      ready: false, switchedOff: false, reason: 'COMPANY_POSTAL_ADDRESS not set',
    });
  });

  it('is asked in index.ts before the store that sends is made', () => {
    const source = readFileSync(resolve('supabase/functions/scheduled-maintenance/index.ts'), 'utf8');
    const task = source.slice(source.indexOf("run('activation_nudges'"));
    expect(task.indexOf('if (!nudges.ready)')).toBeGreaterThan(-1);
    expect(task.indexOf('if (!nudges.ready)')).toBeLessThan(task.indexOf('supabaseNudgeStore('));
    expect(source).toMatch(/enabled: Deno\.env\.get\('ACTIVATION_NUDGES_ENABLED'\)/);
    expect(source).toMatch(/nudgeAddress = postalAddress\(\)/);
  });
});

describe('the store', () => {
  const CONFIG = { siteUrl: 'https://site.test', functionsUrl: 'https://fn.test', secret: 'k', address: '1 Main St' };
  type Db = Parameters<typeof supabaseNudgeStore>[0];

  async function reach(user: Record<string, unknown> | null, suppressed: string[] = []) {
    const hashes = await Promise.all(suppressed.map((e) => emailLookupHash(e, 'k')));
    const db = {
      auth: { admin: { getUserById: async () => ({ data: { user }, error: null }) } },
      from: () => ({
        select: () => ({
          eq: (_c: string, hash: string) => ({
            maybeSingle: async () => ({ data: hashes.includes(hash) ? { email_hash: hash } : null, error: null }),
          }),
        }),
      }),
    };
    return supabaseNudgeStore(db as unknown as Db, CONFIG).reachableEmail('u');
  }

  it('gives an address only when it is confirmed and not suppressed', async () => {
    const user = { email: 'dana@x.test', email_confirmed_at: '2026-12-01' };
    expect(await reach(user)).toBe('dana@x.test');
    expect(await reach(user, ['dana@x.test'])).toBeNull();
    expect(await reach({ ...user, email_confirmed_at: null })).toBeNull();
    expect(await reach(null)).toBeNull();
  });

  it('learns that a page has contact details without reading them', async () => {
    const urls: URL[] = [];
    const db = createClient('http://db.test', 'k', {
      global: {
        fetch: async (input) => {
          const url = new URL(String(input));
          urls.push(url);
          const rows = url.searchParams.has('phone') ? [] : url.searchParams.has('email_display') ? [{ id: 'b' }] : [{ id: 'a' }, { id: 'b' }];
          return new Response(JSON.stringify(rows), { headers: { 'content-type': 'application/json' } });
        },
      },
    });
    const profiles = await supabaseNudgeStore(db as unknown as Db, CONFIG).listProfiles(['a', 'b']);
    const done = profiles.map((p) =>
      shared.buildCompletionSteps(p, { listings: 0, testimonials: 0, links: 0 }).find((s) => s.id === 'contact')!.completed
    );
    expect(done).toEqual([false, true]);
    for (const url of urls) expect(url.searchParams.get('select')).not.toMatch(/phone|email/);
  });

  it('reads the agreement, and does without it on a database that has no such column (US-745)', async () => {
    const selects: string[] = [];
    const db = createClient('http://db.test', 'k', {
      global: {
        fetch: async (input) => {
          const select = new URL(String(input)).searchParams.get('select')!;
          selects.push(select);
          return select.includes('setup_tips_agreed_at')
            ? new Response(JSON.stringify({ code: '42703', message: 'column profiles.setup_tips_agreed_at does not exist' }), { status: 400 })
            : new Response(JSON.stringify([{ id: 'a' }]), { headers: { 'content-type': 'application/json' } });
        },
      },
    });
    const [profile] = await supabaseNudgeStore(db as unknown as Db, CONFIG).listProfiles(['a']);
    expect(selects[0]).toContain('setup_tips_agreed_at');
    expect(profile.setup_tips_agreed_at).toBeUndefined();
  });

  it('reads a unique violation as another run having it, and nothing else as that', async () => {
    const claimWith = (error: unknown) =>
      supabaseNudgeStore({ from: () => ({ insert: async () => ({ error }) }) } as unknown as Db, CONFIG).claim('u', 1, 'bio');
    expect(await claimWith(null)).toBe('claimed');
    expect(await claimWith({ code: '23505', message: 'dup' })).toBe('duplicate');
    await expect(claimWith({ code: 'PGRST205', message: 'no table' })).rejects.toThrow(/is a migration missing/);
  });

  it('sends the composed email with its List-Unsubscribe header', async () => {
    const send = vi.fn(async (_mail: { headers?: Record<string, string> }) => ({ ok: true }));
    const [step] = shared.buildCompletionSteps(
      {
        avatar_url: null, bio: null, phone: null, email_display: null, theme: null, brokerage_logo: null,
        service_cities: null, service_zip_codes: null, is_published: null,
      },
      { listings: 0, testimonials: 0, links: 0 }
    );
    await supabaseNudgeStore({} as Db, CONFIG, send).send({
      userId: '3f2b6c1e-9a4d-4e8b-8c2f-1a2b3c4d5e6f', email: 'd@x.test', fullName: null, nudge: 1, step,
    });
    expect(send.mock.calls[0][0].headers).toHaveProperty('List-Unsubscribe');
  });
});
