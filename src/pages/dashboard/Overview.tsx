import {
  Eye,
  Users,
  MousePointerClick,
  TrendingUp,
  Copy,
  ExternalLink,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import { lazy, Suspense, useEffect } from 'react';
import { useSearchParams, useNavigate, Link } from 'react-router-dom';
import { useAnalytics } from '@/hooks/useAnalytics';
import { useLinks } from '@/hooks/useLinks';
import { useProfile } from '@/hooks/useProfile';
import { useAgentTimeZone } from '@/hooks/useAgentTimeZone';
import { useToast } from '@/hooks/use-toast';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ProfileCompletionWidget } from '@/components/dashboard/ProfileCompletionWidget';
import { QuickActionsWidget } from '@/components/dashboard/QuickActionsWidget';
import { DueFollowUps } from '@/components/dashboard/DueFollowUps';
import { AppointmentsToday } from '@/components/appointments/LazyAppointments';
import { ComingUp } from '@/components/dashboard/ComingUp';
import { PlanUsageCard } from '@/components/dashboard/PlanUsageCard';
import { LazyLoadErrorBoundary } from '@/components/LazyLoadErrorBoundary';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import LoadingSpinner from '@/components/ui/LoadingSpinner';
import { LeadStatusPill } from '@/components/leads/LeadStatusPill';
import { recordFirstLinkCopied } from '@/lib/activation';
import { topByClicks } from '@/lib/linkOrder';
import { CHECKOUT_RETURN_PATH, CHECKOUT_STATUS_PARAM } from '@/lib/checkoutReturn';

// Only an agent with no saved time zone ever sees this, so everyone else's first
// screen does not carry it (US-697, the dashboard-weight budget).
const TimeZonePrompt = lazy(() =>
  import('@/components/dashboard/TimeZonePrompt').then((m) => ({ default: m.TimeZonePrompt }))
);

// Only an agent with deals sees this, and it brings the stage names with it.
const DealsStrip = lazy(() =>
  import('@/components/dashboard/DealsStrip').then((m) => ({ default: m.DealsStrip }))
);

// Below the fold on every screen, and it brings the select menu with it.
const ConversionFunnel = lazy(() =>
  import('@/components/dashboard/ConversionFunnel').then((m) => ({ default: m.ConversionFunnel }))
);

export default function Overview() {
  const { stats, recentLeads, isLoading, isError, refetch } = useAnalytics();
  const { links, isError: linksFailed, refetch: refetchLinks } = useLinks();
  const { profile } = useProfile();
  const { timeZone, isKnown: timeZoneKnown } = useAgentTimeZone();
  const { toast } = useToast();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const totalLinkClicks = links.reduce((sum, link) => sum + (link.click_count || 0), 0);

  // Check if user is new (account created within last 48 hours)
  const isNewUser = profile?.created_at
    ? new Date().getTime() - new Date(profile.created_at).getTime() < 48 * 60 * 60 * 1000
    : false;

  const greeting = isNewUser ? 'Welcome to AgentBio!' : 'Welcome Back!';
  const subtitle = isNewUser
    ? "Let's get your profile set up and start attracting clients"
    : "Here's what's happening with your profile";

  // US-258: Pricing used to send Checkout back to /dashboard?subscription=success,
  // where a modal congratulated the agent on whatever plan the webhook had
  // recorded so far — usually still Free. Checkout now returns to the
  // subscription page, which waits for the plan to change; a session opened
  // before that deploy still lands here, so it is passed along.
  useEffect(() => {
    if (searchParams.get('subscription') === 'success') {
      navigate(`${CHECKOUT_RETURN_PATH}?${CHECKOUT_STATUS_PARAM}=success`, { replace: true });
    }
  }, [searchParams, navigate]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      <div>
        <h2 className="text-2xl sm:text-3xl font-bold text-foreground mb-1 sm:mb-2">
          {greeting}
          {profile?.full_name && !isNewUser && (
            <span className="text-muted-foreground">, {profile.full_name.split(' ')[0]}</span>
          )}
        </h2>
        <p className="text-sm sm:text-base text-muted-foreground">{subtitle}</p>
      </div>

      {/* US-560: agents onboarded before US-537 have no saved time zone. */}
      {timeZoneKnown && timeZone === null && (
        <LazyLoadErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <TimeZonePrompt />
          </Suspense>
        </LazyLoadErrorBoundary>
      )}

      {/* Profile Completion Widget */}
      <ProfileCompletionWidget />

      {/* Quick Actions Widget */}
      <QuickActionsWidget />

      {/* US-246: a failed analytics query used to fall through to its
          defaults, so the agent read "0 views, 0 leads" as fact. */}
      {isError ? (
        <Card role="alert">
          <CardContent className="p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4">
            <AlertCircle className="h-6 w-6 text-red-600 flex-shrink-0" aria-hidden="true" />
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-foreground">Your numbers did not load</p>
              <p className="text-sm text-muted-foreground">
                Views, leads and conversion are unavailable right now. Nothing has been lost.
              </p>
            </div>
            <Button
              onClick={() => refetch()}
              variant="outline"
              className="gap-2 min-h-[44px] self-start sm:self-auto"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 md:gap-6">
          <StatCard
            icon={<Eye className="h-5 w-5 sm:h-6 sm:w-6 text-blue-600" />}
            label="Profile Views"
            to="/dashboard/analytics"
            value={stats.totalViews.toLocaleString()}
          />
          <StatCard
            icon={<Users className="h-5 w-5 sm:h-6 sm:w-6 text-green-600" />}
            // Not "New Leads": this is every lead in the window, whatever its
            // status, so the label contradicted the Leads page's New count
            // (US-104).
            label="Leads (30d)"
            to="/dashboard/leads"
            value={stats.totalLeads.toString()}
          />
          <StatCard
            icon={<MousePointerClick className="h-5 w-5 sm:h-6 sm:w-6 text-purple-600" />}
            label="Link Clicks"
            to="/dashboard/links"
            // US-590: a failed links query is not zero clicks.
            value={linksFailed ? '—' : totalLinkClicks.toLocaleString()}
          />
          <StatCard
            icon={<TrendingUp className="h-5 w-5 sm:h-6 sm:w-6 text-orange-600" />}
            label="Conversion Rate"
            to="/dashboard/analytics"
            value={`${stats.conversionRate.toFixed(2)}%`}
          />
        </div>
      )}

      {/* What needs doing today, before anything that only reports numbers. */}
      <AppointmentsToday />

      <DueFollowUps />

      <LazyLoadErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <DealsStrip />
        </Suspense>
      </LazyLoadErrorBoundary>

      <ComingUp />

      <PlanUsageCard />

      {/* Conversion Funnel */}
      <LazyLoadErrorBoundary
        fallback={
          <Card>
            <CardContent className="p-4 sm:p-6">
              <SectionLoadError
                message="Your funnel did not load."
                onRetry={() => window.location.reload()}
                retryLabel="Reload the page"
              />
            </CardContent>
          </Card>
        }
      >
        {/* About the funnel's own height, so what follows does not jump. */}
        <Suspense
          fallback={
            <Card className="flex min-h-[340px] items-center justify-center">
              <p className="text-sm text-muted-foreground">Loading funnel…</p>
            </Card>
          }
        >
          <ConversionFunnel />
        </Suspense>
      </LazyLoadErrorBoundary>

      {/* Recent Activity - Stacks on mobile */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
        {/* Recent Leads */}
        <Card>
          <CardHeader className="pb-3 sm:pb-4">
            <CardTitle className="text-base sm:text-lg">Recent Leads</CardTitle>
          </CardHeader>
          <CardContent>
            {isError ? (
              <p className="text-sm text-muted-foreground py-6 text-center">
                Recent leads could not be loaded.
              </p>
            ) : recentLeads.length > 0 ? (
              <div className="space-y-2 sm:space-y-3">
                {recentLeads.slice(0, 5).map((lead) => (
                  // US-103: these rows were not links, so the one place an
                  // agent sees a new lead on the dashboard was a dead end.
                  <Link
                    key={lead.id}
                    to={`/dashboard/leads?lead=${lead.id}`}
                    className="flex items-center justify-between py-2 sm:py-2.5 border-b border-border last:border-0 gap-2 min-h-[44px] hover:bg-accent/40 rounded-md px-1 -mx-1 transition-colors"
                  >
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-sm sm:text-base truncate">{lead.name}</p>
                      {/* A phone-only lead has no email; show what there is. */}
                      {(lead.email || lead.phone) && (
                        <p className="text-xs sm:text-sm text-muted-foreground truncate">
                          {lead.email || lead.phone}
                        </p>
                      )}
                    </div>
                    <LeadStatusPill status={lead.status} />
                  </Link>
                ))}
              </div>
            ) : (
              <div className="text-center py-6 sm:py-8">
                <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-primary/10 mb-3">
                  <Users className="h-6 w-6 text-primary" aria-hidden="true" />
                </div>
                <h4 className="font-semibold text-sm mb-1">Start Capturing Leads</h4>
                <p className="text-xs text-muted-foreground mb-3 max-w-xs mx-auto">
                  Share your profile link to start receiving inquiries from potential clients
                </p>
                {profile?.username && (
                  <div className="flex items-center justify-center gap-2 p-2 bg-muted rounded-lg max-w-xs mx-auto">
                    <code className="text-xs truncate">agentbio.net/{profile.username}</code>
                    <button
                      onClick={async () => {
                        await navigator.clipboard.writeText(
                          `${window.location.origin}/${profile.username}`
                        );
                        recordFirstLinkCopied();
                        toast({
                          title: 'Copied!',
                          description: 'Profile link copied to clipboard',
                        });
                      }}
                      className="p-1 hover:bg-background rounded transition-colors"
                      aria-label="Copy your profile link"
                      title="Copy your profile link"
                    >
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Top Links */}
        <Card>
          <CardHeader className="pb-3 sm:pb-4">
            <CardTitle className="text-base sm:text-lg">Top Links</CardTitle>
          </CardHeader>
          <CardContent>
            {/* US-590: a failed query offered "Add your first link" to an
                agent who already has links. */}
            {linksFailed ? (
              <SectionLoadError
                message="Your links did not load."
                onRetry={() => void refetchLinks()}
                retryLabel="Retry loading links"
              />
            ) : links.length > 0 ? (
              <div className="space-y-2 sm:space-y-3">
                {topByClicks(links, 5).map((link) => (
                  <div
                    key={link.id}
                    className="flex items-center justify-between py-2 sm:py-2.5 border-b border-border last:border-0 gap-2 min-h-[44px]"
                  >
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-sm sm:text-base truncate">{link.title}</p>
                      <p className="text-xs sm:text-sm text-muted-foreground truncate">
                        {link.url}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 text-sm sm:text-base text-muted-foreground flex-shrink-0">
                      <MousePointerClick className="h-3 w-3 sm:h-4 sm:w-4" />
                      <span className="font-medium">{link.click_count || 0}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center py-6 sm:py-8">
                <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-primary/10 mb-3">
                  <MousePointerClick className="h-6 w-6 text-primary" aria-hidden="true" />
                </div>
                <h4 className="font-semibold text-sm mb-1">Add Your First Link</h4>
                <p className="text-xs text-muted-foreground mb-3 max-w-xs mx-auto">
                  Add links to your website, social media, and other profiles
                </p>
                <Link
                  to="/dashboard/links"
                  className="inline-flex items-center gap-1 text-xs text-primary underline-offset-4 hover:underline font-medium"
                >
                  Manage Links <ExternalLink className="h-3 w-3" />
                </Link>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Subscription Success Modal */}
    </div>
  );
}

// US-602: the card looked tappable (pointer cursor, press animation) but did
// nothing. Each one now opens the page behind its number.
function StatCard({
  icon,
  label,
  value,
  to,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  to: string;
}) {
  return (
    <Link
      to={to}
      className="block bg-card rounded-lg border border-border p-3 sm:p-4 md:p-6 hover:shadow-md transition-shadow motion-safe:active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      <div className="flex items-center mb-2 sm:mb-3 md:mb-4">
        <div className="p-1.5 sm:p-2 bg-muted rounded-lg" aria-hidden="true">
          {icon}
        </div>
      </div>
      <div>
        <p className="text-xs sm:text-sm text-muted-foreground mb-1">{label}</p>
        <p className="text-xl sm:text-2xl font-bold text-foreground break-all">{value}</p>
      </div>
    </Link>
  );
}
