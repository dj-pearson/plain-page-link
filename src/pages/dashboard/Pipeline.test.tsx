/**
 * US-704: the pipeline page over a fake deals table. Moving a deal shows at
 * once and is put back when the save fails; the page says so when the database
 * has no deals table yet.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';

type Row = Record<string, unknown> & { id: string; stage: string };
const db = vi.hoisted(() => ({
  rows: [] as Row[],
  readError: null as { code: string } | null,
  /** Settles the next update by hand; null answers at once. */
  hold: null as null | Promise<void>,
  updateError: null as { message: string } | null,
  updates: [] as unknown[],
}));

vi.mock('@/integrations/supabase/client', () => {
  const from = () => {
    let patch: Record<string, unknown> | null = null;
    let id = '';
    const chain: Record<string, unknown> = {
      select: () => (patch ? save() : chain),
      update: (p: Record<string, unknown>) => ((patch = p), chain),
      eq: (column: string, value: string) => (column === 'id' && (id = value), chain),
      order: () => chain,
      limit: async () =>
        db.readError
          ? { data: null, error: db.readError }
          : { data: db.rows.map((r) => ({ ...r })), error: null },
    };
    const save = async () => {
      db.updates.push({ id, ...patch });
      await db.hold;
      if (db.updateError) return { data: null, error: db.updateError };
      db.rows = db.rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
      return { data: db.rows.filter((r) => r.id === id), error: null };
    };
    return chain;
  };
  return { supabase: { from } };
});
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'agent' } }),
}));
vi.mock('@/lib/errorHandler', () => ({ errorHandler: { captureException: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import Pipeline from './Pipeline';

const deal = (over: Partial<Row>): Row => ({
  id: 'd1',
  user_id: 'agent',
  contact_id: 'c1',
  contacts: { first_name: 'Dana', last_name: 'Lee' },
  side: 'buy',
  stage: 'consultation',
  status: 'open',
  property_address: null,
  expected_price: null,
  commission_type: null,
  commission_value: null,
  expected_close_date: null,
  stage_changed_at: '2026-12-01T00:00:00Z',
  ...over,
});

function renderPage() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/dashboard/pipeline']}>
        <Pipeline />
      </MemoryRouter>
    </QueryClientProvider>
  );
}
const stage = (name: RegExp) => screen.findByRole('region', { name });
const moveDanaTo = async (label: string) => {
  const user = userEvent.setup();
  (await screen.findByRole('combobox', { name: 'Stage for Dana Lee' })).focus();
  await user.keyboard('{Enter}');
  const option = await screen.findByRole('option', { name: label });
  while (document.activeElement !== option) await user.keyboard('{ArrowDown}');
  await user.keyboard('{Enter}');
};

// What jsdom lacks and Radix Select calls.
Element.prototype.scrollIntoView = () => undefined;
Element.prototype.hasPointerCapture = () => false;

beforeEach(() => {
  Object.assign(db, { rows: [], readError: null, hold: null, updateError: null, updates: [] });
  vi.clearAllMocks();
});

describe('Pipeline (US-704)', () => {
  it('moves a deal by keyboard at once, before the save answers, and keeps focus on it', async () => {
    let answer: () => void = () => undefined;
    db.rows = [deal({})];
    db.hold = new Promise((r) => (answer = r));
    renderPage();
    await moveDanaTo('Making offers');

    expect(within(await stage(/Making offers/)).getByText('Dana Lee')).toBeInTheDocument();
    expect(within(await stage(/Getting started/)).queryByText('Dana Lee')).toBeNull();
    answer();
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Dana Lee moved to Making offers')
    );
    expect(db.updates).toEqual([{ id: 'd1', stage: 'offer' }]);
    expect(screen.getByRole('combobox', { name: 'Stage for Dana Lee' })).toHaveFocus();
  });

  it('puts the deal back and says so when the move is not saved', async () => {
    db.rows = [deal({})];
    db.updateError = { message: 'offline' };
    renderPage();
    await moveDanaTo('Touring homes');

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Dana Lee was not moved and is back in Getting started.',
        expect.anything()
      )
    );
    expect(within(await stage(/Getting started/)).getByText('Dana Lee')).toBeInTheDocument();
  });

  it('treats a move that changed no row as a failure', async () => {
    db.rows = [deal({})];
    renderPage();
    await screen.findByText('Dana Lee');
    db.rows = [];
    await moveDanaTo('Touring homes');
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });

  it('adds up only the deals on show, and says how many a sum came from', async () => {
    db.rows = [
      deal({ expected_price: 400000, commission_type: 'percent', commission_value: 2.5 }),
      deal({ id: 'd2', contacts: null, contact_id: null }),
      deal({ id: 'd3', side: 'sell', stage: 'on_market', expected_price: 900000 }),
    ];
    renderPage();
    expect(await screen.findByText('Expected price from 1 of 2 deals')).toBeInTheDocument();
    expect(screen.getByText('$10,000')).toBeInTheDocument();
    expect(screen.getByText('Client removed')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Sellers (1)' }));
    expect(await stage(/On the market/)).toBeInTheDocument();
    expect(screen.getByText('Expected price')).toBeInTheDocument();
    expect(screen.queryByText(/commission/)).toBeNull();
  });

  it('explains the first step when there are no deals', async () => {
    renderPage();
    expect(
      await screen.findByRole('button', { name: 'Start your first deal' })
    ).toBeInTheDocument();
  });

  it('says the pipeline is not available while the table does not exist', async () => {
    db.readError = { code: 'PGRST205' };
    renderPage();
    expect(await screen.findByText(/not available yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
