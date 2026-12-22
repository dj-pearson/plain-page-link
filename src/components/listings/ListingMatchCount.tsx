/** "3 buyers match" on a listing, which opens the list of them (US-708). */
import { matchCountText, type ListingMatchCount as Count } from '@/hooks/useListingMatches';

interface ListingMatchCountProps {
  address: string;
  /** Undefined when there is nothing to say: not active, or no open buyers. */
  count: Count | undefined;
  onOpen(): void;
}

export function ListingMatchCount({ address, count, onOpen }: ListingMatchCountProps) {
  if (!count) return null;
  const text = matchCountText(count);
  if (count.buyers + count.to_check === 0) {
    return <p className="flex min-h-[44px] items-center text-sm text-muted-foreground">{text}</p>;
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${text}: ${address}`}
      className="flex min-h-[44px] items-center rounded-md text-left text-sm font-medium text-brand-700 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-brand-400"
    >
      {text}
    </button>
  );
}
