import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildFunnel, type FunnelRow } from './activation';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
}));

const row = (week: string, step: string, agents: number, both = agents): FunnelRow => ({
  signup_week: week,
  step,
  agents,
  also_did_previous: both,
});

describe('buildFunnel', () => {
  const rows = [
    row('2026-12-07', 'signed_up', 6),
    row('2026-12-07', 'onboarding_completed', 4),
    row('2026-12-07', 'profile_published', 6, 4),
    row('2026-12-07', 'first_listing', 1),
    row('2026-12-14', 'signed_up', 2),
    row('2026-12-14', 'onboarding_completed', 2),
    row('2026-12-14', 'profile_published', 2),
  ];

  it('adds the weeks up and lists them newest first', () => {
    const { all, weeks } = buildFunnel(rows);
    expect(weeks.map((w) => w.week)).toEqual(['2026-12-14', '2026-12-07']);
    expect(all.map((s) => s.agents)).toEqual([8, 6, 8, 1, 0, 0]);
    expect(all[1]).toMatchObject({ ofSignups: 75, fromPrevious: 75 });
  });

  it('never reports a conversion above 100%, though steps happen out of order', () => {
    // Six pages are public but only four of those agents finished setup.
    expect(buildFunnel(rows).weeks[1].steps[2]).toMatchObject({ agents: 6, fromPrevious: 100 });
  });

  it('has no percentage where nobody did the step before', () => {
    expect(buildFunnel(rows).weeks[0].steps[4]).toMatchObject({ ofSignups: 0, fromPrevious: null });
  });
});

describe('recordFirstLinkCopied', () => {
  beforeEach(() => {
    rpc.mockReset();
    vi.resetModules();
  });

  it('asks once per visit', async () => {
    rpc.mockResolvedValue({ error: null });
    const { recordFirstLinkCopied } = await import('./activation');
    recordFirstLinkCopied();
    recordFirstLinkCopied();
    await new Promise((r) => setTimeout(r));
    recordFirstLinkCopied();
    expect(rpc.mock.calls).toEqual([['record_first_link_copied']]);
  });

  it('tells a checklist on screen, once it is saved (US-723)', async () => {
    const heard = vi.fn();
    const { recordFirstLinkCopied, LINK_COPIED_EVENT } = await import('./activation');
    window.addEventListener(LINK_COPIED_EVENT, heard);
    rpc.mockResolvedValueOnce({ error: { message: 'offline' } });
    recordFirstLinkCopied();
    await new Promise((r) => setTimeout(r));
    expect(heard).not.toHaveBeenCalled();
    rpc.mockResolvedValue({ error: null });
    recordFirstLinkCopied();
    await new Promise((r) => setTimeout(r));
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('is silent when it cannot be recorded, and tries again next time', async () => {
    rpc.mockResolvedValueOnce({ error: { message: 'function does not exist' } });
    rpc.mockRejectedValueOnce(new Error('offline'));
    const { recordFirstLinkCopied } = await import('./activation');
    for (let i = 0; i < 2; i++) {
      expect(() => recordFirstLinkCopied()).not.toThrow();
      await new Promise((r) => setTimeout(r));
    }
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
