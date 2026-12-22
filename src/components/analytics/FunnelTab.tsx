/**
 * The Funnel tab of the agent's Analytics page: funnel, lead sources and
 * insights. Loads when the tab is opened (US-566): the numbers on it come from
 * lead_stats(), which no other tab reads.
 */
import { useMemo } from 'react';
import { ConversionFunnel } from '@/components/analytics/ConversionFunnel';
import { InsightsPanel } from '@/components/analytics/InsightsPanel';
import { LeadSourceBreakdown } from '@/components/analytics/LeadSourceBreakdown';
import { TabLoading } from '@/components/analytics/TabLoading';
import type { TimeRange, useAnalytics } from '@/hooks/useAnalytics';
import { useLeadStats } from '@/hooks/useLeadStats';
import {
  calculateFunnel,
  analyzeLeadSources,
  generateInsights,
  type AnalyticsData,
} from '@/lib/analytics';
import { daysBefore } from '@/lib/daysBefore';
import { summarizeLeadStatuses } from '@/lib/leadStatus';

type AnalyticsResult = ReturnType<typeof useAnalytics>;

interface FunnelTabProps {
  dateRange: TimeRange;
  rangeStart: Date;
  stats: AnalyticsResult['stats'];
  previousStats: AnalyticsResult['previousStats'];
  /** Contact taps and link clicks in the range. */
  engaged: number;
}

export function FunnelTab({
  dateRange,
  rangeStart,
  stats,
  previousStats,
  engaged,
}: FunnelTabProps) {
  // US-225: range-bound totals over ALL of the agent's leads. The funnel and
  // source table used to count the first page of the paged lead list (the
  // latest 50 leads of all time) beside visitor numbers bound to the range.
  const { stats: leadStats, isLoading } = useLeadStats({ since: rangeStart });
  // US-439: a closed deal is a win too. Counting byStatus.converted alone left
  // every lead the agent moved on to 'closed' out of conversions, and dropped
  // nurturing leads out of the qualified stage.
  const convertedInRange = leadStats ? summarizeLeadStatuses(leadStats.byStatus).won : 0;
  const qualifiedInRange =
    (leadStats?.byStatus.qualified ?? 0) + (leadStats?.byStatus.nurturing ?? 0) + convertedInRange;

  /**
   * The funnel, the source breakdown and the insights, moved here from
   * src/pages/AnalyticsDashboard.tsx — a 417-line page reachable only by typing
   * its URL, since nothing in the app linked to it (US-120).
   *
   * The second funnel stage is real now. It was `Math.round(uniqueVisitors *
   * 0.7)` labelled "Viewed Listing" — a number nothing measured, shown to the
   * agent as measurement. analytics_events records taps and link clicks since
   * US-115, so "Engaged" is counted rather than assumed.
   */
  const funnel = useMemo(
    () =>
      calculateFunnel({
        visitors: stats.uniqueVisitors,
        engaged,
        contacted: stats.totalLeads,
        qualified: qualifiedInRange,
        converted: convertedInRange,
      }),
    [stats, qualifiedInRange, convertedInRange, engaged]
  );

  const leadSources = useMemo(() => {
    const rows = (leadStats?.bySource ?? []).map(({ source, leads: count, converted }) => ({
      source,
      leads: count,
      conversions: converted,
      // Neither is tracked anywhere in the product; they stay zero rather than
      // being invented.
      revenue: 0,
      cost: 0,
    }));

    return analyzeLeadSources(
      rows.length > 0
        ? rows
        : [{ source: 'website', leads: 0, conversions: 0, revenue: 0, cost: 0 }]
    );
  }, [leadStats]);

  const insights = useMemo(() => {
    const period: AnalyticsData['period'] =
      dateRange === '7d' ? 'week' : dateRange === '30d' ? 'month' : 'quarter';
    const days = { '7d': 7, '30d': 30, '90d': 90 }[dateRange];
    const now = new Date();
    const startDate = daysBefore(now, days);

    const current: AnalyticsData = {
      pageViews: stats.totalViews,
      uniqueVisitors: stats.uniqueVisitors,
      leads: stats.totalLeads,
      conversions: convertedInRange,
      revenue: 0,
      avgResponseTime: stats.avgResponseMinutes ?? 0,
      period,
      startDate,
      endDate: now,
    };

    const previous: AnalyticsData = {
      pageViews: previousStats.views,
      uniqueVisitors: previousStats.visitors,
      leads: previousStats.leads,
      conversions: previousStats.conversions,
      revenue: 0,
      avgResponseTime: 0,
      period,
      startDate: daysBefore(startDate, days),
      endDate: startDate,
    };

    return generateInsights(current, previous, leadSources);
  }, [stats, previousStats, convertedInRange, leadSources, dateRange]);

  if (isLoading) return <TabLoading name="funnel" />;

  return (
    <>
      <ConversionFunnel stages={funnel} />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <LeadSourceBreakdown sources={leadSources} />
        <InsightsPanel insights={insights} />
      </div>
    </>
  );
}
