/**
 * One of the agent's open houses, for the flyer and the sign (US-720).
 *
 * Its own query rather than useOpenHouses: that row carries private_notes
 * (lockbox codes, the seller's instructions), and what is never fetched here
 * can never be printed.
 */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';

export const PRINTABLE_OPEN_HOUSE_COLUMNS =
  'id, starts_at, ends_at, status, public_notes, listings(id, address, city, state, zip_code, price, status, bedrooms, bathrooms, square_feet, image, photos)';

export function usePrintableOpenHouse(openHouseId: string | undefined) {
  const user = useAuthStore((s) => s.user);
  return useQuery({
    queryKey: ['open-houses', user?.id, 'print', openHouseId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('open_houses')
        .select(PRINTABLE_OPEN_HOUSE_COLUMNS)
        .eq('id', openHouseId as string)
        .eq('user_id', user!.id)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!user?.id && !!openHouseId,
  });
}

export type PrintableOpenHouse = NonNullable<ReturnType<typeof usePrintableOpenHouse>['data']>;
