/** On a sold listing: whether visitors see its price, and changing that (US-747). */
import { toast } from 'sonner';
import type { Listing } from '@/hooks/useListings';
import type { useSalePricePrivacy } from '@/hooks/useSalePricePrivacy';
import { errorHandler } from '@/lib/errorHandler';
import { cn } from '@/lib/utils';

interface SalePricePrivacyProps {
  listing: Pick<Listing, 'id' | 'address' | 'status' | 'price' | 'price_private'>;
  privacy: Pick<ReturnType<typeof useSalePricePrivacy>, 'isAvailable' | 'setHidden'>;
  className?: string;
}

export function SalePricePrivacy({ listing, privacy, className }: SalePricePrivacyProps) {
  const isHidden = !!listing.price_private;
  if (!privacy.isAvailable) return null;
  if (listing.status !== 'sold') {
    // For sale again, and no asking price was ever known to put back.
    return isHidden && !listing.price ? (
      <p className={cn('text-xs text-muted-foreground', className)}>
        No price. Edit the listing to add the asking price.
      </p>
    ) : null;
  }

  const change = async () => {
    try {
      await privacy.setHidden.mutateAsync({ listingId: listing.id, hidden: !isHidden });
      if (isHidden) toast.success('Visitors can see the price again');
      else {
        toast.success('Price hidden from visitors', {
          description:
            'Your page can take a few minutes to catch up. If the description mentions the price, edit that too.',
        });
      }
    } catch (error) {
      errorHandler.captureException(error as Error, {
        action: 'set_sale_price_privacy',
        component: 'SalePricePrivacy',
      });
      toast.error('That was not saved. Check your connection, then try again.');
    }
  };

  return (
    <div className={cn('flex flex-wrap items-center gap-x-2 text-xs', className)}>
      {isHidden && <span className="text-muted-foreground">Visitors see no price.</span>}
      <button
        type="button"
        onClick={() => void change()}
        disabled={privacy.setHidden.isPending}
        aria-label={`${isHidden ? 'Show' : 'Hide'} the sale price of ${listing.address}`}
        className="inline-flex min-h-[44px] items-center rounded font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        {isHidden ? 'Show price' : 'Hide price'}
      </button>
    </div>
  );
}
