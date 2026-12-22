/** The agent's active listings that suit a buyer (US-708), from the saved deal. */
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { useListingsForDeal, type ListingBuyerMatch } from '@/hooks/useListingMatches';
import { parseAmount } from '@/lib/deals';
import { formatPrice } from '@/lib/format';

/** listings.price is text; one that is not a plain number is shown as it was typed. */
const priceLabel = (price: string) => {
  const amount = parseAmount(price);
  return amount ? formatPrice(amount) : price;
};

export function MatchingListings({ dealId }: { dealId: string }) {
  const { matches, isError, isUnavailable, refetch } = useListingsForDeal(dealId);
  if (isUnavailable) return null;
  const fits = matches?.filter((m) => m.is_match) ?? [];
  const toCheck = matches?.filter((m) => !m.is_match) ?? [];

  return (
    <section aria-labelledby="deal-listings" className="border-t border-border pt-4">
      <h3 id="deal-listings" className="text-sm font-semibold text-foreground">
        Your listings that fit
      </h3>
      {isError ? (
        <SectionLoadError
          message="The matching listings did not load."
          onRetry={() => void refetch()}
        />
      ) : !matches ? (
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          Checking your listings…
        </p>
      ) : (
        <>
          {fits.length > 0 ? (
            <Homes homes={fits} />
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">
              None of your active listings fit what is saved here.
            </p>
          )}
          {toCheck.length > 0 && (
            <>
              <h4 className="mt-4 text-sm font-medium text-foreground">Check these yourself</h4>
              <p className="text-sm text-muted-foreground">
                The listing is missing something this buyer asked for.
              </p>
              <Homes homes={toCheck} />
            </>
          )}
        </>
      )}
    </section>
  );
}

function Homes({ homes }: { homes: ListingBuyerMatch[] }) {
  return (
    <ul className="mt-2 space-y-3">
      {homes.map((m) => (
        <li key={m.listing_id} className="text-sm">
          <p className="flex flex-wrap justify-between gap-x-4 font-medium text-foreground">
            <span className="min-w-0 break-words">{m.address}</span>
            <span>{priceLabel(m.price)}</span>
          </p>
          <p className="text-muted-foreground">{m.reason}</p>
        </li>
      ))}
    </ul>
  );
}
