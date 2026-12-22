/**
 * What a client has done with the agent (US-715): every enquiry linked to them
 * and every deal, open or ended. No contact details are read.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { useAuthStore } from '@/stores/useAuthStore';
import { isDealsUnavailable } from '@/hooks/useDeals';
import { errorHandler } from '@/lib/errorHandler';
import { isLeadTouch, LEAD_TOUCH_TYPES } from '@/lib/leadTouch';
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

/** A call, text, email or meeting the agent logged on one of a client's enquiries. */
export interface EnquiryTouch {
  id: string;
  leadId: string;
  kind: 'call' | 'text' | 'email' | 'meeting';
  summary: string | null;
  at: string;
  /** The appointment a meeting came from: the client's own log may have it too. */
  appointmentId: string | null;
}

interface TouchRow {
  id: string;
  lead_id: string;
  activity_type: string;
  title: string | null;
  content: string | null;
  email_subject: string | null;
  activity_at: string;
  source: string | null;
  appointment_id: string | null;
}

/** As many as the client's own log shows. */
const TOUCH_LIMIT = 200;

function touchSummary(row: TouchRow): string | null {
  // Its title says whether the email is known to have gone.
  if (row.source === 'client-email' || row.appointment_id) return row.title;
  return row.email_subject || row.content;
}

async function readEnquiryTouches(
  userId: string,
  contactId: string,
  firstLeadId: string | null
): Promise<EnquiryTouch[]> {
  const links = await supabase.from('contact_leads').select('lead_id').eq('contact_id', contactId);
  if (links.error && !isMissingTable(links.error)) throw links.error;
  const leadIds = links.data?.map((l) => l.lead_id) ?? (firstLeadId ? [firstLeadId] : []);
  if (leadIds.length === 0) return [];

  const { data, error } = await supabase
    .from('lead_activities')
    .select(
      'id, lead_id, activity_type, title, content, email_subject, activity_at, ' +
        'source:metadata->>source, appointment_id:metadata->>appointment_id'
    )
    // A teammate's call on a shared lead is not this agent's.
    .eq('user_id', userId)
    .in('lead_id', leadIds)
    .in('activity_type', [...LEAD_TOUCH_TYPES])
    .order('activity_at', { ascending: false })
    .limit(TOUCH_LIMIT)
    .returns<TouchRow[]>();
  if (error) throw error;
  return data
    .filter((row) => isLeadTouch(row.activity_type, row.source))
    .map((row) => ({
      id: row.id,
      leadId: row.lead_id,
      kind: row.activity_type === 'sms' ? 'text' : (row.activity_type as EnquiryTouch['kind']),
      summary: touchSummary(row),
      at: row.activity_at,
      appointmentId: row.appointment_id,
    }));
}

/** What moved the client's last contact from their enquiries (US-743), for their Activity. */
export function useEnquiryTouches(contactId: string, firstLeadId: string | null) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    // Under 'contacts', which linking and logging on a lead both refresh.
    queryKey: ['contacts', 'enquiry-touches', contactId, firstLeadId],
    queryFn: () => readEnquiryTouches(userId!, contactId, firstLeadId),
    enabled: !!userId,
    staleTime: 0,
  });
}

/** Neither the function nor contact_leads: one link, held by contacts.lead_id. */
async function unlinkFirstLead(contactId: string, leadId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('contacts')
    .update({ lead_id: null })
    .eq('id', contactId)
    .eq('lead_id', leadId)
    .select('id');
  if (error) throw error;
  return data.length > 0;
}

/**
 * Takes an enquiry off a client it was linked to by mistake (US-743), with the
 * appointments and last contact it brought. The lead itself is not touched.
 */
export function useUnlinkEnquiry(contactId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (leadId: string) => {
      const { data, error } = await supabase.rpc('unlink_client_enquiry', {
        p_contact_id: contactId,
        p_lead_id: leadId,
      });
      if (!error) return data;
      // The app can go out before its migration, or before the table's.
      if (error.code !== 'PGRST202' && error.code !== '42883') throw error;
      const links = await supabase.from('contact_leads').select('id').limit(1);
      if (!isMissingTable(links.error)) throw error;
      return unlinkFirstLead(contactId, leadId);
    },
    onSuccess: () => {
      for (const key of [
        'contacts',
        'contact',
        'contacts-due',
        'contact-interactions',
        'appointments',
        'lead-activities',
      ]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (error) =>
      errorHandler.captureException(error as Error, {
        action: 'unlink_client_enquiry',
        component: 'useClientHistory',
      }),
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
