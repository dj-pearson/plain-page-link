/**
 * Ending a deal, and undoing that (US-707).
 *
 * Closing and reopening are one database call each (close_deal, reopen_deal):
 * they write to the client, the listing, the key dates and the tasks as well as
 * the deal, all of it or none, and calling one twice adds nothing.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuthStore } from '@/stores/useAuthStore';
import { useAgentTimeZone } from '@/hooks/useAgentTimeZone';
import { useInvalidateSphere } from '@/hooks/useContacts';
import { errorHandler } from '@/lib/errorHandler';
import { planLimitKeyFromError } from '@/lib/planLimits';
import { detectBrowserTimeZone } from '@/lib/timeZone';

export interface CloseDealInput {
  dealId: string;
  /** YYYY-MM-DD, as picked. Never through a Date. */
  closeDate: string;
  finalPrice: number;
  address: string;
  /** Links a listing to a sell-side deal that has none. */
  listingId?: string;
  /** False leaves the listing as it is, when the plan has no room for a sold one. */
  markListingSold: boolean;
  /**
   * Whether visitors may see the final price (US-747). Left out when the agent
   * was not asked: a database that cannot hide one refuses the argument.
   */
  showPrice?: boolean;
}

/** What close_deal says it did. */
export interface CloseDealResult {
  outcome: 'closed' | 'corrected' | 'unchanged';
  client_updated?: boolean;
  anniversary?: 'added' | 'kept' | null;
  listing_sold?: boolean;
  review_added?: boolean;
}

/**
 * What to tell the agent. The database words its own refusals for them (DETAIL
 * deal_* or plan_limit:*); anything else is ours to word.
 */
export function dealErrorMessage(error: unknown, fallback: string): string {
  const e = (error ?? {}) as { code?: unknown; details?: unknown; message?: unknown };
  if (e.code === 'PGRST202') return 'Closing deals is not available yet. Please try again later.';
  const isWorded =
    planLimitKeyFromError(error) !== null ||
    (typeof e.details === 'string' && e.details.startsWith('deal_'));
  return isWorded && typeof e.message === 'string' ? e.message : fallback;
}

const report = (action: string) => (error: unknown) => {
  // A plan limit is an answer, not a fault.
  if (planLimitKeyFromError(error)) return;
  errorHandler.captureException(error as Error, { action, component: 'useCloseDeal' });
};

export function useCloseDeal() {
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();
  const invalidateSphere = useInvalidateSphere();
  const { timeZone } = useAgentTimeZone();

  const invalidate = () => {
    for (const key of ['deals', 'deal-history', 'listings', 'lead-tasks']) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
    invalidateSphere();
  };

  const closeDeal = useMutation({
    mutationFn: async (input: CloseDealInput): Promise<CloseDealResult> => {
      const { data, error } = await supabase.rpc('close_deal', {
        p_deal_id: input.dealId,
        p_close_date: input.closeDate,
        p_final_price: input.finalPrice,
        p_property_address: input.address,
        p_listing_id: input.listingId,
        p_mark_listing_sold: input.markListingSold,
        // The review task falls due where the agent is, like every task (US-740).
        p_time_zone: timeZone ?? detectBrowserTimeZone() ?? undefined,
        ...(input.showPrice !== undefined && { p_show_price: input.showPrice }),
      });
      if (error) throw error;
      return data as unknown as CloseDealResult;
    },
    onSuccess: invalidate,
    onError: report('close_deal'),
  });

  /** Writes the deal alone. A closed deal is not touched: it has to be reopened first. */
  const loseDeal = useMutation({
    mutationFn: async ({ dealId, reason }: { dealId: string; reason: string }) => {
      if (!userId) throw new Error('User not authenticated');
      const { data, error } = await supabase
        .from('deals')
        .update({ status: 'lost', lost_reason: reason })
        .eq('id', dealId)
        .eq('user_id', userId)
        .neq('status', 'won')
        .select('id');
      if (error) throw error;
      if (data.length === 0) throw new Error('This deal was closed or deleted in another window');
    },
    onSuccess: invalidate,
    onError: report('lose_deal'),
  });

  const reopenDeal = useMutation({
    mutationFn: async (input: { dealId: string; restoreListing: boolean }) => {
      const { error } = await supabase.rpc('reopen_deal', {
        p_deal_id: input.dealId,
        p_restore_listing: input.restoreListing,
      });
      if (error) throw error;
    },
    onSuccess: invalidate,
    onError: report('reopen_deal'),
  });

  return { closeDeal, loseDeal, reopenDeal };
}
