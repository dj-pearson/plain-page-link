/**
 * The words a new agent agrees to before we may send them setup emails
 * (US-745), shown at signup and stored as profiles.setup_tips_wording.
 *
 * The text itself is stored, so changing it here does not change what anybody
 * already agreed to. An agent with no stored agreement is never emailed.
 *
 * No Deno globals: the browser bundle and vitest import this too.
 */
export const SETUP_TIPS_WORDING =
  'Email me up to two tips for setting up my page in my first two weeks. I can turn this off in Settings or unsubscribe at any time.';

/** The signup metadata key handle_new_user reads. */
export const SETUP_TIPS_METADATA_KEY = 'setup_tips_wording';

export interface SetupTipsAgreement {
  setup_tips_agreed_at?: string | null;
  notification_preferences?: unknown;
}

/** Agreed, and not turned off since. */
export function wantsSetupTips(profile: SetupTipsAgreement | null | undefined): boolean {
  if (!profile?.setup_tips_agreed_at) return false;
  const preferences = profile.notification_preferences as { setup_tips?: unknown } | null | undefined;
  return preferences?.setup_tips !== 'off';
}
