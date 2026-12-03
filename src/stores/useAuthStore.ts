import { create } from 'zustand';
import { oauthAuthorizeUrl, readReferral } from '@/lib/signupIntent';
import { getAttribution } from '@/lib/attribution';
import { persist } from 'zustand/middleware';
import { supabase } from '@/integrations/supabase/client';
import { logger } from '@/lib/logger';
import { logAuditEvent } from '@/lib/audit';
import type { User, Session } from '@supabase/supabase-js';
import type { Profile, AppRole } from '@/types/database';
import { toProfile } from '@/types/profile';
import type { ProfileRow } from '@/types/profile';
import { fetchOwnProfile } from '@/lib/ownProfile';

// Auth store with Google Sign-In support and Single Sign-Out (SLO)

// BroadcastChannel for cross-tab Single Sign-Out
const AUTH_CHANNEL_NAME = 'agentbio-auth-channel';
let authChannel: BroadcastChannel | null = null;

// Initialize BroadcastChannel if supported
if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
  try {
    authChannel = new BroadcastChannel(AUTH_CHANNEL_NAME);
  } catch (e) {
    logger.warn('BroadcastChannel not available for SLO');
  }
}

// SLO message types
interface SLOMessage {
  type: 'SIGN_OUT' | 'SESSION_REVOKED';
  timestamp: number;
  userId?: string;
}

// Guard so the global listeners (storage event + Supabase auth subscription) are
// only ever registered once, even if initialize() is called multiple times
// (App bootstrap + SSO callback, React StrictMode double-invoke, etc.). Without
// this, each call leaked another subscription that re-fired duplicate profile/
// role fetches on every token refresh.
let authListenersRegistered = false;

// The user whose profile initialize() itself loaded (US-241). supabase-js
// fires INITIAL_SESSION as soon as the listener subscribes, i.e. straight after
// initialize() fetched the same rows; refetching then doubled every cold load's
// profile/role reads. Only that exact case is skipped — when initialize failed,
// or loaded someone else, this does not match and the listener fetches.
let initialProfileUserId: string | null = null;

/** Postgrest's "no row" — the profile genuinely does not exist. */
const NO_ROW = 'PGRST116';

/**
 * The profile to store after a fetch of the owner's row (US-241).
 *
 * A transient error (network, 5xx, timeout) used to land as `profile: null`:
 * the dashboard header lost the agent's name and its copy/share/view links
 * pointed at `/`. Keep what we had for the same user; only "no row" or a
 * different user clears it.
 */
export function profileAfterFetch(
  current: Profile | null,
  result: { data: ProfileRow | null; error: { code?: string } | null },
  userId: string
): Profile | null {
  if (!result.error) return toProfile(result.data);
  if (result.error.code === NO_ROW) return null;
  return current?.id === userId ? current : null;
}

interface AuthState {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  role: AppRole | null;
  isLoading: boolean;
  error: string | null;

  // MFA state
  requiresMFA: boolean;
  mfaVerified: boolean;

  // Actions
  initialize: () => Promise<void>;
  signUp: (email: string, password: string, username: string, fullName?: string) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: (options?: { global?: boolean }) => Promise<void>;
  signOutAllDevices: () => Promise<void>;
  updateProfile: (updates: Partial<Profile>) => Promise<void>;
  refreshProfile: () => Promise<Profile | null>;
  signInWithGoogle: () => Promise<void>;
  signInWithApple: () => Promise<void>;
  clearError: () => void;
  setMFAVerified: (verified: boolean) => void;
  _handleSLOMessage: (message: SLOMessage) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      session: null,
      profile: null,
      role: null,
      isLoading: true,
      error: null,
      requiresMFA: false,
      mfaVerified: false,

      initialize: async () => {
        const { _handleSLOMessage } = get();

        // Claim listener registration synchronously (before any await) so two
        // concurrent initialize() calls can't both register the global listeners.
        const registerListeners = !authListenersRegistered;
        if (registerListeners) {
          authListenersRegistered = true;
        }

        // Set up BroadcastChannel listener for Single Sign-Out (SLO)
        if (authChannel) {
          authChannel.onmessage = (event: MessageEvent<SLOMessage>) => {
            _handleSLOMessage(event.data);
          };
        }

        // Set up localStorage listener for SLO fallback (works in older browsers).
        // Only register once — see authListenersRegistered above.
        if (typeof window !== 'undefined' && registerListeners) {
          window.addEventListener('storage', (event) => {
            if (event.key === 'agentbio-logout' && event.newValue) {
              logger.debug('SLO: Received logout via localStorage event');
              _handleSLOMessage({
                type: 'SIGN_OUT',
                timestamp: parseInt(event.newValue, 10),
              });
            }
          });
        }

        // Check if we already have a valid session from Supabase storage
        // This prevents unnecessary loading states on reload
        const existingSession = await supabase.auth.getSession();

        if (existingSession.data.session) {
          // We have a session, optimistically set user to reduce flicker
          set({
            user: existingSession.data.session.user,
            session: existingSession.data.session,
            isLoading: true, // Still loading profile/role data
          });
        } else {
          set({ isLoading: true });
        }

        try {
          // Get current session (this will also refresh if needed)
          const {
            data: { session },
          } = await supabase.auth.getSession();

          if (session?.user) {
            // Fetch profile and roles in parallel for better performance
            const [profileResult, rolesResult] = await Promise.all([
              fetchOwnProfile(),
              supabase
                .from('user_roles')
                .select('role')
                .eq('user_id', session.user.id)
                .order('role', { ascending: true }),
            ]);

            const role =
              rolesResult.data?.find((r) => r.role === 'admin')?.role ||
              rolesResult.data?.[0]?.role ||
              null;

            const userId = session.user.id;
            // The persisted profile/role may be another user's (a shared
            // machine); they are only kept across a failed read for this one.
            const sameUser = get().profile?.id === userId;
            initialProfileUserId = profileResult.error || rolesResult.error ? null : userId;

            set({
              user: session.user,
              session,
              profile: profileAfterFetch(get().profile, profileResult, userId),
              role: rolesResult.error && sameUser ? get().role : role,
              isLoading: false,
            });
          } else {
            initialProfileUserId = null;
            set({
              user: null,
              session: null,
              profile: null,
              role: null,
              isLoading: false,
            });
          }
        } catch (error: any) {
          initialProfileUserId = null;
          logger.error('Auth initialization error', error);
          set({
            user: null,
            session: null,
            profile: null,
            role: null,
            isLoading: false,
            error: error.message,
          });
        }

        // Set up auth state listener for session changes.
        // Guarded so repeated initialize() calls don't stack duplicate
        // subscriptions that each re-fire profile/role fetches on every event.
        if (!registerListeners) {
          return;
        }

        // NOTE: this callback is synchronous and calls nothing on `supabase`
        // directly. It must stay that way.
        //
        // supabase-js runs every auth-state callback while it holds the
        // `lock:sb-api-auth-token` Web Lock. Any supabase call inside the
        // callback needs an access token, which takes the same lock, so an
        // `await supabase.from(...)` here never resolves and the lock is never
        // released. Web Locks are origin-wide, so one page that deadlocks this
        // way starves every other agentbio.net tab for as long as it stays
        // open: RequireAuth's getSession() hangs on "Verifying session...",
        // Login's store never sets `user` and its button sits on "Signing
        // in...", and nothing recovers short of closing the poisoned tab.
        // Verified in production with navigator.locks.query(): one held lock,
        // one permanently pending waiter, holder in another tab.
        //
        // setTimeout(..., 0) is the documented escape: it runs the fetches on a
        // later task, after supabase-js has released the lock.
        supabase.auth.onAuthStateChange((event, session) => {
          logger.authEvent(event, session?.user?.id);

          if (event === 'SIGNED_OUT') {
            set({
              session: null,
              user: null,
              profile: null,
              role: null,
            });
            return;
          }

          // US-256: auth-js fires SIGNED_IN on every tab-visibility change and
          // TOKEN_REFRESHED hourly, for the user who is already signed in.
          // Writing a fresh `user` object then re-ran every effect keyed on
          // `user` (Theme and the display settings reset unsaved edits from the
          // profile) and refetched the profile and roles for nothing. For the
          // same user only the session (new tokens) changes; the user reference
          // is kept. USER_UPDATED is a real change and still applies.
          const current = get().user;
          const sameUser = !!session?.user && current?.id === session.user.id;

          if (event === 'TOKEN_REFRESHED') {
            set(sameUser ? { session } : { session, user: session?.user ?? null });
            return;
          }

          if (event === 'SIGNED_IN' && sameUser && get().profile?.id === current?.id) {
            set({ session });
            return;
          }

          set(
            sameUser && event !== 'USER_UPDATED'
              ? { session }
              : { session, user: session?.user ?? null }
          );

          if (!session?.user) {
            set({ profile: null, role: null });
            return;
          }

          const userId = session.user.id;

          // initialize() has just read these rows for this user (US-241).
          if (event === 'INITIAL_SESSION' && initialProfileUserId === userId) {
            initialProfileUserId = null;
            if (get().profile?.id === userId) return;
          }
          initialProfileUserId = null;

          setTimeout(async () => {
            try {
              const [profileResult, rolesResult] = await Promise.all([
                fetchOwnProfile(),
                supabase
                  .from('user_roles')
                  .select('role')
                  .eq('user_id', userId)
                  .order('role', { ascending: true }),
              ]);

              // The session can have changed while this was queued (a fast
              // sign-out, or a sign-in as someone else). Dropping a stale
              // result beats writing another user's profile into the store.
              if (get().user?.id !== userId) return;

              const role =
                rolesResult.data?.find((r) => r.role === 'admin')?.role ||
                rolesResult.data?.[0]?.role ||
                null;
              // US-241: a transient failure keeps what the store had.
              const sameUser = get().profile?.id === userId;
              set({
                profile: profileAfterFetch(get().profile, profileResult, userId),
                role: rolesResult.error && sameUser ? get().role : role,
              });
            } catch (error) {
              logger.error('Error fetching user data in auth state listener', error);
            }
          }, 0);
        });
      },

      signUp: async (email: string, password: string, username: string, fullName?: string) => {
        set({ isLoading: true, error: null });
        const referral = readReferral();
        const signupSource = getAttribution()?.utm_source;

        try {
          const { data, error } = await supabase.auth.signUp({
            email,
            password,
            options: {
              data: {
                username,
                full_name: fullName || '',
                // US-232: handle_new_user records these on the profile; it
                // ignores a ref that names no real profile.
                ...(referral ? { ref: referral.ref } : {}),
                ...(referral?.source || signupSource
                  ? { signup_source: referral?.source ?? signupSource }
                  : {}),
              },
              emailRedirectTo: `${window.location.origin}/`,
            },
          });

          if (error) throw error;

          // If user was created and we have a session, wait for profile to be created by DB trigger
          // The handle_new_user trigger creates the profile, but there's a race condition
          if (data.user && data.session) {
            let profile: Profile | null = null;
            let role: AppRole | null = null;

            // Retry fetching profile with exponential backoff (trigger may not have completed yet)
            const maxRetries = 5;
            const baseDelay = 100; // Start with 100ms

            for (let attempt = 0; attempt < maxRetries; attempt++) {
              const [profileResult, rolesResult] = await Promise.all([
                fetchOwnProfile(),
                supabase
                  .from('user_roles')
                  .select('role')
                  .eq('user_id', data.user.id)
                  .order('role', { ascending: true }),
              ]);

              if (profileResult.data) {
                profile = toProfile(profileResult.data);
                role =
                  rolesResult.data?.find((r) => r.role === 'admin')?.role ||
                  rolesResult.data?.[0]?.role ||
                  null;
                break;
              }

              // Wait before retrying (exponential backoff: 100ms, 200ms, 400ms, 800ms, 1600ms)
              if (attempt < maxRetries - 1) {
                await new Promise((resolve) =>
                  setTimeout(resolve, baseDelay * Math.pow(2, attempt))
                );
              }
            }

            set({
              user: data.user,
              session: data.session,
              profile,
              role,
              isLoading: false,
            });

            // No sample data on signup (US-109).
            //
            // It inserted 4 listings against a free limit of 3, so the agent's
            // FIRST REAL listing was refused with "Upgrade required"; 4 fake
            // testimonials with is_published: true — "Robert & Lisa Thompson…
            // Highly recommend!" — on a real licensed agent's public page,
            // which is a fabricated review attributed to them; and 5 fake
            // leads in their CRM.
            //
            // It also only ran when signup returned a session, i.e. when email
            // confirmation is off. Register.tsx uses the OTP flow, so in the
            // current configuration this branch never executed at all — the
            // damage was latent, not observed. Demo content is still available
            // deliberately, from the admin SampleDataManager.
          } else {
            // Email confirmation required - no session yet
            set({
              user: data.user,
              session: data.session,
              isLoading: false,
            });
          }
        } catch (error: any) {
          set({
            error: error.message,
            isLoading: false,
          });
          throw error;
        }
      },

      signIn: async (email: string, password: string) => {
        set({ isLoading: true, error: null, requiresMFA: false, mfaVerified: false });

        try {
          const { data, error } = await supabase.auth.signInWithPassword({
            email,
            password,
          });

          if (error) throw error;

          // Fetch profile, roles, and MFA settings in parallel for better performance
          const [profileResult, rolesResult, mfaResult] = await Promise.all([
            fetchOwnProfile(),
            supabase
              .from('user_roles')
              .select('role')
              .eq('user_id', data.user.id)
              .order('role', { ascending: true }),
            supabase
              .from('user_mfa_settings')
              .select('mfa_enabled, verified_at')
              .eq('user_id', data.user.id)
              .maybeSingle(),
          ]);

          const role =
            rolesResult.data?.find((r) => r.role === 'admin')?.role ||
            rolesResult.data?.[0]?.role ||
            null;

          // Audit the successful credential authentication (fire-and-forget)
          logAuditEvent('login', {
            resourceType: 'auth',
            resourceId: data.user.id,
          });

          // US-085: whether a second factor is outstanding is read from the
          // TOKEN, not decided here. signInWithPassword returns an aal1
          // session; only mfa.verify() upgrades it to aal2, and RLS keyed on
          // the `aal` claim is what actually refuses the pre-challenge token.
          // The flags below drive routing only — setting mfaVerified from a
          // console no longer buys access to anything.
          // Isolated: getAuthenticatorAssuranceLevel decodes the access token,
          // so anything that is not a well-formed JWT makes it throw. Left
          // unguarded it took the whole sign-in into the catch below and the
          // user simply stayed on the login page with an error — which is what
          // has been happening to tests/e2e/auth.spec.ts since US-085, unnoticed
          // because nothing runs that suite (US-090).
          //
          // Defaulting to "no native challenge" is safe HERE and only here:
          // these flags drive routing, and the actual protection is the `aal`
          // claim in the token, which RLS checks. A user who genuinely needs a
          // second factor still holds an aal1 token and still cannot read
          // anything the aal2 policies guard.
          let needsNativeChallenge = false;
          try {
            const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
            needsNativeChallenge = aal?.nextLevel === 'aal2' && aal?.currentLevel === 'aal1';
          } catch (aalError) {
            logger.warn('Could not read the session assurance level', {
              error: aalError instanceof Error ? aalError.message : String(aalError),
            });
          }

          // A user still enrolled under the pre-US-085 system has no native
          // factor yet, so the token cannot ask for one. They are routed to
          // the same challenge screen, which migrates them (see
          // useNativeMFA.migrateLegacyFactor).
          const hasLegacyFactor = !!(mfaResult.data?.mfa_enabled && mfaResult.data?.verified_at);

          if (needsNativeChallenge || hasLegacyFactor) {
            // Second factor outstanding — route to the challenge. The session
            // is real but is aal1, which is exactly what it should be.
            set({
              user: data.user,
              session: data.session,
              profile: toProfile(profileResult.data),
              role: role,
              isLoading: false,
              requiresMFA: true,
              mfaVerified: false,
            });
          } else {
            // No MFA required - grant full access
            set({
              user: data.user,
              session: data.session,
              profile: toProfile(profileResult.data),
              role: role,
              isLoading: false,
              requiresMFA: false,
              mfaVerified: true,
            });
          }
        } catch (error: any) {
          set({
            error: error.message,
            isLoading: false,
          });
          throw error;
        }
      },

      signInWithGoogle: async () => {
        set({ isLoading: true, error: null });

        try {
          // Use oauth-proxy edge function to bypass GOTRUE_SITE_URL limitation
          // Flow: Frontend → oauth-proxy → Google → oauth-proxy callback → /auth/callback
          const functionsUrl = import.meta.env.VITE_FUNCTIONS_URL;
          const lastRoute = localStorage.getItem('lastVisitedRoute') || '/dashboard';

          if (functionsUrl) {
            // Self-hosted: use oauth-proxy edge function
            // US-594: with the referral, so a social signup is attributed.
            const oauthUrl = oauthAuthorizeUrl(
              functionsUrl,
              'google',
              lastRoute,
              readReferral(),
              getAttribution()?.utm_source
            );
            window.location.href = oauthUrl;
          } else {
            // Fallback: use standard Supabase OAuth (for hosted Supabase)
            const callbackUrl = `${window.location.origin}/auth/callback`;
            const { error } = await supabase.auth.signInWithOAuth({
              provider: 'google',
              options: {
                redirectTo: callbackUrl,
                queryParams: {
                  access_type: 'offline',
                  prompt: 'consent',
                },
              },
            });
            if (error) throw error;
          }

          set({ isLoading: false });
        } catch (error: any) {
          set({
            error: error.message,
            isLoading: false,
          });
          throw error;
        }
      },

      signInWithApple: async () => {
        set({ isLoading: true, error: null });

        try {
          // Use oauth-proxy edge function to bypass GOTRUE_SITE_URL limitation
          const functionsUrl = import.meta.env.VITE_FUNCTIONS_URL;
          const lastRoute = localStorage.getItem('lastVisitedRoute') || '/dashboard';

          if (functionsUrl) {
            // Self-hosted: use oauth-proxy edge function
            // US-594: with the referral, so a social signup is attributed.
            const oauthUrl = oauthAuthorizeUrl(
              functionsUrl,
              'apple',
              lastRoute,
              readReferral(),
              getAttribution()?.utm_source
            );
            window.location.href = oauthUrl;
          } else {
            // Fallback: use standard Supabase OAuth (for hosted Supabase)
            const callbackUrl = `${window.location.origin}/auth/callback`;
            const { error } = await supabase.auth.signInWithOAuth({
              provider: 'apple',
              options: {
                redirectTo: callbackUrl,
              },
            });
            if (error) throw error;
          }

          set({ isLoading: false });
        } catch (error: any) {
          set({
            error: error.message,
            isLoading: false,
          });
          throw error;
        }
      },

      signOut: async (options?: { global?: boolean }) => {
        const { user } = get();
        set({ isLoading: true });

        try {
          // Audit the logout while the session is still valid (fire-and-forget)
          if (user?.id) {
            logAuditEvent('logout', {
              resourceType: 'auth',
              resourceId: user.id,
            });
          }

          // Sign out from Supabase (optionally from all devices)
          await supabase.auth.signOut({ scope: options?.global ? 'global' : 'local' });

          // Broadcast logout event to other tabs via BroadcastChannel
          if (authChannel) {
            const message: SLOMessage = {
              type: 'SIGN_OUT',
              timestamp: Date.now(),
              userId: user?.id,
            };
            authChannel.postMessage(message);
          }

          // Also use localStorage event for fallback cross-tab sync
          // This works even if BroadcastChannel is not supported
          localStorage.setItem('agentbio-logout', Date.now().toString());
          localStorage.removeItem('agentbio-logout');

          set({
            user: null,
            session: null,
            profile: null,
            role: null,
            isLoading: false,
            error: null,
            requiresMFA: false,
            mfaVerified: false,
          });
        } catch (error: any) {
          logger.error('Sign out error', error);
          set({ isLoading: false });
        }
      },

      signOutAllDevices: async () => {
        const { user } = get();
        set({ isLoading: true });

        try {
          // Sign out from all devices using Supabase global scope
          await supabase.auth.signOut({ scope: 'global' });

          // Broadcast logout event to other tabs
          if (authChannel) {
            const message: SLOMessage = {
              type: 'SIGN_OUT',
              timestamp: Date.now(),
              userId: user?.id,
            };
            authChannel.postMessage(message);
          }

          // Fallback localStorage event
          localStorage.setItem('agentbio-logout', Date.now().toString());
          localStorage.removeItem('agentbio-logout');

          set({
            user: null,
            session: null,
            profile: null,
            role: null,
            isLoading: false,
            error: null,
            requiresMFA: false,
            mfaVerified: false,
          });
        } catch (error: any) {
          logger.error('Sign out all devices error', error);
          set({ isLoading: false });
        }
      },

      _handleSLOMessage: (message: SLOMessage) => {
        const { user } = get();

        // Only handle if we have a session and message is for our user or all users
        if (user && (message.userId === user.id || !message.userId)) {
          logger.debug('SLO: Received logout broadcast from another tab');
          // Clear local state without re-calling Supabase signOut
          // to avoid infinite broadcast loop
          set({
            user: null,
            session: null,
            profile: null,
            role: null,
            isLoading: false,
            error: null,
            requiresMFA: false,
            mfaVerified: false,
          });
        }
      },

      updateProfile: async (updates: Partial<Profile>) => {
        const { user } = get();
        if (!user) throw new Error('Not authenticated');

        set({ isLoading: true, error: null });

        try {
          // profiles.phone holds ciphertext only (US-705). Onboarding saves a
          // typed phone through here, so seal it for this row before writing.
          let row = updates;
          // Loaded on demand: the store is in the entry bundle, pii is not.
          if (typeof updates.phone === 'string' && updates.phone !== '') {
            const { encryptPII, isEncryptedPII } = await import('@/lib/pii');
            if (!isEncryptedPII(updates.phone)) {
              row = {
                ...updates,
                phone: await encryptPII(updates.phone, { field: 'profiles.phone', rowId: user.id }),
              };
            }
          }

          const { error: updateError } = await supabase
            .from('profiles')
            .update(row)
            .eq('id', user.id)
            .select('id')
            .single();

          if (updateError) throw updateError;

          // US-235: the saved row is read back through get_own_profile — a
          // bare .select() asks for private columns authenticated cannot read.
          const { data, error } = await fetchOwnProfile();
          if (error) throw error;

          set({
            profile: toProfile(data),
            isLoading: false,
          });
        } catch (error: any) {
          set({
            error: error.message,
            isLoading: false,
          });
          throw error;
        }
      },

      /**
       * Re-read the owner's row into the store (US-241). Anything that writes
       * `profiles` outside updateProfile — the username card on Settings —
       * calls this, or the header's copy/share/view links keep the old name.
       * Never throws; a failed read keeps the profile the store had.
       */
      refreshProfile: async () => {
        const userId = get().user?.id;
        if (!userId) return null;
        try {
          const result = await fetchOwnProfile();
          if (get().user?.id !== userId) return get().profile;
          const profile = profileAfterFetch(get().profile, result, userId);
          set({ profile });
          return profile;
        } catch (error) {
          logger.error('Error refreshing profile', error);
          return get().profile;
        }
      },

      clearError: () => {
        set({ error: null });
      },

      setMFAVerified: (verified: boolean) => {
        set({
          mfaVerified: verified,
          requiresMFA: !verified,
        });
      },
    }),
    {
      name: 'auth-storage',
      partialize: (state) => ({
        // Only persist non-sensitive metadata for faster initial load
        // Supabase handles actual session/token storage
        profile: state.profile,
        role: state.role,
      }),
    }
  )
);
