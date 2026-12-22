/**
 * Asks once whether clients' details are being kept back from this session
 * (US-738). With the database's own rule in force the lists come back empty, so
 * no function is ever asked about a client and none would say why.
 *
 * Only a session that has a second factor and has not completed it asks, and
 * the answer comes from pii-crypto naming no leads: until the rule is applied
 * it says yes and nothing is shown.
 */
import { useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { callEdgeFunction } from '@/lib/edgeFunctions';
import { useSecondFactorNeeded } from '@/lib/secondFactor';

export function useSecondFactorCheck(): boolean {
  const needed = useSecondFactorNeeded((s) => s.needed);
  useEffect(() => {
    void (async () => {
      try {
        const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (data?.nextLevel !== 'aal2' || data.currentLevel === 'aal2') {
          useSecondFactorNeeded.getState().setNeeded(false);
          return;
        }
        // callEdgeFunction records the refusal.
        await callEdgeFunction('pii-crypto', {
          body: { op: 'decrypt_leads', leadIds: [] },
          auth: true,
        });
      } catch {
        // Not known: whatever is refused later says so itself.
      }
    })();
  }, []);
  return needed;
}
