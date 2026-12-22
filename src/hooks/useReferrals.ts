/**
 * Which client sent which client (US-724): contacts.referred_by_contact_id.
 * The app can go out before the migration that adds it; until then nothing
 * here is offered, and "Referred by" is the text it always was.
 */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { MISSING_COLUMN_CODE } from '@/hooks/useContacts';
import { useAuthStore } from '@/stores/useAuthStore';

const isMissing = (error: { code?: string } | null) => error?.code === MISSING_COLUMN_CODE;

/** Whether the database can hold the link. False until it has said so. */
export function useCanLinkReferrer(): boolean {
  const userId = useAuthStore((s) => s.user?.id);
  const { data } = useQuery({
    queryKey: ['can-link-referrer'],
    enabled: !!userId,
    staleTime: Infinity,
    queryFn: async () => {
      const { error } = await supabase
        .from('contacts')
        .select('referred_by_contact_id')
        .eq('user_id', userId as string)
        .limit(1);
      if (error && !isMissing(error)) throw error;
      return !error;
    },
  });
  return data === true;
}

/** The clients this one sent, by name. */
export function useReferredClients(contactId: string) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: ['contacts', 'referred-by', contactId],
    enabled: !!userId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('contacts')
        .select('id, first_name, last_name')
        .eq('user_id', userId as string)
        .eq('referred_by_contact_id', contactId)
        .order('first_name', { ascending: true })
        .order('id', { ascending: true });
      if (isMissing(error)) return [];
      if (error) throw error;
      return data ?? [];
    },
  });
}
