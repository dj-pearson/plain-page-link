/**
 * Turning a lead into a client, once.
 *
 * Shared by "Add to clients" on a lead and by starting a deal from one
 * (US-704), so both ask the same question before creating anybody and neither
 * makes a second record of the same person. The database holds one client per
 * lead, so when two tabs both get as far as adding, the second is refused and
 * takes the first one's client.
 *
 * A client has any number of leads (contact_leads, US-715). The app can go out
 * before that table: then contacts.lead_id holds the one link there is, and
 * `canLinkMore` is false.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { useContacts } from '@/hooks/useContacts';
import { isMissingTable } from '@/lib/missingTable';
import { clientFromLead } from '@/lib/leadToClient';
import type { ContactMatchForLead } from '@/lib/pii';
import type { Lead } from '@/types/lead';

export const MATCHED_ON_LABEL: Record<ContactMatchForLead['matched_on'], string> = {
  email: 'same email',
  phone: 'same phone',
  email_and_phone: 'same email and phone',
};

export function matchName(m: ContactMatchForLead): string {
  return [m.first_name, m.last_name].filter(Boolean).join(' ');
}

const isUniqueViolation = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === '23505';

/** The client this lead is, and whether a client can hold more than one lead. */
async function readLeadClient(userId: string, leadId: string) {
  const link = await supabase
    .from('contact_leads')
    .select('contact_id')
    .eq('user_id', userId)
    .eq('lead_id', leadId)
    .maybeSingle();
  if (!link.error) return { clientId: link.data?.contact_id ?? null, canLinkMore: true };
  if (!isMissingTable(link.error)) throw link.error;

  const { data, error } = await supabase
    .from('contacts')
    .select('id')
    .eq('user_id', userId)
    .eq('lead_id', leadId)
    .maybeSingle();
  if (error) throw error;
  return { clientId: data?.id ?? null, canLinkMore: false };
}

export function useLeadClient(lead: Lead) {
  const { user } = useAuthStore();
  const userId = user?.id;
  const queryClient = useQueryClient();
  const { createContact, updateContact } = useContacts();

  const query = useQuery({
    queryKey: ['contacts', 'by-lead', lead.id],
    queryFn: () => readLeadClient(userId!, lead.id),
    enabled: !!userId,
  });

  /** The client this lead already is, or null. */
  const existing = {
    data: query.data?.clientId,
    isLoading: query.isLoading,
    isPending: query.isPending,
    isSuccess: query.isSuccess,
    isError: query.isError,
    /** Asks again, and answers with the client. */
    refetch: async () => (await query.refetch()).data?.clientId ?? null,
  };
  const canLinkMore = query.data?.canLinkMore ?? false;

  const addLink = useMutation({
    mutationFn: async (contactId: string) => {
      const { error } = await supabase
        .from('contact_leads')
        .insert({ user_id: userId!, contact_id: contactId, lead_id: lead.id });
      if (error) throw error;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['contacts'] });
      void queryClient.invalidateQueries({ queryKey: ['contact'] });
    },
  });

  /** Runs `write`; if another tab got there first, answers with its client. */
  const orExisting = async (write: () => Promise<string>): Promise<string> => {
    try {
      return await write();
    } catch (error) {
      const winner = isUniqueViolation(error) ? await existing.refetch() : null;
      if (winner) return winner;
      throw error;
    }
  };

  /** Adds the lead's person as a new client. Refused by the plan's client limit. */
  const createFromLead = () => orExisting(() => createContact.mutateAsync(clientFromLead(lead)));

  /**
   * Links the lead to a client the agent already has. Without `canLinkMore` it
   * would take the link from the client's earlier lead: the caller checks.
   */
  const linkTo = (contactId: string) =>
    orExisting(async () => {
      if (canLinkMore) await addLink.mutateAsync(contactId);
      else await updateContact.mutateAsync({ id: contactId, input: { lead_id: lead.id } });
      return contactId;
    });

  return {
    existing,
    canLinkMore,
    createFromLead,
    linkTo,
    isCreating: createContact.isPending,
    isLinking: addLink.isPending || updateContact.isPending,
  };
}
