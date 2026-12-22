/**
 * The steps of the profile-completion checklist (US-487), and which comes next.
 *
 * One source for two readers: the dashboard widget, through
 * src/lib/profileCompletion.ts, and the setup emails sent by
 * scheduled-maintenance (US-702). It lives here because the functions container
 * holds only supabase/functions. No Deno globals and no imports.
 *
 * Until US-487 the widget could read 100% and hide itself while the page was
 * still unpublished, and an unpublished page shows a visitor nothing at all.
 */

export type CompletionStepId =
  | 'avatar'
  | 'bio'
  | 'contact'
  | 'listings'
  | 'share-link'
  | 'clients'
  | 'service-areas'
  | 'testimonials'
  | 'brokerage-logo'
  | 'links'
  | 'theme'
  | 'publish';

export interface CompletionStep {
  id: CompletionStepId;
  label: string;
  description: string;
  completed: boolean;
  link: string;
  priority: 'high' | 'medium' | 'low';
}

/** The profile columns the steps read. */
export interface CompletionProfile {
  avatar_url: string | null;
  bio: string | null;
  phone: string | null;
  email_display: string | null;
  theme: string | null;
  brokerage_logo: string | null;
  service_cities: string[] | null;
  service_zip_codes: string[] | null;
  is_published: boolean | null;
}

export interface CompletionCounts {
  listings: number;
  testimonials: number;
  links: number;
  /**
   * Clients the agent added or imported; one made from a lead does not count.
   * Null when it could not be told, which leaves the step out. So does a null
   * linkCopied.
   */
  clients: number | null;
  /** Whether they have copied or shared the link to their page (US-701). */
  linkCopied: boolean | null;
}

function hasText(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function buildCompletionSteps(
  profile: CompletionProfile,
  counts: CompletionCounts
): CompletionStep[] {
  const serviceAreas =
    (profile.service_cities?.length ?? 0) + (profile.service_zip_codes?.length ?? 0);

  const steps: (CompletionStep | false)[] = [
    {
      id: 'avatar',
      label: 'Add profile photo',
      description: 'Upload a professional headshot',
      completed: hasText(profile.avatar_url),
      link: '/dashboard/profile',
      priority: 'high',
    },
    {
      id: 'bio',
      label: 'Write your bio',
      description: 'Tell visitors about your experience',
      completed: !!profile.bio && profile.bio.length > 50,
      link: '/dashboard/profile',
      priority: 'high',
    },
    {
      id: 'contact',
      label: 'Add contact info',
      description: 'Phone and email for leads',
      completed: hasText(profile.phone) || hasText(profile.email_display),
      link: '/dashboard/profile?tab=contact',
      priority: 'high',
    },
    {
      id: 'listings',
      label: 'Add your first listing',
      description: "Showcase properties you're selling",
      completed: counts.listings > 0,
      link: '/dashboard/listings',
      priority: 'medium',
    },
    counts.linkCopied !== null && {
      id: 'share-link',
      label: 'Copy your page link',
      description: 'Put it in your bio, email signature and texts',
      completed: counts.linkCopied,
      link: '/dashboard/settings#page-link',
      priority: 'medium',
    },
    counts.clients !== null && {
      id: 'clients',
      label: 'Bring in your past clients',
      description: 'Import a spreadsheet, or add them one at a time',
      completed: counts.clients > 0,
      link: '/dashboard/clients',
      priority: 'medium',
    },
    {
      id: 'service-areas',
      label: 'Add service areas',
      description: 'The cities and ZIP codes you work in',
      completed: serviceAreas > 0,
      link: '/dashboard/profile?tab=service',
      priority: 'medium',
    },
    {
      id: 'testimonials',
      label: 'Add testimonials',
      description: 'Build trust with client reviews',
      completed: counts.testimonials > 0,
      link: '/dashboard/testimonials',
      priority: 'medium',
    },
    {
      id: 'brokerage-logo',
      label: 'Add your brokerage logo',
      description: 'Shown beside your name on your page',
      completed: hasText(profile.brokerage_logo),
      link: '/dashboard/profile?tab=professional',
      priority: 'low',
    },
    {
      id: 'links',
      label: 'Add custom links',
      description: 'Link to your website and social',
      completed: counts.links > 0,
      link: '/dashboard/links',
      priority: 'low',
    },
    {
      id: 'theme',
      label: 'Customize theme',
      description: 'Match your brand colors',
      completed: !!profile.theme,
      link: '/dashboard/theme',
      priority: 'low',
    },
    {
      // Only `true` is live: RLS compares is_published = true, so NULL is
      // hidden from visitors exactly like false.
      id: 'publish',
      label: 'Publish your page',
      description: 'Visitors see nothing until your page is live',
      completed: profile.is_published === true,
      link: '/dashboard/settings#publish',
      priority: 'high',
    },
  ];
  return steps.filter((step) => step !== false);
}

/**
 * The step to suggest next: the first unfinished high-priority one, else the
 * first unfinished step. Publishing is high priority but listed last, so it is
 * suggested once the photo, bio and contact details are in — not before an
 * agent has anything worth showing.
 */
export function nextCompletionStep(steps: CompletionStep[]): CompletionStep | undefined {
  return (
    steps.find((s) => s.priority === 'high' && !s.completed) ?? steps.find((s) => !s.completed)
  );
}
