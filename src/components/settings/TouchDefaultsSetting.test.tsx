/** US-717: how often to be reminded about each kind of client. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';
import { SUGGESTED_TOUCH_DAYS } from '@/lib/touchDefaults';

const { read, upsert } = vi.hoisted(() => ({ read: vi.fn(), upsert: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: () => ({ select: () => ({ eq: read }), upsert }) },
}));
vi.mock('@/lib/edgeFunctions', () => ({ callEdgeFunction: vi.fn() }));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: { id: 'u-1' } }),
}));

import { TouchDefaultsSetting } from './TouchDefaultsSetting';

// jsdom lacks what a Radix select needs to open.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.scrollIntoView ??= () => undefined;

beforeEach(() => {
  read
    .mockReset()
    .mockResolvedValue({ data: [{ relationship: 'sphere', days: null }], error: null });
  upsert.mockReset().mockResolvedValue({ error: null });
});

describe('TouchDefaultsSetting', () => {
  it('shows the suggestions with the agent’s changes over them, and saves a change', async () => {
    const user = userEvent.setup();
    renderWithProviders(<TouchDefaultsSetting />);
    const past = screen.getByRole('combobox', { name: 'Past client' });
    await waitFor(() => expect(past).toHaveTextContent('Quarterly'));
    expect(screen.getByRole('combobox', { name: 'Sphere' })).toHaveTextContent('Never');
    expect(screen.getByRole('combobox', { name: 'Active buyer' })).toHaveTextContent('Weekly');

    await user.click(past);
    await user.click(await screen.findByRole('option', { name: 'Never' }));
    expect(upsert).toHaveBeenCalledWith(
      { user_id: 'u-1', relationship: 'past_client', days: null },
      { onConflict: 'user_id,relationship' }
    );
    await waitFor(() => expect(past).toHaveTextContent('Never'));
  });

  it('is absent while the database is behind, and says so when the read fails', async () => {
    read.mockResolvedValue({ data: null, error: { code: 'PGRST205' } });
    const { container, unmount } = renderWithProviders(<TouchDefaultsSetting />);
    await waitFor(() => expect(container.querySelector('[role="combobox"]')).toBeNull());
    expect(screen.queryByText('Staying in touch')).toBeNull();
    unmount();

    read.mockResolvedValue({ data: null, error: { code: '57014' } });
    renderWithProviders(<TouchDefaultsSetting />);
    expect(await screen.findByRole('alert', {}, { timeout: 4000 })).toHaveTextContent(
      'did not load'
    );
  });

  it('suggests the numbers the database uses', () => {
    const sql = readFileSync('supabase/migrations/20261223000717_touch_defaults.sql', 'utf8');
    const inSql = Object.fromEntries(
      [...sql.matchAll(/WHEN '(\w+)' THEN (\d+)/g)].map(([, kind, days]) => [kind, Number(days)])
    );
    const inApp = Object.fromEntries(
      Object.entries(SUGGESTED_TOUCH_DAYS).filter(([, days]) => days !== null)
    );
    expect(inApp).toEqual(inSql);
  });
});
