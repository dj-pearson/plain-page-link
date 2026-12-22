/** Reopening a closed or lost deal, saying first what that undoes (US-707). */
import { useState } from 'react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { dealClientName, type Deal } from '@/hooks/useDeals';
import { dealErrorMessage, useCloseDeal } from '@/hooks/useCloseDeal';
import { dealStageLabel } from '@/lib/deals';
import { planLimitKeyFromError } from '@/lib/planLimits';
import { PlanRefusal } from './PlanRefusal';

export function ReopenDealDialog({ deal, onClose }: { deal: Deal; onClose(): void }) {
  const { reopenDeal } = useCloseDeal();
  const [failure, setFailure] = useState<unknown>(null);
  const isWon = deal.status === 'won';

  const reopen = async (restoreListing: boolean) => {
    setFailure(null);
    try {
      await reopenDeal.mutateAsync({ dealId: deal.id, restoreListing });
    } catch (error) {
      setFailure(error);
      return;
    }
    toast.success(`Deal reopened in ${dealStageLabel(deal.side, deal.stage)}`);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !reopenDeal.isPending && onClose()}>
      <DialogContent>
        <DialogHeader className="text-left">
          <DialogTitle>Reopen this deal?</DialogTitle>
          <DialogDescription>
            {dealClientName(deal)} goes back to {dealStageLabel(deal.side, deal.stage)}
            {isWon
              ? ', and what closing the deal did is undone.'
              : '. The reason it was lost is cleared.'}
          </DialogDescription>
        </DialogHeader>
        {isWon && (
          <div className="space-y-3 text-sm text-foreground">
            <p>
              The closing date and price are cleared, the client and any listing go back to what
              they were, and the yearly date and the unfinished review follow-up are removed.
              Anything you have changed since stays.
            </p>
            <p>To fix a wrong date or price, choose Correct details instead.</p>
          </div>
        )}
        {planLimitKeyFromError(failure) ? (
          <PlanRefusal
            error={failure}
            nothingChanged="The deal was not reopened."
            alternative="Reopen it and leave the listing as sold"
            isPending={reopenDeal.isPending}
            onAlternative={() => void reopen(false)}
          />
        ) : (
          !!failure && (
            <p role="alert" className="text-sm text-red-600">
              {dealErrorMessage(
                failure,
                'Nothing was changed. Check your connection, then try again.'
              )}
            </p>
          )
        )}
        <DialogFooter className="gap-2">
          <Button
            variant="outline"
            className="min-h-[44px]"
            disabled={reopenDeal.isPending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            className="min-h-[44px]"
            disabled={reopenDeal.isPending}
            onClick={() => void reopen(true)}
          >
            {reopenDeal.isPending ? 'Reopening…' : 'Reopen deal'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
