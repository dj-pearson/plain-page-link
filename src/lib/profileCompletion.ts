/**
 * The dashboard's profile-completion checklist (US-487).
 *
 * The steps themselves are in supabase/functions/_shared/profile-completion.ts,
 * which the setup emails (US-702) read too, so the widget and the email cannot
 * name different next steps.
 */
export {
  buildCompletionSteps,
  nextCompletionStep,
  type CompletionCounts,
  type CompletionProfile,
  type CompletionStep,
} from '../../supabase/functions/_shared/profile-completion';

/** Profile form tabs a checklist step may open directly with `?tab=`. */
export const PROFILE_TABS = [
  'basic',
  'professional',
  'contact',
  'service',
  'social',
  'seo',
] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];

/** The tab named by `?tab=` in a query string, or 'basic' for anything else. */
export function profileTabFromSearch(search: string): ProfileTab {
  const requested = new URLSearchParams(search).get('tab');
  return (PROFILE_TABS as readonly string[]).includes(requested ?? '')
    ? (requested as ProfileTab)
    : 'basic';
}
