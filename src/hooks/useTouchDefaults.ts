/** The agent's reminder interval for each kind of client (US-717). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { useInvalidateSphere, type ContactRelationship } from '@/hooks/useContacts';
import { SUGGESTED_TOUCH_DAYS, type TouchDefaults } from '@/lib/touchDefaults';

/** The database does not have the table yet: the app can go out before its migration. */
const isMissing = (error: unknown) =>
  ['PGRST205', '42P01'].includes(String((error as { code?: unknown } | null)?.code));

export function useTouchDefaults() {
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();
  const invalidateSphere = useInvalidateSphere();
  const queryKey = ['touch-defaults', userId] as const;

  const query = useQuery({
    queryKey,
    enabled: !!userId,
    staleTime: 5 * 60 * 1000,
    retry: (failures, error) => !isMissing(error) && failures < 1,
    queryFn: async (): Promise<TouchDefaults> => {
      const { data, error } = await supabase
        .from('contact_touch_defaults')
        .select('relationship, days')
        .eq('user_id', userId as string);
      if (error) throw error;
      const defaults = { ...SUGGESTED_TOUCH_DAYS };
      for (const row of data ?? []) {
        if (row.relationship in defaults) {
          defaults[row.relationship as ContactRelationship] = row.days;
        }
      }
      return defaults;
    },
  });

  const save = useMutation({
    mutationFn: async (change: { relationship: ContactRelationship; days: number | null }) => {
      const { error } = await supabase
        .from('contact_touch_defaults')
        .upsert({ user_id: userId as string, ...change }, { onConflict: 'user_id,relationship' });
      if (error) throw error;
      return change;
    },
    onSuccess: ({ relationship, days }) => {
      queryClient.setQueryData<TouchDefaults>(queryKey, (old) =>
        old ? { ...old, [relationship]: days } : old
      );
      // The database has moved the next date of everyone who follows it.
      invalidateSphere();
    },
  });

  return {
    /** Undefined until read, and when the database cannot do this yet. */
    defaults: query.data,
    isLoading: query.isLoading,
    isUnavailable: isMissing(query.error),
    isError: query.isError,
    refetch: query.refetch,
    save,
  };
}
