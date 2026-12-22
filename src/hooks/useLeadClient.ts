/**
 * Turning a lead into a client, once.
 *
 * Shared by "Add to clients" on a lead and by starting a deal from one
 * (US-704), so both ask the same question before creating anybody and neither
 * makes a second record of the same person. The database holds one client per
 * lead (contacts_one_per_lead), so when two tabs both get as far as adding, the
 * second is refused and takes the first one's client.
 */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { useContacts } from '@/hooks/useContacts';
import { relationshipForLead, splitName } from '@/lib/leadToClient';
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

export function useLeadClient(lead: Lead) {
  const { user } = useAuthStore();
  const { createContact, updateContact } = useContacts();

  /** The client this lead already is, or null. */
  const existing = useQuery({
    queryKey: ['contacts', 'by-lead', lead.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('contacts')
        .select('id')
        .eq('user_id', user?.id ?? '')
        .eq('lead_id', lead.id)
        .maybeSingle();
      if (error) throw error;
      return data?.id ?? null;
    },
    enabled: !!user?.id,
  });

  /** Runs `write`; if another tab got there first, answers with its client. */
  const orExisting = async (write: () => Promise<string>): Promise<string> => {
    try {
      return await write();
    } catch (error) {
      const winner = isUniqueViolation(error) ? (await existing.refetch()).data : null;
      if (winner) return winner;
      throw error;
    }
  };

  /** Adds the lead's person as a new client. Refused by the plan's client limit. */
  const createFromLead = () =>
    orExisting(() =>
      createContact.mutateAsync({
        ...splitName(lead.name),
        email: lead.email,
        phone: lead.phone,
        relationship: relationshipForLead(lead.lead_type),
        source: lead.source ?? 'lead',
        lead_id: lead.id,
        notes: lead.message ?? null,
      })
    );

  /** Links the lead to a client the agent already has. */
  const linkTo = (contactId: string) =>
    orExisting(async () => {
      await updateContact.mutateAsync({ id: contactId, input: { lead_id: lead.id } });
      return contactId;
    });

  return {
    existing,
    createFromLead,
    linkTo,
    isCreating: createContact.isPending,
    isLinking: updateContact.isPending,
  };
}
