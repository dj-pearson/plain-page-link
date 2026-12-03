import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { edgeFunctions } from '@/lib/edgeFunctions';
import { useAuthStore } from '@/stores/useAuthStore';
import { SSO_CONFIG_COLUMNS } from '@/lib/ssoConfigColumns';
import type { Database } from '@/integrations/supabase/types';

type SSOConfigRow = Database['public']['Tables']['enterprise_sso_config']['Row'];

/**
 * A row from `enterprise_sso_config`.
 *
 * Restated by hand this omitted `oidc_client_secret`, `saml_name_id_format`,
 * `organization_id` and `created_by` — all real columns — and typed
 * `default_role`, `auto_provision_users`, `active`, `created_at` and
 * `updated_at` non-nullable when the schema allows null. SSOConfigForm assigns
 * oidc_client_secret onto a Partial<SSOConfig>, which TypeScript rejected
 * while JavaScript happily carried it to the insert; the value was saved, but
 * nothing type-checked the path that saves it.
 *
 * `sso_provider` and `default_role` are plain text columns; the unions are the
 * app's convention and are applied at the read boundary below.
 */
export type SSOConfig = Omit<
  SSOConfigRow,
  'sso_provider' | 'default_role' | 'attribute_mappings' | 'oidc_client_secret'
> & {
  sso_provider: 'saml' | 'oidc' | 'azure_ad' | 'okta' | 'google_workspace';
  default_role: 'user' | 'admin' | null;
  attribute_mappings: Record<string, string> | null;
};

/**
 * US-714: the client secret is never read back, and is not written with the
 * row: a non-empty `oidc_client_secret` here is handed to the
 * sso-config-secret edge function, which seals it. Leave it out (or empty) to
 * keep the saved one.
 */
type SecretInput = { oidc_client_secret?: string };

/** The columns a caller may supply when creating a config. */
export type NewSSOConfig = Omit<
  Database['public']['Tables']['enterprise_sso_config']['Insert'],
  'created_by' | 'oidc_client_secret' | 'oidc_client_secret_set'
> &
  SecretInput;

/** The columns a caller may change on an existing config. */
export type SSOConfigUpdate = Omit<
  Database['public']['Tables']['enterprise_sso_config']['Update'],
  'oidc_client_secret' | 'oidc_client_secret_set'
> &
  SecretInput;

/** Split the secret off a row write. */
export function splitSecret<T extends SecretInput>(
  input: T
): { row: Omit<T, 'oidc_client_secret'>; secret: string | null } {
  const { oidc_client_secret, ...row } = input;
  const secret =
    typeof oidc_client_secret === 'string' && oidc_client_secret.trim()
      ? oidc_client_secret.trim()
      : null;
  return { row, secret };
}

/** Seal and store a config's client secret (admins only, server-side). */
export async function saveSSOClientSecret(configId: string, secret: string): Promise<void> {
  const response = await edgeFunctions.invoke('sso-config-secret', { body: { configId, secret } });
  if (response.error) throw new Error(response.error.message);
}

export interface SSOAuditLog {
  id: string;
  config_id: string;
  user_id?: string;
  event_type: string;
  event_details: Record<string, unknown>;
  ip_address?: string;
  user_agent?: string;
  created_at: string;
}

export interface SSOInitiateResponse {
  ssoAvailable: boolean;
  provider?: string;
  organizationName?: string;
  authUrl?: string;
  requestId?: string;
  message?: string;
}

export interface SSOCallbackResponse {
  success: boolean;
  userId?: string;
  email?: string;
  redirectUrl?: string;
  error?: string;
}

export function useSSO() {
  const user = useAuthStore((s) => s.user);
  const role = useAuthStore((s) => s.role);
  const queryClient = useQueryClient();
  const isAdmin = role === 'admin';

  // Fetch all SSO configs (admin only)
  const {
    data: ssoConfigs,
    isLoading: isLoadingConfigs,
    error: configsError,
    refetch: refetchConfigs,
  } = useQuery({
    queryKey: ['sso-configs'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('enterprise_sso_config')
        .select(SSO_CONFIG_COLUMNS)
        .order('created_at', { ascending: false });

      if (error) throw error;
      return data as unknown as SSOConfig[];
    },
    enabled: isAdmin,
  });

  // Fetch SSO audit logs (admin only)
  const {
    data: auditLogs,
    isLoading: isLoadingLogs,
    refetch: refetchLogs,
  } = useQuery({
    queryKey: ['sso-audit-logs'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('sso_audit_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);

      if (error) throw error;
      return data as SSOAuditLog[];
    },
    enabled: isAdmin,
  });

  // Check if SSO is available for an email domain
  const checkSSOAvailability = useMutation({
    mutationFn: async (email: string): Promise<SSOInitiateResponse> => {
      const response = await edgeFunctions.invoke('sso-initiate', {
        body: { email },
      });

      if (response.error) throw new Error(response.error.message);
      return response.data as SSOInitiateResponse;
    },
  });

  // Initiate SSO login
  const initiateSSOLogin = useMutation({
    mutationFn: async ({
      email,
      redirectUri,
    }: {
      email: string;
      redirectUri?: string;
    }): Promise<SSOInitiateResponse> => {
      const response = await edgeFunctions.invoke('sso-initiate', {
        body: { email, redirectUri },
      });

      if (response.error) throw new Error(response.error.message);

      const data = response.data as SSOInitiateResponse;

      // Store the state/requestId in sessionStorage for CSRF validation
      // This will be verified when the callback is received
      if (data.requestId) {
        sessionStorage.setItem('sso_oauth_state', data.requestId);
        sessionStorage.setItem('sso_oauth_timestamp', Date.now().toString());
      }

      return data;
    },
  });

  // Handle SSO callback
  const handleSSOCallback = useMutation({
    mutationFn: async (params: {
      SAMLResponse?: string;
      RelayState?: string;
      code?: string;
      state?: string;
      error?: string;
      error_description?: string;
    }): Promise<SSOCallbackResponse> => {
      const response = await edgeFunctions.invoke('sso-callback', {
        body: params,
      });

      if (response.error) throw new Error(response.error.message);
      return response.data as SSOCallbackResponse;
    },
  });

  // Create SSO config (admin only)
  const createSSOConfig = useMutation({
    mutationFn: async (config: NewSSOConfig) => {
      if (!user?.id) throw new Error('Not authenticated');
      const { row, secret } = splitSecret(config);

      const { data, error } = await supabase
        .from('enterprise_sso_config')
        .insert({
          ...row,
          created_by: user.id,
        })
        .select(SSO_CONFIG_COLUMNS)
        .single();

      if (error) throw error;
      const created = data as unknown as SSOConfig;
      if (secret) {
        try {
          await saveSSOClientSecret(created.id, secret);
        } catch {
          // Do not leave a connection with no secret behind: a retry would
          // create a second one for the same domain.
          await supabase.from('enterprise_sso_config').delete().eq('id', created.id);
          throw new Error(
            'The client secret could not be saved, so the SSO connection was not created. Please try again.'
          );
        }
      }
      return created;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sso-configs'] });
    },
  });

  // Update SSO config (admin only)
  const updateSSOConfig = useMutation({
    mutationFn: async ({ id, updates }: { id: string; updates: SSOConfigUpdate }) => {
      const { row, secret } = splitSecret(updates);
      const { data, error } = await supabase
        .from('enterprise_sso_config')
        .update(row)
        .eq('id', id)
        .select(SSO_CONFIG_COLUMNS)
        .single();

      if (error) throw error;
      if (secret) {
        try {
          await saveSSOClientSecret(id, secret);
        } catch {
          throw new Error(
            'The other settings were saved, but the client secret was not. Please enter it again.'
          );
        }
      }
      return data as unknown as SSOConfig;
    },
    // The row may have changed even when the secret failed.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['sso-configs'] });
    },
  });

  // Delete SSO config (admin only)
  const deleteSSOConfig = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('enterprise_sso_config').delete().eq('id', id);

      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sso-configs'] });
    },
  });

  // Toggle SSO config active status
  const toggleSSOConfig = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { data, error } = await supabase
        .from('enterprise_sso_config')
        .update({ active })
        .eq('id', id)
        .select(SSO_CONFIG_COLUMNS)
        .single();

      if (error) throw error;
      return data as unknown as SSOConfig;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sso-configs'] });
    },
  });

  // Get SSO config by domain
  const getSSOConfigByDomain = async (domain: string): Promise<SSOConfig | null> => {
    const { data, error } = await supabase
      .from('enterprise_sso_config')
      .select(SSO_CONFIG_COLUMNS)
      .eq('organization_domain', domain)
      .eq('active', true)
      .single();

    if (error) return null;
    return data as unknown as SSOConfig;
  };

  /**
   * Validate the OAuth state parameter to prevent CSRF attacks
   * @param state - The state parameter received from the IdP callback
   * @returns true if valid, throws error if invalid
   */
  const validateSSOState = (state: string | null): boolean => {
    const storedState = sessionStorage.getItem('sso_oauth_state');
    const storedTimestamp = sessionStorage.getItem('sso_oauth_timestamp');

    // Clear stored state after validation attempt (one-time use)
    sessionStorage.removeItem('sso_oauth_state');
    sessionStorage.removeItem('sso_oauth_timestamp');

    // State must match
    if (!state || !storedState || state !== storedState) {
      throw new Error('Invalid SSO state - possible CSRF attack detected');
    }

    // State must not be expired (15 minute timeout)
    if (storedTimestamp) {
      const elapsed = Date.now() - parseInt(storedTimestamp, 10);
      const maxAge = 15 * 60 * 1000; // 15 minutes
      if (elapsed > maxAge) {
        throw new Error('SSO request expired - please try again');
      }
    }

    return true;
  };

  /**
   * Clear any stored SSO state (e.g., on logout or error)
   */
  const clearSSOState = () => {
    sessionStorage.removeItem('sso_oauth_state');
    sessionStorage.removeItem('sso_oauth_timestamp');
  };

  return {
    // State
    ssoConfigs,
    auditLogs,
    isLoading: isLoadingConfigs || isLoadingLogs,
    error: configsError,
    isAdmin,

    // Auth Actions
    checkSSOAvailability,
    initiateSSOLogin,
    handleSSOCallback,

    // Admin Actions
    createSSOConfig,
    updateSSOConfig,
    deleteSSOConfig,
    toggleSSOConfig,
    refetchConfigs,
    refetchLogs,

    // Utilities
    getSSOConfigByDomain,
    validateSSOState,
    clearSSOState,
  };
}
