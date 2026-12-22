/**
 * The Reports tab of the agent's Analytics page: the report builder and the
 * rows it writes. Loads when the tab is opened (US-558, US-566), and only then
 * reads and decrypts the leads a report lists.
 */
import { ReportBuilder, type ReportConfig } from '@/components/analytics/ReportBuilder';
import { TabLoading } from '@/components/analytics/TabLoading';
import type { useAnalytics } from '@/hooks/useAnalytics';
import { useLeadListingViews } from '@/hooks/useLeadListingViews';
import { useLeads } from '@/hooks/useLeads';
import { useMLLeadScoring } from '@/hooks/useMLLeadScoring';

interface ReportsTabProps {
  stats: ReturnType<typeof useAnalytics>['stats'];
  totalContactTaps: number;
  totalLinkClicks: number;
}

export function ReportsTab({ stats, totalContactTaps, totalLinkClicks }: ReportsTabProps) {
  const { leads, isLoading } = useLeads();
  const { scoreLeadObject } = useMLLeadScoring();
  const listingViews = useLeadListingViews(leads);

  /** Rows for the report the agent builds. Real lead data, not a sample. */
  const handleGenerateReport = async (config: ReportConfig): Promise<Record<string, unknown>[]> => {
    if (config.reportType !== 'leads') {
      return [
        {
          metric: 'Total views',
          value: stats.totalViews,
        },
        { metric: 'Unique visitors', value: stats.uniqueVisitors },
        { metric: 'Leads', value: stats.totalLeads },
        { metric: 'Contact taps', value: totalContactTaps },
        { metric: 'Link clicks', value: totalLinkClicks },
        { metric: 'Conversion rate', value: `${stats.conversionRate.toFixed(2)}%` },
      ];
    }

    return leads.map((lead) => {
      // There is no `score` column on `leads`; the ML score is computed.
      let score = 0;
      try {
        score = scoreLeadObject(lead, listingViews[lead.id]).score;
      } catch {
        // Scoring is best-effort here; an unscoreable lead exports as 0.
      }
      return {
        id: lead.id,
        name: lead.name || 'Unknown',
        email: lead.email || '',
        source: lead.source || 'website',
        status: lead.status || 'new',
        score,
        created_at: lead.created_at,
      };
    });
  };

  // A report made before the leads arrive would be an empty one.
  if (isLoading) return <TabLoading name="report builder" />;

  return <ReportBuilder onGenerateReport={handleGenerateReport} />;
}
