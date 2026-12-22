/**
 * The agent's open deals (US-704): the pipeline's one list, and its writes.
 *
 * A stage change is written as the stage alone. The database records it in
 * deal_stage_history and dates it, so nothing here writes history.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { useAuthStore } from '@/stores/useAuthStore';
import { errorHandler } from '@/lib/errorHandler';
import type { BuyerCriteria } from '@/lib/buyerCriteria';
import type { CommissionType, DealRow, DealSide } from '@/lib/deals';
import { listingMatchesKey } from '@/lib/listingMatchesKey';

export type Deal = DealRow & {
  /** Null once the client has been deleted; the deal stays. */
  contacts: { first_name: string; last_name: string | null } | null;
};
export type DealHistoryRow = Database['public']['Tables']['deal_stage_history']['Row'];

/** What the form writes. Stage history, dates of moves and ownership are not the browser's. */
export interface DealInput extends Partial<BuyerCriteria> {
  property_address: string | null;
  listing_id: string | null;
  expected_price: number | null;
  commission_type: CommissionType | null;
  commission_value: number | null;
  expected_close_date: string | null;
  notes: string | null;
}
export interface NewDealInput extends DealInput {
  side: DealSide;
  stage: string;
  contact_id: string;
  lead_id: string | null;
}

/** More open deals than one agent works; past it the page stops adding them up. */
export const DEALS_LIMIT = 500;

const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);

/** The deals table is not in this database yet: the app can go out before its migration. */
export function isDealsUnavailable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && MISSING_TABLE_CODES.has(code);
}

export function dealClientName(deal: Deal): string {
  if (!deal.contacts) return 'Client removed';
  return [deal.contacts.first_name, deal.contacts.last_name].filter(Boolean).join(' ');
}

const report = (action: string) => (error: unknown) =>
  errorHandler.captureException(error as Error, { action, component: 'useDeals' });

export function useDeals() {
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();
  const queryKey = ['deals', userId];

  const query = useQuery({
    queryKey,
    queryFn: async (): Promise<Deal[]> => {
      const { data, error } = await supabase
        .from('deals')
        .select('*, contacts(first_name, last_name)')
        .eq('user_id', userId!)
        .eq('status', 'open')
        .order('stage_changed_at', { ascending: false })
        .order('id', { ascending: true })
        .limit(DEALS_LIMIT);
      if (error) throw error;
      return data;
    },
    enabled: !!userId,
    staleTime: 60 * 1000,
    retry: (failures, error) => !isDealsUnavailable(error) && failures < 1,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['deals'] });
    void queryClient.invalidateQueries({ queryKey: ['deal-history'] });
    void queryClient.invalidateQueries({ queryKey: listingMatchesKey(userId) });
  };

  const createDeal = useMutation({
    mutationFn: async (input: NewDealInput) => {
      if (!userId) throw new Error('User not authenticated');
      const { error } = await supabase.from('deals').insert({ ...input, user_id: userId });
      if (error) throw error;
    },
    onSuccess: invalidate,
    onError: report('create_deal'),
  });

  /** Updates one deal, and fails if there was none to update (deleted in another tab). */
  const update = async (id: string, patch: Database['public']['Tables']['deals']['Update']) => {
    if (!userId) throw new Error('User not authenticated');
    const { data, error } = await supabase
      .from('deals')
      .update(patch)
      .eq('id', id)
      .eq('user_id', userId)
      .select('id');
    if (error) throw error;
    if (data.length === 0) throw new Error('This deal no longer exists');
  };

  const updateDeal = useMutation({
    mutationFn: ({ id, input }: { id: string; input: DealInput }) => update(id, input),
    onSuccess: invalidate,
    onError: report('update_deal'),
  });

  const setCachedStage = (id: string, change: (deal: Deal) => Partial<Deal>) =>
    queryClient.setQueryData<Deal[]>(queryKey, (deals) =>
      deals?.map((d) => (d.id === id ? { ...d, ...change(d) } : d))
    );

  /**
   * Moves the card at once and puts it back if the save fails. Only this deal
   * is put back, and only if it still shows the failed stage, so a failure does
   * not undo a move made since.
   */
  const moveDeal = useMutation({
    mutationKey: ['move-deal'],
    mutationFn: ({ deal, stage }: { deal: Deal; stage: string }) => update(deal.id, { stage }),
    onMutate: async ({ deal, stage }) => {
      await queryClient.cancelQueries({ queryKey });
      setCachedStage(deal.id, () => ({ stage, stage_changed_at: new Date().toISOString() }));
    },
    onError: (error, { deal, stage }) => {
      setCachedStage(deal.id, (d) =>
        d.stage === stage ? { stage: deal.stage, stage_changed_at: deal.stage_changed_at } : {}
      );
      report('move_deal')(error);
    },
    onSettled: () => {
      // While another move is still being saved, a refetch would show it undone.
      if (queryClient.isMutating({ mutationKey: ['move-deal'] }) === 1) invalidate();
    },
  });

  const deleteDeal = useMutation({
    mutationFn: async (id: string) => {
      if (!userId) throw new Error('User not authenticated');
      const { error } = await supabase.from('deals').delete().eq('id', id).eq('user_id', userId);
      if (error) throw error;
    },
    onSuccess: invalidate,
    onError: report('delete_deal'),
  });

  return {
    deals: query.data ?? [],
    isLoading: query.isLoading,
    error: query.error,
    refetch: query.refetch,
    createDeal,
    updateDeal,
    moveDeal,
    deleteDeal,
  };
}

/** Every stage a deal has been in, newest first. */
export function useDealHistory(dealId: string) {
  return useQuery({
    queryKey: ['deal-history', dealId],
    queryFn: async (): Promise<DealHistoryRow[]> => {
      const { data, error } = await supabase
        .from('deal_stage_history')
        .select('*')
        .eq('deal_id', dealId)
        .order('changed_at', { ascending: false })
        .limit(200);
      if (error) throw error;
      return data;
    },
  });
}
