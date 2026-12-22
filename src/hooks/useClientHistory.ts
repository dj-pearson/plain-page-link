/**
 * What a client has done with the agent (US-715): every enquiry linked to them
 * and every deal, open or ended. No contact details are read.
 */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { useAuthStore } from '@/stores/useAuthStore';
import { isDealsUnavailable } from '@/hooks/useDeals';
import { isMissingTable } from '@/lib/missingTable';

type LeadRow = Database['public']['Tables']['leads']['Row'];
type DealRow = Database['public']['Tables']['deals']['Row'];

export type ClientEnquiry = Pick<
  LeadRow,
  'id' | 'lead_type' | 'status' | 'property_address' | 'created_at'
>;
export type ClientDeal = Pick<
  DealRow,
  'id' | 'side' | 'stage' | 'status' | 'property_address' | 'actual_close_date' | 'created_at'
>;

const ENQUIRY_COLUMNS = 'id, lead_type, status, property_address, created_at' as const;

async function readEnquiries(contactId: string, firstLeadId: string | null) {
  const links = await supabase
    .from('contact_leads')
    .select(`leads(${ENQUIRY_COLUMNS})`)
    .eq('contact_id', contactId);
  if (!links.error) {
    // Null where the lead can no longer be seen: a teammate's, handed on since.
    return links.data
      .map((row) => row.leads as ClientEnquiry | null)
      .filter((lead): lead is ClientEnquiry => lead !== null)
      .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  }
  if (!isMissingTable(links.error)) throw links.error;
  // Before the table, a client has the one lead they were made from.
  if (!firstLeadId) return [];
  const { data, error } = await supabase
    .from('leads')
    .select(ENQUIRY_COLUMNS)
    .eq('id', firstLeadId)
    .maybeSingle();
  if (error) throw error;
  return data ? [data as ClientEnquiry] : [];
}

/** `firstLeadId` is contacts.lead_id, for a database without contact_leads. */
export function useClientEnquiries(contactId: string, firstLeadId: string | null) {
  return useQuery({
    // Under 'contacts', so linking, merging and editing refresh it.
    queryKey: ['contacts', 'enquiries', contactId, firstLeadId],
    queryFn: () => readEnquiries(contactId, firstLeadId),
    staleTime: 0,
  });
}

export function useClientDeals(contactId: string) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: ['deals', userId, 'for-client', contactId],
    queryFn: async (): Promise<ClientDeal[]> => {
      const { data, error } = await supabase
        .from('deals')
        .select('id, side, stage, status, property_address, actual_close_date, created_at')
        .eq('user_id', userId!)
        .eq('contact_id', contactId)
        .order('created_at', { ascending: false });
      if (isDealsUnavailable(error)) return [];
      if (error) throw error;
      return data;
    },
    enabled: !!userId,
    staleTime: 0,
  });
}
