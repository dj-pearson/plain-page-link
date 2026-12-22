/**
 * What an agent sets up before AgentBio can email their clients (US-703): the
 * postal address every marketing email must carry, and each client's consent.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { callEdgeFunction } from '@/lib/edgeFunctions';
import { useAuthStore } from '@/stores/useAuthStore';
import {
  AGENT_CONSENT_WORDING,
  type ConsentMethod,
} from '../../supabase/functions/_shared/email-consent';

export interface PostalAddress {
  street: string;
  city: string;
  region: string;
  postal_code: string;
}

export function usePostalAddress() {
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();
  const queryKey = ['client-email-address', userId] as const;

  const query = useQuery({
    queryKey,
    enabled: !!userId,
    queryFn: async (): Promise<PostalAddress | null> => {
      const { data, error } = await supabase
        .from('client_email_settings')
        .select('street, city, region, postal_code')
        .eq('user_id', userId as string)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const save = useMutation({
    mutationFn: async (address: PostalAddress) => {
      const { error } = await supabase
        .from('client_email_settings')
        .upsert({ user_id: userId as string, ...address }, { onConflict: 'user_id' });
      if (error) throw error;
      return address;
    },
    onSuccess: (address) => queryClient.setQueryData(queryKey, address),
  });

  return {
    /** Null once read means none is saved; undefined means not known. */
    address: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
    save,
  };
}

/** client-consent's answer. Mirrors ConsentStatus in client-consent/clientConsent.ts. */
export type ClientConsentStatus =
  | { state: 'agreed'; consent: { source: 'form' | 'agent'; origin: string; agreed_at: string } }
  | { state: 'none' }
  | { state: 'unsubscribed'; since: string }
  | { state: 'blocked' }
  | { state: 'no_email' }
  | { state: 'locked' };

export type ClientConsentChange =
  | { action: 'stop' }
  | {
      action: 'record';
      method: ConsentMethod;
      /** yyyy-mm-dd */
      agreedOn: string;
    };

export function useClientConsent(contactId: string) {
  const queryClient = useQueryClient();
  const queryKey = ['client-consent', contactId] as const;

  const query = useQuery({
    queryKey,
    queryFn: () =>
      callEdgeFunction<ClientConsentStatus>('client-consent', {
        auth: true,
        body: { action: 'status', contact_id: contactId },
      }),
  });

  const change = useMutation({
    mutationFn: (input: ClientConsentChange) =>
      callEdgeFunction<ClientConsentStatus>('client-consent', {
        auth: true,
        body:
          input.action === 'stop'
            ? { action: 'stop', contact_id: contactId }
            : {
                action: 'record',
                contact_id: contactId,
                method: input.method,
                agreed_on: input.agreedOn,
                confirmed: true,
                statement: AGENT_CONSENT_WORDING,
              },
      }),
    onSuccess: (status) => queryClient.setQueryData(queryKey, status),
    // A refusal usually means the client has unsubscribed since this was read.
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });

  return {
    status: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
    change,
  };
}
