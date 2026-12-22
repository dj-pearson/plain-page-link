/**
 * US-566: the lead list, its scoring and the lead statistics are read by the
 * Funnel and Reports tabs only, so they load, and run, when a tab is opened.
 * What the tabs show is what they showed before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';

const { useLeads, useLeadStats, funnel, sources, reports } = vi.hoisted(() => ({
  useLeads: vi.fn(),
  useLeadStats: vi.fn(),
  funnel: { stages: [] as { name: string; count: number }[] },
  sources: { rows: [] as { source: string; leads: number; conversions: number }[] },
  reports: { generate: null as null | ((c: { reportType: string }) => Promise<unknown[]>) },
}));

vi.mock('@/hooks/useAnalytics', () => ({
  useAnalytics: () => ({
    stats: {
      totalViews: 400,
      uniqueVisitors: 200,
      totalLeads: 20,
      conversionRate: 10,
      avgResponseMinutes: 5,
    },
    previousStats: { views: 100, visitors: 50, leads: 5, conversions: 1 },
    viewsData: [],
    leadsData: [],
    leadsByChannel: [],
    contactTaps: [],
    totalContactTaps: 30,
    linkClicks: [],
    totalLinkClicks: 12,
    recentLeads: [],
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
}));
vi.mock('@/hooks/useLeads', () => ({ useLeads }));
vi.mock('@/hooks/useLeadStats', () => ({ useLeadStats }));
vi.mock('@/hooks/useMLLeadScoring', () => ({
  useMLLeadScoring: () => ({ scoreLeadObject: () => ({ score: 77 }) }),
}));
vi.mock('@/hooks/useCampaignConversion', () => ({ useCampaignConversion: () => ({ rows: [] }) }));
vi.mock('@/hooks/useTopListings', () => ({
  useTopListings: () => ({ listings: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('@/hooks/usePlanUsage', () => ({
  usePlanUsage: () => ({ status: () => ({ limit: -1 }), planName: 'pro' }),
}));
vi.mock('@/components/dashboard/AnalyticsChart', () => ({ AnalyticsChart: () => null }));
vi.mock('@/components/dashboard/LeadsTable', () => ({ LeadsTable: () => null }));
vi.mock('@/components/analytics/InsightsWidget', () => ({ InsightsWidget: () => null }));
vi.mock('@/components/analytics/InsightsPanel', () => ({ InsightsPanel: () => null }));
vi.mock('@/components/analytics/ConversionFunnel', () => ({
  ConversionFunnel: (props: typeof funnel) => {
    funnel.stages = props.stages;
    return <p>the funnel</p>;
  },
}));
vi.mock('@/components/analytics/LeadSourceBreakdown', () => ({
  LeadSourceBreakdown: (props: { sources: typeof sources.rows }) => {
    sources.rows = props.sources;
    return null;
  },
}));
vi.mock('@/components/analytics/ReportBuilder', () => ({
  ReportBuilder: (props: { onGenerateReport: typeof reports.generate }) => {
    reports.generate = props.onGenerateReport;
    return <p>the report builder</p>;
  },
}));

import Analytics from './Analytics';

const lead = {
  id: 'l-1',
  name: 'Dana',
  email: 'dana@example.com',
  source: null,
  status: 'new',
  created_at: '2026-11-01',
};

describe('Analytics tabs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLeads.mockReturnValue({ leads: [lead], isLoading: false });
    useLeadStats.mockReturnValue({
      stats: {
        byStatus: { qualified: 3, nurturing: 2, converted: 1, closed: 1 },
        bySource: [{ source: 'instagram', leads: 8, converted: 2 }],
      },
      isLoading: false,
    });
  });

  it('reads no leads to show the overview', () => {
    renderWithProviders(<Analytics />);
    expect(screen.getByText('Total Views')).toBeInTheDocument();
    expect(useLeads).not.toHaveBeenCalled();
    expect(useLeadStats).not.toHaveBeenCalled();
  });

  it('counts the funnel and the sources from the lead statistics', async () => {
    renderWithProviders(<Analytics />);
    await userEvent.click(screen.getByRole('tab', { name: 'Funnel' }));
    expect(await screen.findByText('the funnel')).toBeInTheDocument();
    // Visitors, taps + clicks, leads, qualified + nurturing + won, won.
    expect(funnel.stages.map((s) => s.count)).toEqual([200, 42, 20, 7, 2]);
    expect(sources.rows[0]).toMatchObject({ source: 'instagram', leads: 8, conversions: 2 });
  });

  it('waits for the leads before offering a report, then lists them scored', async () => {
    useLeads.mockReturnValue({ leads: [], isLoading: true });
    const { rerender } = renderWithProviders(<Analytics />);
    await userEvent.click(screen.getByRole('tab', { name: 'Reports' }));
    await waitFor(() => expect(useLeads).toHaveBeenCalled());
    expect(screen.queryByText('the report builder')).not.toBeInTheDocument();

    useLeads.mockReturnValue({ leads: [lead], isLoading: false });
    rerender(<Analytics />);
    expect(await screen.findByText('the report builder')).toBeInTheDocument();
    expect(await reports.generate!({ reportType: 'leads' })).toEqual([
      { ...lead, source: 'website', score: 77 },
    ]);
    expect(await reports.generate!({ reportType: 'summary' })).toContainEqual({
      metric: 'Contact taps',
      value: 30,
    });
  });
});
