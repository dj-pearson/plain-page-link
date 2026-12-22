/**
 * Whether the server is keeping clients' details back until this session has
 * completed two-step sign-in (US-738). A list the database empties and a detail
 * pii-crypto refuses both look like "nothing here", so the dashboard says why.
 */
import { create } from 'zustand';

/** The code a function answers with; see supabase/functions/_shared/second-factor.ts. */
export const SECOND_FACTOR_CODE = 'AUTH_MFA_REQUIRED';

interface SecondFactorState {
  needed: boolean;
  setNeeded: (needed: boolean) => void;
}

export const useSecondFactorNeeded = create<SecondFactorState>((set) => ({
  needed: false,
  setNeeded: (needed) => set({ needed }),
}));
