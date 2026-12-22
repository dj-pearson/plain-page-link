/** US-718: the dashboard's deals, over a fake database. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders, screen, waitFor } from '@/test/test-utils';

type Answer = { data: unknown; error: { code: string } | null };
const db = vi.hoisted(() => ({
  open: null as unknown as Answer,
  won: null as unknown as Answer,
  activity: null as unknown as (columns: string) => Answer,
  activityReads: 0,
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => {
      let status = '';
      let columns = '';
      const chain: Record<string, unknown> = {
        select: (c: string) => ((columns = c), chain),
        eq: (column: string, value: string) => (column === 'status' && (status = value), chain),
        limit: async () => {
          if (table === 'deals') return status === 'open' ? db.open : db.won;
          db.activityReads += 1;
          return db.activity(columns);
        },
      };
      for (const filter of ['order', 'gte', 'or']) chain[filter] = () => chain;
      return chain;
    },
  },
}));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'agent' } }),
}));

import { DealsStrip } from './DealsStrip';
import { todayCalendarDate } from '@/lib/localDate';

const ok = (data: unknown): Answer => ({ data, error: null });
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const deal = (id: string, name: string, over = {}) => ({
  id,
  side: 'buy',
  stage: 'touring',
  stage_changed_at: daysAgo(0),
  expected_close_date: null,
  lead_id: null,
  contacts: { first_name: name, last_name: null, last_contacted_at: null },
  ...over,
});

beforeEach(() => {
  Object.assign(db, { open: ok([]), won: ok([]), activity: () => ok([]), activityReads: 0 });
});

/** The query has answered and there is still nothing. */
async function expectNothing() {
  const { container, unmount } = renderWithProviders(<DealsStrip />);
  await new Promise((r) => setTimeout(r, 50));
  expect(container).toBeEmptyDOMElement();
  unmount();
}

describe('DealsStrip', () => {
  it('is not there without deals, or without a deals table', async () => {
    await expectNothing();
    for (const code of ['42P01', 'PGRST205']) {
      db.open = db.won = { data: null, error: { code } };
      await expectNothing();
    }
  });

  it('says so when the deals did not load', async () => {
    db.open = { data: null, error: { code: '57014' } };
    renderWithProviders(<DealsStrip />);
    expect(await screen.findByText('Your deals did not load.')).toBeInTheDocument();
  });

  it('shows and links open deals, closings this month, quiet deals and the year', async () => {
    db.open = ok([
      deal('q', 'Quinn', { side: 'sell', stage: 'on_market', stage_changed_at: daysAgo(20) }),
      deal('c', 'Cleo', { expected_close_date: todayCalendarDate() }),
      deal('t', 'Tess', { stage_changed_at: daysAgo(40) }),
    ]);
    db.won = ok([{ final_price: 500000 }, { final_price: 400000 }]);
    db.activity = () =>
      ok([
        { deal_id: 't', lead_id: null, activity_at: daysAgo(40), task_completed_at: daysAgo(1) },
      ]);
    renderWithProviders(<DealsStrip />);

    const href = (name: RegExp) => screen.getByRole('link', { name }).getAttribute('href');
    expect(await screen.findByRole('link', { name: '2 buyers' })).toHaveAttribute(
      'href',
      '/dashboard/pipeline?side=buy'
    );
    expect(href(/^1 seller$/)).toBe('/dashboard/pipeline?side=sell');
    expect(href(/\$900,000 in sales/)).toBe('/dashboard/pipeline?closed=1');
    expect(screen.getByRole('heading', { name: 'Expected to close this month (1)' })).toBeVisible();
    expect(href(/Cleo/)).toBe('/dashboard/pipeline?side=buy&deal=c');
    expect(
      screen.getByRole('heading', { name: 'No movement for 14 days or more (1)' })
    ).toBeVisible();
    expect(href(/Quinn.*20 days/)).toBe('/dashboard/pipeline?side=sell&deal=q');
    // A task on Tess's deal was finished yesterday.
    expect(screen.queryByText('Tess')).not.toBeInTheDocument();
  });

  it('works on a database whose tasks have no deal yet', async () => {
    db.open = ok([deal('q', 'Quinn', { stage_changed_at: daysAgo(20) })]);
    db.activity = (columns) =>
      columns.includes('deal_id') ? { data: null, error: { code: '42703' } } : ok([]);
    renderWithProviders(<DealsStrip />);
    expect(await screen.findByText('Quinn')).toBeInTheDocument();
    await waitFor(() => expect(db.activityReads).toBe(2));
  });
});
