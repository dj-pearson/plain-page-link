/** A client's postal address alone: no email or phone is opened to show it (US-722). */
import { useMutation, useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { useInvalidateSphere } from '@/hooks/useContacts';
import type { AddressParts } from '@/lib/splitAddress';

export function useContactAddress(contactId: string) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: ['contact', contactId, 'address'],
    enabled: !!userId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('contacts')
        .select('address, city, state, zip_code')
        .eq('id', contactId)
        .eq('user_id', userId as string)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
}

/** Replaces all four parts: a new street with the old city would be nowhere. */
export function useSaveContactAddress() {
  const userId = useAuthStore((s) => s.user?.id);
  const invalidateSphere = useInvalidateSphere();
  return useMutation({
    mutationFn: async (input: { contactId: string; address: AddressParts }) => {
      if (!userId) throw new Error('User not authenticated');
      const { address, city, state, zip_code } = input.address;
      const { data, error } = await supabase
        .from('contacts')
        .update({
          address: address.trim() || null,
          city: city.trim() || null,
          state: state.trim() || null,
          zip_code: zip_code.trim() || null,
        })
        .eq('id', input.contactId)
        .eq('user_id', userId)
        .select('id');
      if (error) throw error;
      if (data.length === 0) throw new Error('This client no longer exists');
    },
    onSuccess: invalidateSphere,
  });
}
