/** Marking a deal lost, which asks why (US-707). */
import { useState, type FormEvent } from 'react';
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
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { dealClientName, type Deal } from '@/hooks/useDeals';
import { useCloseDeal } from '@/hooks/useCloseDeal';

export function LoseDealDialog({
  deal,
  onClose,
  onDone,
}: {
  deal: Deal;
  onClose(): void;
  onDone(): void;
}) {
  const { loseDeal } = useCloseDeal();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('Say why, even in a few words');
      document.getElementById('lost-reason')?.focus();
      return;
    }
    setError('');
    try {
      await loseDeal.mutateAsync({ dealId: deal.id, reason: reason.trim() });
    } catch {
      setError('Nothing was saved. Check your connection, then try again.');
      return;
    }
    toast.success('Deal marked lost');
    onDone();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !loseDeal.isPending && onClose()}>
      <DialogContent>
        <DialogHeader className="text-left">
          <DialogTitle>Mark lost</DialogTitle>
          <DialogDescription>
            {dealClientName(deal)} stays in your clients, and you can reopen the deal later.
          </DialogDescription>
        </DialogHeader>
        <form noValidate className="space-y-5" onSubmit={(e) => void submit(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="lost-reason">What happened?</Label>
            <Textarea
              id="lost-reason"
              rows={3}
              maxLength={1000}
              placeholder="Chose another agent, financing fell through, decided to wait…"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              aria-invalid={!!error}
              aria-describedby={error ? 'lost-reason-error' : undefined}
            />
            {error && (
              <p id="lost-reason-error" role="alert" className="text-sm text-red-600">
                {error}
              </p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              disabled={loseDeal.isPending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" className="min-h-[44px]" disabled={loseDeal.isPending}>
              {loseDeal.isPending ? 'Saving…' : 'Mark lost'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
