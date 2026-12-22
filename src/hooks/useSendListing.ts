/** The send-listing function (US-709): who a listing would go to, and sending it. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { callEdgeFunction } from '@/lib/edgeFunctions';
import { useInvalidateSphere } from '@/hooks/useContacts';
import { PLAN_USAGE_QUERY_KEY } from '@/hooks/usePlanUsage';
import {
  runSend,
  type PersonResult,
  type SendBatch,
  type SendPreview,
  type SendRun,
} from '@/lib/sendListing';

export function useSendListingPreview(listingId: string) {
  const query = useQuery({
    queryKey: ['send-listing', listingId],
    queryFn: ({ signal }) =>
      callEdgeFunction<SendPreview>('send-listing', {
        auth: true,
        body: { action: 'preview', listing_id: listingId },
        signal,
      }),
    // Consent and what was sent can change between two looks, and a refresh
    // while the agent is choosing would move people under their finger.
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  return {
    preview: query.data,
    isError: query.isError,
    isFetching: query.isFetching,
    refetch: query.refetch,
  };
}

export function useSendListing(listingId: string) {
  const queryClient = useQueryClient();
  const invalidateSphere = useInvalidateSphere();
  return useMutation({
    mutationFn: ({
      contact_ids,
      onProgress,
      shouldStop,
      ...email
    }: SendBatch & {
      onProgress: (results: Map<string, PersonResult>) => void;
      shouldStop: () => boolean;
    }): Promise<SendRun> =>
      runSend(contact_ids, {
        onProgress,
        shouldStop,
        send: (ids) =>
          callEdgeFunction<{ results: PersonResult[] }>('send-listing', {
            auth: true,
            body: { action: 'send', listing_id: listingId, contact_ids: ids, ...email },
          }),
      }),
    // Each email is a line on the client's timeline and one off the allowance.
    onSettled: () => {
      invalidateSphere();
      void queryClient.invalidateQueries({ queryKey: ['contact-interactions'] });
      void queryClient.invalidateQueries({ queryKey: PLAN_USAGE_QUERY_KEY });
    },
  });
}
