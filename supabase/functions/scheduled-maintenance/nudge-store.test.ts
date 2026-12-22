/** US-723: the setup email reads the two newer steps, and leaves out one it cannot. */
import { describe, expect, it } from 'vitest';
import { supabaseNudgeStore } from './nudge-store.ts';

type Answer = { data: unknown[] | null; error: { message: string; code?: string } | null };
const store = (answers: Record<string, Answer>) => {
  const asked: string[] = [];
  const client = {
    from: (table: string) => {
      const chain: Record<string, unknown> = {
        limit: async () => answers[table] ?? { data: [], error: null },
      };
      for (const f of ['select', 'eq', 'is']) {
        chain[f] = (...args: unknown[]) => (asked.push([table, f, ...args].join(' ')), chain);
      }
      return chain;
    },
  };
  const config = { siteUrl: '', functionsUrl: '', secret: 'k', address: 'x' };
  return { asked, count: () => supabaseNudgeStore(client as never, config).countContent('u1') };
};
const one: Answer = { data: [{ id: '1' }], error: null };

describe('countContent', () => {
  it('counts clients not made from a lead, and a copied link', async () => {
    const s = store({ contacts: one, activation_events: one });
    expect(await s.count()).toEqual({ listings: 0, testimonials: 0, links: 0, clients: 1, linkCopied: true });
    expect(s.asked).toContain('contacts is lead_id ');
    expect(s.asked).toContain('activation_events eq event first_link_copied');
    expect(await store({}).count()).toMatchObject({ clients: 0, linkCopied: false });
  });

  it('cannot tell without the table, and fails on any other error', async () => {
    const missing: Answer = { data: null, error: { message: 'no', code: '42P01' } };
    expect(await store({ contacts: missing }).count()).toMatchObject({ clients: null, linkCopied: false });
    const broken: Answer = { data: null, error: { message: 'timeout' } };
    await expect(store({ contacts: broken }).count()).rejects.toThrow('reading contacts: timeout');
  });
});
