import { lazy, Suspense } from 'react';
import { Navigate, Link, useSearchParams } from 'react-router-dom';
import { useAuthStore } from '@/stores/useAuthStore';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { UserManagementPanel } from '@/components/admin/UserManagementPanel';
import {
  Settings,
  BrainCircuit,
  Share2,
  FileText,
  ArrowLeft,
  Users,
  Database,
  Search,
  BarChart3,
  Globe,
  ScrollText,
  TrendingUp,
  Activity,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LazyLoadErrorBoundary } from '@/components/LazyLoadErrorBoundary';
import { AIConfigurationManager } from '@/components/admin/AIConfigurationManager';
import { SocialMediaManager } from '@/components/admin/SocialMediaManager';
import { ArticlesManager } from '@/components/admin/ArticlesManager';
import { KeywordImportDialog } from '@/components/admin/KeywordImportDialog';
import { SearchAnalyticsDashboard } from '@/components/admin/SearchAnalyticsDashboard';
import { SampleDataManager } from '@/components/admin/SampleDataManager';
import { PSEOManager } from '@/components/admin/PSEOManager';
import { SlowQueriesWidget } from '@/components/admin/SlowQueriesWidget';

// Its keyword chart brings the charts library, which the other tabs do not need.
const SEOManager = lazy(() =>
  import('@/components/admin/SEOManager').then((m) => ({ default: m.SEOManager }))
);

export function AdminDashboard() {
  const { user, role } = useAuthStore();
  const [searchParams] = useSearchParams();

  // Redirect if not admin
  if (!user || role !== 'admin') {
    return <Navigate to="/" replace />;
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="border-b">
        <div className="container mx-auto px-4 py-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Settings className="h-8 w-8 text-primary" />
              <div>
                <h1 className="text-3xl font-bold">Admin Dashboard</h1>
                <p className="text-muted-foreground">Manage AI, content, and platform settings</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link to="/admin/activation">
                <Button variant="outline" className="gap-2">
                  <TrendingUp className="h-4 w-4" />
                  Activation
                </Button>
              </Link>
              <Link to="/admin/health">
                <Button variant="outline" className="gap-2">
                  <Activity className="h-4 w-4" />
                  Health
                </Button>
              </Link>
              <Link to="/admin/audit-log">
                <Button variant="outline" className="gap-2">
                  <ScrollText className="h-4 w-4" />
                  Audit Log
                </Button>
              </Link>
              <Link to="/dashboard">
                <Button variant="outline" className="gap-2">
                  <ArrowLeft className="h-4 w-4" />
                  Back to Dashboard
                </Button>
              </Link>
            </div>
          </div>
        </div>
      </div>

      <div className="container mx-auto px-4 py-8">
        {/* US-231: the operator landed on pSEO tooling, and the Users tab said
            "User role management interface coming soon...". Users come first
            now, with the real panel. */}
        <Tabs defaultValue={searchParams.get('tab') ?? 'users'} className="space-y-6">
          <TabsList className="grid w-full grid-cols-10 lg:w-auto">
            <TabsTrigger value="users" className="gap-2">
              <Users className="h-4 w-4" />
              Users
            </TabsTrigger>
            <TabsTrigger value="pseo" className="gap-2">
              <Globe className="h-4 w-4" />
              pSEO
            </TabsTrigger>
            <TabsTrigger value="ai" className="gap-2">
              <BrainCircuit className="h-4 w-4" />
              AI Settings
            </TabsTrigger>
            <TabsTrigger value="social" className="gap-2">
              <Share2 className="h-4 w-4" />
              Social Media
            </TabsTrigger>
            <TabsTrigger value="articles" className="gap-2">
              <FileText className="h-4 w-4" />
              Articles
            </TabsTrigger>
            <TabsTrigger value="keywords" className="gap-2">
              <Database className="h-4 w-4" />
              Keywords
            </TabsTrigger>
            <TabsTrigger value="seo" className="gap-2">
              <Search className="h-4 w-4" />
              SEO
            </TabsTrigger>
            <TabsTrigger value="analytics" className="gap-2">
              <BarChart3 className="h-4 w-4" />
              Search Analytics
            </TabsTrigger>
            <TabsTrigger value="sample-data" className="gap-2">
              <Database className="h-4 w-4" />
              Sample Data
            </TabsTrigger>
            <TabsTrigger value="settings" className="gap-2">
              <Settings className="h-4 w-4" />
              Platform
            </TabsTrigger>
          </TabsList>

          <TabsContent value="pseo" className="space-y-6">
            <PSEOManager />
          </TabsContent>

          <TabsContent value="ai" className="space-y-6">
            <AIConfigurationManager />
          </TabsContent>

          <TabsContent value="social" className="space-y-6">
            <SocialMediaManager />
          </TabsContent>

          <TabsContent value="articles" className="space-y-6">
            <ArticlesManager />
          </TabsContent>

          <TabsContent value="keywords" className="space-y-6">
            <div className="rounded-lg border p-6">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-2xl font-bold mb-2">Keyword Management</h2>
                  <p className="text-muted-foreground">Import and manage keywords from CSV files</p>
                </div>
                <KeywordImportDialog />
              </div>
              <p className="text-sm text-muted-foreground">
                Use the import button to bulk upload keywords from a CSV file. Keywords help improve
                content generation and SEO optimization.
              </p>
            </div>
          </TabsContent>

          <TabsContent value="seo" className="space-y-6">
            <LazyLoadErrorBoundary>
              <Suspense
                fallback={
                  <p role="status" className="text-sm text-muted-foreground">
                    Loading the SEO tools…
                  </p>
                }
              >
                <SEOManager />
              </Suspense>
            </LazyLoadErrorBoundary>
          </TabsContent>

          <TabsContent value="analytics" className="space-y-6">
            <SearchAnalyticsDashboard />
          </TabsContent>

          <TabsContent value="sample-data" className="space-y-6">
            <SampleDataManager />
          </TabsContent>

          <TabsContent value="users" className="space-y-6">
            <p className="text-sm text-muted-foreground">
              Revenue, churn and signups are on the{' '}
              <Link to="/admin/health" className="text-primary underline">
                Health dashboard
              </Link>
              .
            </p>
            <UserManagementPanel />
          </TabsContent>

          <TabsContent value="settings" className="space-y-6">
            <SlowQueriesWidget />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
