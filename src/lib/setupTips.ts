import type { User } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { logger } from '@/lib/logger';
import type { Profile } from '@/types/profile';
import { SETUP_TIPS_WORDING } from '../../supabase/functions/_shared/setup-tips-consent';

/**
 * Records the signed-in agent's answer about setup emails (US-745): agreeing is
 * stored with the time and the words shown. Resolves false when it was not
 * saved, which leaves the agent un-emailed; it never throws, because no signup
 * may fail over it.
 */
export async function saveSetupTips(on: boolean): Promise<boolean> {
  try {
    const { error } = await supabase.rpc('set_setup_tips', {
      p_on: on,
      p_wording: on ? SETUP_TIPS_WORDING : undefined,
    });
    if (!error) return true;
    logger.warn('Setup tips setting not saved', { code: error.code, message: error.message });
  } catch (error) {
    logger.warn('Setup tips setting not saved', { message: String(error) });
  }
  return false;
}

/**
 * Whether the setup wizard shows the box. Signing up with Google or Apple skips
 * the form that has it. Not before the database can record the answer (the
 * column is missing from the row), and not once they have agreed.
 */
export function shouldAskSetupTips(
  user: Pick<User, 'app_metadata'> | null,
  profile: Pick<Profile, 'setup_tips_agreed_at'> | null
): boolean {
  const provider = user?.app_metadata?.provider;
  return (provider === 'google' || provider === 'apple') && profile?.setup_tips_agreed_at === null;
}
