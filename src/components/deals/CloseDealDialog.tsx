/**
 * The closing of a deal (US-707): its date, final price and property. On a deal
 * that is already closed, the same form corrects them.
 */
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useListings } from '@/hooks/useListings';
import { dealClientName, type Deal } from '@/hooks/useDeals';
import { dealErrorMessage, useCloseDeal, type CloseDealResult } from '@/hooks/useCloseDeal';
import { useSalePricePrivacy } from '@/hooks/useSalePricePrivacy';
import { formatDate } from '@/lib/dateFormat';
import { parseAmount } from '@/lib/deals';
import { calendarDateInDays, parseCalendarDate, todayCalendarDate } from '@/lib/localDate';
import { planLimitKeyFromError } from '@/lib/planLimits';
import { errorHandler } from '@/lib/errorHandler';
import { splitAddress, type AddressParts } from '@/lib/splitAddress';
import { useSaveContactAddress } from '@/hooks/useContactAddress';
import { NewHomeAddress } from './NewHomeAddress';
import { PlanRefusal } from './PlanRefusal';

const NONE = 'none';
/** The largest amount numeric(14, 2) holds. */
const MAX_PRICE = 999_999_999_999;
const REVIEW_DAYS = 7;

type Errors = Partial<Record<'date' | 'price' | 'address' | 'home', string>>;

/** The day to ask for a review, in words, or null while there is no date. */
function reviewDay(closeDate: string): string | null {
  const closed = parseCalendarDate(closeDate);
  const due = closed && parseCalendarDate(calendarDateInDays(REVIEW_DAYS, closed));
  return due && formatDate(due, 'MMM d, yyyy');
}

/** What a close did, for the message that follows it. */
export function describeClose(result: CloseDealResult, deal: Deal, closeDate: string): string {
  const day = reviewDay(closeDate);
  return [
    result.client_updated && `${dealClientName(deal)} is now a past client.`,
    result.anniversary === 'added' && 'You will be reminded of the date every year.',
    result.anniversary === 'kept' && 'The anniversary you had entered was kept.',
    result.listing_sold && 'Your listing is marked sold.',
    result.review_added && day && `Ask for a review on ${day}: it is in your follow-ups.`,
  ]
    .filter(Boolean)
    .join(' ');
}

export function CloseDealDialog({
  deal,
  onClose,
  onDone,
}: {
  deal: Deal;
  onClose(): void;
  onDone(): void;
}) {
  const isCorrection = deal.status === 'won';
  const isSale = deal.side === 'sell';
  const { closeDeal } = useCloseDeal();
  const { listings } = useListings();

  const today = todayCalendarDate();
  const expected = deal.expected_close_date;
  const [closeDate, setCloseDate] = useState(
    deal.actual_close_date ?? (expected && expected < today ? expected : today)
  );
  const [price, setPrice] = useState(
    (deal.final_price ?? deal.expected_price)?.toLocaleString('en-US') ?? ''
  );
  const [address, setAddress] = useState(deal.property_address ?? '');
  const [listingId, setListingId] = useState(NONE);
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<unknown>(null);
  // Off until ticked: a purchase can be a rental or a second home, and only
  // the agent knows. What is typed there wins over the property address.
  const [savesHome, setSavesHome] = useState(false);
  const [homeEdits, setHomeEdits] = useState<Partial<AddressParts>>({});
  const home = { ...splitAddress(address), ...homeEdits };
  const saveAddress = useSaveContactAddress();
  const isPending = closeDeal.isPending || saveAddress.isPending;

  const linked = listings.find((l) => l.id === deal.listing_id);
  const candidates = listings.filter((l) => !['sold', 'draft'].includes(l.status ?? ''));
  const canPickListing = isSale && !isCorrection && !deal.listing_id && candidates.length > 0;
  const marksSold = isSale && !isCorrection && (!!deal.listing_id || listingId !== NONE);
  const day = reviewDay(closeDate);

  // Asked only where it can be kept: the listing is or becomes sold, and the
  // database can hide a price (US-747). Ticked unless it is hidden already.
  const privacy = useSalePricePrivacy();
  const [showPriceEdit, setShowPriceEdit] = useState<boolean | null>(null);
  const listing = linked ?? candidates.find((l) => l.id === listingId);
  const asksShowPrice =
    privacy.isAvailable && (marksSold || (isSale && isCorrection && linked?.status === 'sold'));
  const showPrice = showPriceEdit ?? !listing?.price_private;

  const chooseListing = (id: string) => {
    setListingId(id);
    const listing = candidates.find((l) => l.id === id);
    if (listing) setAddress([listing.address, listing.city].filter(Boolean).join(', '));
  };

  const submit = async (markListingSold: boolean) => {
    const amount = parseAmount(price);
    const found: Errors = {};
    if (!parseCalendarDate(closeDate)) found.date = 'Enter the day it closed';
    else if (closeDate > today) found.date = 'The closing date cannot be in the future';
    if (!amount || amount > MAX_PRICE) found.price = 'Enter the price in full, like 450,000';
    if (!address.trim()) found.address = 'Enter the address of the property';
    if (savesHome && !home.address.trim()) found.home = 'Enter the street address';
    setErrors(found);
    setFailure(null);
    const first = (['date', 'price', 'address', 'home'] as const).find((k) => found[k]);
    if (first || !amount) {
      document.getElementById(`close-${first}`)?.focus();
      return;
    }
    try {
      const result = await closeDeal.mutateAsync({
        dealId: deal.id,
        closeDate,
        finalPrice: amount,
        address: address.trim(),
        listingId: listingId === NONE ? undefined : listingId,
        markListingSold,
        ...(asksShowPrice && { showPrice }),
      });
      if (savesHome && deal.contact_id) {
        try {
          await saveAddress.mutateAsync({ contactId: deal.contact_id, address: home });
        } catch (error) {
          errorHandler.captureException(error as Error, {
            action: 'save_new_home_address',
            component: 'CloseDealDialog',
          });
          // The deal is closed whatever happens here, so say only what is missing.
          toast.error(`${dealClientName(deal)}'s new address was not saved`, {
            description: 'The deal is closed. Edit the client to add the address.',
          });
        }
      }
      if (result.outcome === 'closed') {
        toast.success('Deal closed', { description: describeClose(result, deal, closeDate) });
      } else {
        toast.success(isCorrection ? 'Closing details saved' : 'This deal was already closed');
      }
      onDone();
    } catch (error) {
      setFailure(error);
    }
  };

  const field = (name: keyof Errors) => ({
    id: `close-${name}`,
    className: 'min-h-[44px]',
    'aria-invalid': !!errors[name],
    'aria-describedby': errors[name] ? `close-${name}-error` : undefined,
  });
  const errorText = (name: keyof Errors) =>
    errors[name] && (
      <p id={`close-${name}-error`} className="text-sm text-red-600">
        {errors[name]}
      </p>
    );

  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <DialogContent>
        <DialogHeader className="text-left">
          <DialogTitle>{isCorrection ? 'Correct the closing details' : 'Mark closed'}</DialogTitle>
          <DialogDescription>
            {dealClientName(deal)}, {isSale ? 'selling' : 'buying'}
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-5"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void submit(true);
          }}
        >
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="close-date">Closing date</Label>
              <Input
                type="date"
                max={today}
                value={closeDate}
                onChange={(e) => setCloseDate(e.target.value)}
                {...field('date')}
              />
              {errorText('date')}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="close-price">Final price ($)</Label>
              <Input
                inputMode="decimal"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                {...field('price')}
              />
              {errorText('price')}
            </div>
          </div>

          {canPickListing && (
            <div className="space-y-1.5">
              <Label htmlFor="close-listing">Your listing</Label>
              <Select value={listingId} onValueChange={chooseListing}>
                <SelectTrigger id="close-listing" className="min-h-[44px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE} className="min-h-[44px]">
                    Not one of my listings
                  </SelectItem>
                  {candidates.map((l) => (
                    <SelectItem key={l.id} value={l.id} className="min-h-[44px]">
                      {[l.address, l.city].filter(Boolean).join(', ')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="close-address">Property address</Label>
            <Input
              maxLength={300}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              {...field('address')}
            />
            {errorText('address')}
          </div>

          {asksShowPrice && (
            <div className="flex items-start gap-3">
              <Checkbox
                id="close-show-price"
                checked={showPrice}
                onCheckedChange={(checked) => setShowPriceEdit(checked === true)}
                aria-describedby="close-show-price-help"
                className="mt-0.5"
              />
              <div className="space-y-1">
                <Label htmlFor="close-show-price">Show the price publicly</Label>
                <p id="close-show-price-help" className="text-sm text-muted-foreground">
                  Untick it if sale prices are private in your state or your client asked. Visitors
                  then see the home as sold, with no sale price and no asking price.
                </p>
              </div>
            </div>
          )}

          {!isSale && !isCorrection && deal.contact_id && (
            <NewHomeAddress
              contactId={deal.contact_id}
              clientName={dealClientName(deal)}
              home={home}
              saves={savesHome}
              error={errors.home}
              onSavesChange={setSavesHome}
              onEdit={(edit) => setHomeEdits((now) => ({ ...now, ...edit }))}
            />
          )}

          <div className="text-sm text-muted-foreground">
            <p>{isCorrection ? 'Saving also corrects:' : 'Closing the deal also:'}</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {isCorrection ? (
                <>
                  <li>the yearly anniversary and the review follow-up, if you still have them</li>
                  {isSale && deal.listing_id && <li>the sold date and price on your listing</li>}
                </>
              ) : (
                <>
                  {deal.contact_id && (
                    <li>
                      makes {dealClientName(deal)} a past client and reminds you of the date every
                      year
                    </li>
                  )}
                  {marksSold && (
                    <li>
                      marks {linked ? linked.address : 'your listing'} sold, so your public page
                      {asksShowPrice && !showPrice
                        ? 'shows it as sold, with no price'
                        : 'shows it as sold for this price'}
                    </li>
                  )}
                  {day && <li>adds a follow-up to ask for a review on {day}</li>}
                </>
              )}
            </ul>
            {!isSale && !isCorrection && deal.listing_id && (
              <p className="mt-2">
                Your own listing stays as it is. Close the seller&apos;s deal to mark it sold.
              </p>
            )}
          </div>

          {planLimitKeyFromError(failure) ? (
            <PlanRefusal
              error={failure}
              nothingChanged="The deal was not closed."
              alternative="Close it and leave the listing as it is"
              isPending={isPending}
              onAlternative={() => void submit(false)}
            />
          ) : (
            !!failure && (
              <p role="alert" className="text-sm text-red-600">
                {dealErrorMessage(
                  failure,
                  'Nothing was saved. Check your connection, then try again.'
                )}
              </p>
            )
          )}

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="min-h-[44px]"
              // A seller's closing waits until the price question can be asked.
              disabled={isPending || (isSale && privacy.isLoading)}
            >
              {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {isCorrection ? 'Save corrections' : 'Mark closed'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
