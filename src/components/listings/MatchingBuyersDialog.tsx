/** The open buyers a listing suits, each with the reason (US-708), and emailing it to them (US-709). */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { SendListing } from '@/components/listings/SendListing';
import { useBuyersForListing, type ListingBuyerMatch } from '@/hooks/useListingMatches';
import { dealStageLabel } from '@/lib/deals';

interface MatchingBuyersDialogProps {
  listing: { id: string; address: string };
  onClose(): void;
}

export function MatchingBuyersDialog({ listing, onClose }: MatchingBuyersDialogProps) {
  const [emailing, setEmailing] = useState(false);
  const [busy, setBusy] = useState(false);

  return (
    // Closing while emails are going out would leave nobody to read who got one.
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="sm:max-w-lg"
        // A stray tap beside the dialog must not throw away an edited message.
        onInteractOutside={(e) => emailing && e.preventDefault()}
      >
        {emailing ? (
          <SendListing
            listing={listing}
            onBack={() => setEmailing(false)}
            onClose={onClose}
            onBusyChange={setBusy}
          />
        ) : (
          <BuyerList listing={listing} onEmail={() => setEmailing(true)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function BuyerList({
  listing,
  onEmail,
}: {
  listing: MatchingBuyersDialogProps['listing'];
  onEmail(): void;
}) {
  const { matches, isError, refetch } = useBuyersForListing(listing.id);
  const fits = matches?.filter((m) => m.is_match) ?? [];
  const toCheck = matches?.filter((m) => !m.is_match) ?? [];

  return (
    <>
      <DialogHeader className="text-left">
        <DialogTitle className="break-words">Buyers for {listing.address}</DialogTitle>
        <DialogDescription>
          From the open buying deals in your pipeline. Only you see this.
        </DialogDescription>
      </DialogHeader>
      {isError ? (
        <SectionLoadError message="The buyers did not load." onRetry={() => void refetch()} />
      ) : !matches ? (
        <p role="status" className="text-sm text-muted-foreground">
          Checking your buyers…
        </p>
      ) : matches.length === 0 ? (
        <p className="text-sm text-foreground">None of your open buyers match this listing.</p>
      ) : (
        <div className="space-y-6">
          {fits.length > 0 && (
            <div className="space-y-3">
              <Buyers buyers={fits} />
              <Button className="w-full sm:w-auto" onClick={onEmail}>
                Email this listing to them
              </Button>
              <p className="text-sm text-muted-foreground">
                You choose who gets it and check the words first.
              </p>
            </div>
          )}
          {toCheck.length > 0 && (
            <section aria-labelledby="buyers-to-check">
              <h3 id="buyers-to-check" className="text-sm font-semibold text-foreground">
                Check these yourself
              </h3>
              <p className="mb-2 mt-1 text-sm text-muted-foreground">
                This listing is missing something they asked for. Edit the listing to fill it in,
                and enter the price as a number.
              </p>
              <Buyers buyers={toCheck} />
            </section>
          )}
        </div>
      )}
    </>
  );
}

function Buyers({ buyers }: { buyers: ListingBuyerMatch[] }) {
  return (
    <ul className="divide-y divide-border">
      {buyers.map((m) => (
        <li key={m.contact_id} className="py-2 text-sm">
          <p className="flex flex-wrap items-center justify-between gap-x-4">
            <Link
              to={`/dashboard/pipeline?side=buy&deal=${m.deal_id}`}
              className="inline-flex min-h-[44px] min-w-0 items-center break-words font-medium text-brand-700 underline"
            >
              {m.client_name}
            </Link>
            <span className="text-foreground">{dealStageLabel('buy', m.stage)}</span>
          </p>
          <p className="text-muted-foreground">{m.reason}</p>
        </li>
      ))}
    </ul>
  );
}
