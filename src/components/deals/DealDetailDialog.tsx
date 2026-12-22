/** One deal: its details to edit, the stages it has been through, and delete. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { dealClientName, useDealHistory, useDeals, type Deal } from '@/hooks/useDeals';
import { formatDate } from '@/lib/dateFormat';
import { dealStageLabel, describeDealChange } from '@/lib/deals';
import { DealOutcome } from './DealOutcome';
import { DealForm, toDealInput, valuesFromDeal, type DealFormValues } from './DealForm';
import { DealTasks } from './DealTasks';
import { AppointmentsFor } from '@/components/appointments/LazyAppointments';
import { MatchingListings } from './MatchingListings';

export function DealDetailDialog({ deal, onClose }: { deal: Deal; onClose(): void }) {
  const { updateDeal, deleteDeal } = useDeals();
  const [confirming, setConfirming] = useState(false);

  const save = async (values: DealFormValues) => {
    try {
      await updateDeal.mutateAsync({ id: deal.id, input: toDealInput(values, deal) });
    } catch {
      toast.error('Could not save the deal. Please try again.');
      return;
    }
    toast.success('Deal saved');
    onClose();
  };

  const remove = async () => {
    try {
      await deleteDeal.mutateAsync(deal.id);
    } catch {
      toast.error('Could not delete the deal. Please try again.');
      return;
    }
    toast.success('Deal deleted');
    onClose();
  };

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader className="text-left">
            <DialogTitle className="break-words">{dealClientName(deal)}</DialogTitle>
            <DialogDescription>
              {deal.side === 'buy' ? 'Buying' : 'Selling'}, {dealStageLabel(deal.side, deal.stage)}
              {deal.contact_id && (
                <>
                  {' · '}
                  <Link
                    to={`/dashboard/clients?client=${deal.contact_id}`}
                    className="font-medium text-brand-700 underline"
                  >
                    View client
                  </Link>
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DealOutcome deal={deal} onDone={onClose} />
          <DealTasks dealId={deal.id} />
          <AppointmentsFor
            scope={{ dealId: deal.id }}
            preset={{
              dealId: deal.id,
              contactId: deal.contact_id,
              listingId: deal.listing_id,
              location: deal.property_address,
              personName: deal.contacts ? dealClientName(deal) : undefined,
            }}
          />
          <DealForm defaults={valuesFromDeal(deal)} isEditing onSubmit={save} onCancel={onClose} />
          {deal.side === 'buy' && deal.contact_id && <MatchingListings dealId={deal.id} />}
          <History deal={deal} />
          <div className="border-t border-border pt-3">
            <Button
              variant="ghost"
              className="text-red-700 hover:bg-red-50"
              onClick={() => setConfirming(true)}
            >
              <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
              Delete deal
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this deal?</AlertDialogTitle>
            <AlertDialogDescription>
              Its tasks and stage history are deleted with it. The client stays. This cannot be
              undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteDeal.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              disabled={deleteDeal.isPending}
              onClick={(e) => {
                // Keep the dialog open until the delete settles.
                e.preventDefault();
                void remove();
              }}
            >
              {deleteDeal.isPending ? 'Deleting…' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function History({ deal }: { deal: Deal }) {
  const { data, isError, refetch } = useDealHistory(deal.id);
  return (
    <section aria-labelledby="deal-history" className="border-t border-border pt-4">
      <h3 id="deal-history" className="text-sm font-semibold text-foreground">
        History
      </h3>
      {isError ? (
        <SectionLoadError message="The history did not load." onRetry={() => void refetch()} />
      ) : (
        <ol className="mt-2 space-y-2">
          {(data ?? []).map((h) => (
            <li key={h.id} className="flex flex-wrap justify-between gap-x-4 text-sm">
              <span className="text-foreground">{describeDealChange(deal.side, h)}</span>
              <time dateTime={h.changed_at} className="text-muted-foreground">
                {formatDate(new Date(h.changed_at), 'MMM d, yyyy, h:mm a')}
              </time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
