import { useEffect, lazy, Suspense } from 'react';
import { Routes, Route } from 'react-router-dom';
import { Toaster } from 'sonner';
import { useAuthStore } from './stores/useAuthStore';
import { errorHandler } from './lib/errorHandler';
import { cleanupServiceWorkers } from './lib/sw-cleanup';
import { OfflineIndicator } from './components/mobile/OfflineIndicator';
import { FullPageLoader } from './components/LoadingSpinner';
import LazyLoadErrorBoundary from './components/LazyLoadErrorBoundary';
import { RouteErrorBoundary } from './components/RouteErrorBoundary';
import RequireAuth from './components/auth/RequireAuth';
import PublicBoundary from './components/PublicBoundary';
import { SkipNavLink } from './components/ui/skip-nav';
import { AnnouncerProvider } from './components/ui/live-region';
import { RouteAnnouncer } from './components/ui/route-announcer';
import { AccessibilityWidget } from './components/ui/accessibility-widget';
import { CookieConsent } from './components/ui/cookie-consent';
import { ProfileRoute } from './components/profile/ProfileRoute';

// Public pages (eager load for better UX on landing)
import Landing from './pages/public/Landing';
import NotFound from './pages/public/NotFound';

// Lazy load public review page
const SubmitReview = lazy(() => import('./pages/public/SubmitReview'));
const OpenHouseSignIn = lazy(() => import('./pages/public/OpenHouseSignIn'));
const Unsubscribe = lazy(() => import('./pages/public/Unsubscribe'));
const TeamAccept = lazy(() => import('./pages/team/TeamAccept'));

/**
 * Auth pages, lazy like every other route (US-195).
 *
 * These were static imports, commented "eager load for better UX". The UX
 * argument is real but it only applies to someone arriving AT /auth/login.
 * A static import puts them, and the whole form stack they pull in —
 * react-hook-form, zod, @hookform/resolvers, 22.6 kB gzipped as form-vendor —
 * into the entry graph that EVERY visitor downloads. Including the visitor to
 * agentbio.net/janedoe, which is the product: a link in an Instagram bio,
 * opened on a phone, by someone who will never sign in.
 *
 * They are lazy now, and the UX intent is kept by warming the chunk from the
 * marketing header that links to them (src/lib/prefetchAuthPages.ts) rather
 * than by taxing everyone who does not.
 */
const Login = lazy(() => import('./pages/auth/Login'));
const Register = lazy(() => import('./pages/auth/Register'));

// Lazy load auth recovery & callback pages
const ForgotPassword = lazy(() => import('./pages/auth/ForgotPassword'));
const ResetPassword = lazy(() => import('./pages/auth/ResetPassword'));
const AuthCallback = lazy(() => import('./pages/auth/AuthCallback'));
const MFAChallenge = lazy(() => import('./pages/auth/MFAChallenge'));

// Lazy load onboarding
const OnboardingWizardPage = lazy(() => import('./pages/onboarding/OnboardingWizardPage'));

// Lazy load legal pages
const PrivacyPolicy = lazy(() => import('./pages/legal/PrivacyPolicy'));
const TermsOfService = lazy(() => import('./pages/legal/TermsOfService'));
const DMCAPolicy = lazy(() => import('./pages/legal/DMCAPolicy'));
const AcceptableUse = lazy(() => import('./pages/legal/AcceptableUse'));
const AccessibilityStatement = lazy(() => import('./pages/legal/AccessibilityStatement'));
const CookiePolicy = lazy(() => import('./pages/legal/CookiePolicy'));
const PrivacyChoices = lazy(() => import('./pages/legal/PrivacyChoices'));

// Lazy load marketing pages
const Pricing = lazy(() => import('./pages/Pricing'));
const Blog = lazy(() => import('./pages/Blog'));
const BlogCategory = lazy(() => import('./pages/BlogCategory'));
const BlogArticle = lazy(() => import('./pages/BlogArticle'));
const PublicPage = lazy(() => import('./pages/PublicPage'));

// Lazy load landing pages
const ForRealEstateAgents = lazy(() => import('./pages/landing/ForRealEstateAgents'));
const InstagramBioForRealtors = lazy(() => import('./pages/landing/InstagramBioForRealtors'));
const VsLinktree = lazy(() => import('./pages/landing/VsLinktree'));
const VsBeacons = lazy(() => import('./pages/landing/VsBeacons'));
const VsLater = lazy(() => import('./pages/landing/VsLater'));

// Lazy load location pages - Dynamic handler for all 22+ cities (programmatic SEO)
const DynamicLocationPage = lazy(() => import('./pages/landing/locations/DynamicLocationPage'));

// Lazy load feature pages
const PropertyListings = lazy(() => import('./pages/features/PropertyListings'));
const LeadCapture = lazy(() => import('./pages/features/LeadCapture'));
const CalendarBooking = lazy(() => import('./pages/features/CalendarBooking'));
const TestimonialsFeature = lazy(() => import('./pages/features/Testimonials'));
const AnalyticsFeature = lazy(() => import('./pages/features/Analytics'));

// Lazy load tools
const InstagramBioAnalyzer = lazy(() => import('./pages/tools/InstagramBioAnalyzer'));
const ListingDescriptionGenerator = lazy(() => import('./pages/tools/ListingDescriptionGenerator'));
const ToolsIndex = lazy(() => import('./pages/tools/ToolsIndex'));
const AgentBioGenerator = lazy(() => import('./pages/tools/AgentBioGenerator'));
const Press = lazy(() => import('./pages/public/Press'));

// Lazy load dashboard pages (code splitting for better performance)
const DashboardLayout = lazy(() => import('./components/layout/DashboardLayout'));
const Overview = lazy(() => import('./pages/dashboard/Overview'));
const Listings = lazy(() => import('./pages/dashboard/Listings'));
const Leads = lazy(() => import('./pages/dashboard/Leads'));
const Pipeline = lazy(() => import('./pages/dashboard/Pipeline'));
const Clients = lazy(() => import('./pages/dashboard/Clients'));
const OpenHouses = lazy(() => import('./pages/dashboard/OpenHouses'));
const OpenHousePrint = lazy(() => import('./pages/dashboard/OpenHousePrint'));
const Profile = lazy(() => import('./pages/dashboard/Profile'));
const Theme = lazy(() => import('./pages/dashboard/Theme'));
const Links = lazy(() => import('./pages/dashboard/Links'));
const Testimonials = lazy(() => import('./pages/dashboard/Testimonials'));
const Analytics = lazy(() => import('./pages/dashboard/Analytics'));
const Settings = lazy(() => import('./pages/dashboard/Settings'));
const SubscriptionPage = lazy(() => import('./pages/dashboard/SubscriptionPage'));
const ApiKeysPage = lazy(() => import('./pages/dashboard/ApiKeysPage'));
const TeamPage = lazy(() => import('./pages/dashboard/TeamPage'));
const DeleteAccount = lazy(() => import('./pages/dashboard/DeleteAccount'));
const QuickActionsDashboard = lazy(() => import('./pages/QuickActionsDashboard'));
const PageBuilderEditor = lazy(() => import('./pages/PageBuilder'));

// Lazy load workflow pages
const WorkflowsListPage = lazy(() => import('./pages/dashboard/workflows/WorkflowsListPage'));
const WorkflowBuilderPage = lazy(() => import('./pages/dashboard/workflows/WorkflowBuilderPage'));

// Lazy load SSO callback
const SSOCallback = lazy(() => import('./components/auth/sso/SSOCallback'));
import { AuthRouteSEO } from './components/auth/AuthRouteSEO';

// Lazy load admin pages (most users won't need these)
const AdminDashboard = lazy(() =>
  import('./pages/admin/AdminDashboard').then((m) => ({ default: m.AdminDashboard }))
);
const SEODashboard = lazy(() => import('./pages/SEODashboard'));
const AuditLogPage = lazy(() => import('./pages/admin/AuditLogPage'));
const HealthDashboard = lazy(() => import('./pages/admin/HealthDashboard'));
const ActivationPage = lazy(() => import('./pages/admin/ActivationPage'));
const SearchAnalyticsPage = lazy(() => import('./pages/admin/SearchAnalyticsPage'));

/**
 * Lazy, like every other page (US-120).
 *
 * FullProfilePage was a static import, so its twenty imports — the listing
 * modal, the carousel, the testimonials section, the theme engine — were pulled
 * into the entry chunk and downloaded by everyone who loaded the marketing
 * site, whether or not they ever opened a profile.
 */
const ProfilePage = lazy(() => import('./pages/public/FullProfilePage'));
// One listing on a profile (US-275). Through ProfileRoute too: it reads the
// same profile query, so the read starts while the chunk downloads.
const ListingPage = lazy(() => import('./pages/public/ListingPage'));
// Rendered through ProfileRoute, which starts the profile's data read while
// this chunk downloads rather than after it (US-267).

function App() {
  // Selectors, not the whole store (US-241): App wraps every route, and a bare
  // useAuthStore() re-rendered it on every store write — each isLoading flip
  // and profile save.
  const initialize = useAuthStore((s) => s.initialize);
  const user = useAuthStore((s) => s.user);

  // Initialize auth on mount.
  //
  // This also called offlineStorage.init(), opening an IndexedDB database on
  // every visit - and its static import put the idb library in the entry chunk
  // every visitor downloads. Nothing read that database (US-260); sync-manager
  // was deleted in US-494, and offline-storage, useOfflineStorage and the idb
  // dependency in US-618.
  useEffect(() => {
    // Clean up any interfering service workers first
    cleanupServiceWorkers();

    initialize();
  }, [initialize]);

  // Web push was removed in US-059. The client asked the visitor for
  // notification permission on every login and then POSTed the FCM token to
  // /api/v1/notifications/register — a route that does not exist in this app —
  // while the register/unregister edge functions wrote to a `push_tokens` table
  // no migration ever created. Nothing worked end to end, so the whole path is
  // gone rather than half-present. In-app notifications (US-049) are unaffected;
  // they use Supabase Realtime over the `notifications` table.

  // Set user context for error monitoring
  useEffect(() => {
    if (user) {
      errorHandler.setUser(user.id, user.email);
    } else {
      errorHandler.clearUser();
    }
  }, [user]);

  return (
    <AnnouncerProvider>
      {/* Skip Navigation for Keyboard Accessibility (WCAG 2.4.1) */}
      <SkipNavLink />

      {/* Route change announcements for screen readers (WCAG 2.4.2, 4.1.3) */}
      <RouteAnnouncer />

      {/* Offline Indicator */}
      <OfflineIndicator />

      {/* Cookie consent banner (first visit only) */}
      <CookieConsent />

      <LazyLoadErrorBoundary>
        <Suspense fallback={<FullPageLoader text="Loading page..." />}>
          <Routes>
            {/* Public routes.
                Wrapped in one RouteErrorBoundary layout route rather than
                bare: the boundary used to sit on the dashboard, admin and a
                handful of individual pages, leaving the 13 public/legal/blog
                routes, 5 landings, 5 feature pages and 7 auth routes with none
                at all — a render error on any of them was a white screen
                (US-120). */}
            <Route element={<PublicBoundary />}>
              <Route path="/" element={<Landing />} />
              <Route path="/pricing" element={<Pricing />} />
              <Route path="/press" element={<Press />} />
              <Route path="/privacy" element={<PrivacyPolicy />} />
              <Route path="/terms" element={<TermsOfService />} />
              <Route path="/dmca" element={<DMCAPolicy />} />
              <Route path="/acceptable-use" element={<AcceptableUse />} />
              <Route path="/accessibility" element={<AccessibilityStatement />} />
              <Route path="/cookies" element={<CookiePolicy />} />
              <Route path="/privacy-choices" element={<PrivacyChoices />} />
              <Route path="/blog" element={<Blog />} />
              <Route path="/blog/category/:category" element={<BlogCategory />} />
              <Route path="/blog/:slug" element={<BlogArticle />} />
              <Route path="/p/:slug" element={<PublicPage />} />

              {/* Landing pages */}
              <Route path="/for-real-estate-agents" element={<ForRealEstateAgents />} />
              <Route path="/instagram-bio-for-realtors" element={<InstagramBioForRealtors />} />
              <Route path="/vs/linktree" element={<VsLinktree />} />
              <Route path="/vs/beacons" element={<VsBeacons />} />
              <Route path="/vs/later" element={<VsLater />} />

              {/* Location pages - Dynamic route for all 22+ cities (programmatic SEO) */}
              <Route path="/for/:slug" element={<DynamicLocationPage />} />

              {/* Feature pages */}
              <Route path="/features/property-listings" element={<PropertyListings />} />
              <Route path="/features/lead-capture" element={<LeadCapture />} />
              <Route path="/features/calendar-booking" element={<CalendarBooking />} />
              <Route path="/features/testimonials" element={<TestimonialsFeature />} />
              <Route path="/features/analytics" element={<AnalyticsFeature />} />

              {/* Tools */}
              {/* An explicit route for the 404 document, so the prerender can
                  render it to a file Cloudflare Pages serves with a real 404
                  status. The catch-all below still renders it in the SPA
                  (US-176). */}
              <Route path="/404" element={<NotFound />} />
              <Route path="/tools" element={<ToolsIndex />} />
              <Route path="/tools/instagram-bio-analyzer" element={<InstagramBioAnalyzer />} />
              <Route
                path="/tools/listing-description-generator"
                element={<ListingDescriptionGenerator />}
              />
              <Route
                path="/tools/real-estate-agent-bio-generator"
                element={<AgentBioGenerator />}
              />

              {/* Auth */}
              <Route
                path="/auth/login"
                element={
                  <AuthRouteSEO
                    title="Log in to AgentBio"
                    description="Sign in to your AgentBio account to manage your link-in-bio page, listings and leads."
                  >
                    <Login />
                  </AuthRouteSEO>
                }
              />
              <Route
                path="/auth/register"
                element={
                  <AuthRouteSEO
                    title="Create your AgentBio account"
                    description="Start your AgentBio link-in-bio page for real estate agents. Set up listings, lead capture and booking."
                  >
                    <Register />
                  </AuthRouteSEO>
                }
              />
              <Route
                path="/auth/callback"
                element={
                  <AuthRouteSEO
                    title="Completing sign in"
                    description="AgentBio is finishing your sign-in. This page is part of the authentication flow."
                  >
                    <AuthCallback />
                  </AuthRouteSEO>
                }
              />
              <Route
                path="/auth/forgot-password"
                element={
                  <AuthRouteSEO
                    title="Reset your AgentBio password"
                    description="Request a password reset link for your AgentBio account."
                  >
                    <ForgotPassword />
                  </AuthRouteSEO>
                }
              />
              <Route
                path="/auth/mfa"
                element={
                  <AuthRouteSEO
                    title="Two-factor verification"
                    description="Enter your second factor to finish signing in to AgentBio."
                  >
                    <MFAChallenge />
                  </AuthRouteSEO>
                }
              />
              <Route
                path="/auth/reset-password"
                element={
                  <AuthRouteSEO
                    title="Choose a new password"
                    description="Set a new password for your AgentBio account."
                  >
                    <ResetPassword />
                  </AuthRouteSEO>
                }
              />
              <Route
                path="/auth/sso/callback"
                element={
                  <AuthRouteSEO
                    title="Completing single sign-on"
                    description="AgentBio is finishing your organisation sign-in. This page is part of the SSO flow."
                  >
                    <SSOCallback />
                  </AuthRouteSEO>
                }
              />

              {/* User profiles. Last, so a real route always wins over the
                  username catch-all. */}
              {/* Open house sign-in kiosk. Before the username catch-all. */}
              <Route path="/open-house/:openHouseId" element={<OpenHouseSignIn />} />
              {/* US-425: the Unsubscribe link in the free-tool emails. */}
              <Route path="/unsubscribe" element={<Unsubscribe />} />
              <Route path="/:username/review" element={<SubmitReview />} />
              <Route
                path="/:username/listing/:listingId"
                element={<ProfileRoute page={ListingPage} />}
              />
              <Route path="/:slug" element={<ProfileRoute page={ProfilePage} />} />
            </Route>

            {/* Everything that needs a session. One guard (US-120): this was
                ProtectedRoute here and SecureRoute on /admin, two components
                with different state machines writing the same
                lastVisitedRoute key. */}
            <Route element={<RequireAuth />}>
              {/* US-226: where a team invite email lands. */}
              <Route path="/team/accept" element={<TeamAccept />} />
              <Route
                path="/onboarding/wizard"
                element={
                  <RouteErrorBoundary
                    section="Onboarding"
                    backPath="/dashboard"
                    backLabel="Skip to Dashboard"
                  >
                    <OnboardingWizardPage />
                  </RouteErrorBoundary>
                }
              />

              {/* US-720: outside the layout, so only the sheet is printed. */}
              <Route
                path="/dashboard/open-houses/:openHouseId/print"
                element={
                  <RouteErrorBoundary
                    section="Print"
                    backPath="/dashboard/open-houses"
                    backLabel="Open Houses"
                  >
                    <OpenHousePrint />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="/dashboard"
                element={
                  <RouteErrorBoundary section="Dashboard" backPath="/" backLabel="Home">
                    <DashboardLayout />
                  </RouteErrorBoundary>
                }
              >
                <Route index element={<Overview />} />
                <Route path="listings" element={<Listings />} />
                <Route path="quick-actions" element={<QuickActionsDashboard />} />
                <Route path="leads" element={<Leads />} />
                <Route path="pipeline" element={<Pipeline />} />
                <Route path="clients" element={<Clients />} />
                <Route path="open-houses" element={<OpenHouses />} />
                <Route path="page-builder" element={<PageBuilderEditor />} />
                <Route path="profile" element={<Profile />} />
                <Route path="theme" element={<Theme />} />
                <Route path="links" element={<Links />} />
                <Route path="testimonials" element={<Testimonials />} />
                <Route path="analytics" element={<Analytics />} />
                <Route path="subscription" element={<SubscriptionPage />} />
                <Route path="api-keys" element={<ApiKeysPage />} />
                <Route path="team" element={<TeamPage />} />
                <Route path="settings" element={<Settings />} />
                <Route path="settings/delete-account" element={<DeleteAccount />} />
                <Route path="workflows" element={<WorkflowsListPage />} />
                <Route path="workflows/:workflowId" element={<WorkflowBuilderPage />} />
              </Route>
            </Route>

            {/* Admin — the platform's own tooling, not the agent's. */}
            <Route element={<RequireAuth requireAdmin />}>
              <Route
                path="/admin"
                element={
                  <RouteErrorBoundary
                    section="Admin"
                    backPath="/dashboard"
                    backLabel="Back to Dashboard"
                  >
                    <AdminDashboard />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="/admin/seo"
                element={
                  <RouteErrorBoundary
                    section="SEO Dashboard"
                    backPath="/admin"
                    backLabel="Back to Admin"
                  >
                    <SEODashboard />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="/admin/audit-log"
                element={
                  <RouteErrorBoundary
                    section="Audit Log"
                    backPath="/admin"
                    backLabel="Back to Admin"
                  >
                    <AuditLogPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="/admin/health"
                element={
                  <RouteErrorBoundary
                    section="Platform Health"
                    backPath="/admin"
                    backLabel="Back to Admin"
                  >
                    <HealthDashboard />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="/admin/activation"
                element={
                  <RouteErrorBoundary
                    section="Activation"
                    backPath="/admin"
                    backLabel="Back to Admin"
                  >
                    <ActivationPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="/admin/search-analytics"
                element={
                  <RouteErrorBoundary
                    section="Search Analytics"
                    backPath="/admin"
                    backLabel="Back to Admin"
                  >
                    <SearchAnalyticsPage />
                  </RouteErrorBoundary>
                }
              />
            </Route>

            {/* 404 */}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </LazyLoadErrorBoundary>

      {/* A dialog switches off taps on everything outside it, which would leave a
          toast's Undo dead while one is open (US-716). */}
      <Toaster
        position="top-right"
        richColors
        toastOptions={{ className: 'pointer-events-auto' }}
      />

      {/* Accessibility widget for user preferences (WCAG 1.4.4, 1.4.3, 2.3.3) */}
      <AccessibilityWidget />
    </AnnouncerProvider>
  );
}

export default App;
