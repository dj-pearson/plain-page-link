/** The fields of a deal, for starting one and for editing one. */
import { useMemo, type ReactNode } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useListings } from '@/hooks/useListings';
import type { Deal, DealInput } from '@/hooks/useDeals';
import {
  BLANK_CRITERIA,
  criteriaErrors,
  criteriaFromDeal,
  hasCriteria,
  toBuyerCriteria,
  type CriteriaText,
} from '@/lib/buyerCriteria';
import { DEAL_STAGES, estimatedCommission, parseAmount, type DealSide } from '@/lib/deals';
import { formatPrice } from '@/lib/format';
import { DealCriteriaFields } from './DealCriteriaFields';

const NONE = 'none';
/** The largest amount numeric(14, 2) holds. */
const MAX_PRICE = 999_999_999_999;

const schema = z
  .object({
    client: z.string().min(1, 'Choose a client'),
    side: z.enum(['buy', 'sell']),
    stage: z.string(),
    criteria: z.object({
      min_price: z.string(),
      max_price: z.string(),
      min_beds: z.string(),
      min_baths: z.string(),
      types: z.array(z.string()),
      areas: z.string(),
    }),
    listing_id: z.string(),
    property_address: z.string().max(300, 'Keep this under 300 characters'),
    expected_price: z.string(),
    commission_type: z.enum(['none', 'percent', 'flat']),
    commission_value: z.string(),
    expected_close_date: z.string(),
    notes: z.string().max(10000, 'Keep this under 10,000 characters'),
  })
  .superRefine((v, ctx) => {
    const price = parseAmount(v.expected_price);
    if (price === undefined || (price !== null && (price <= 0 || price > MAX_PRICE))) {
      ctx.addIssue({
        code: 'custom',
        path: ['expected_price'],
        message: 'Enter the price in full, like 450,000',
      });
    }
    if (v.side === 'buy') {
      for (const [field, message] of Object.entries(criteriaErrors(v.criteria))) {
        ctx.addIssue({ code: 'custom', path: ['criteria', field], message });
      }
    }
    if (v.commission_type === 'none') return;
    const percent = v.commission_type === 'percent';
    const value = parseAmount(v.commission_value, percent ? 4 : 2);
    if (!value || value > (percent ? 100 : MAX_PRICE)) {
      ctx.addIssue({
        code: 'custom',
        path: ['commission_value'],
        message: percent
          ? 'Enter a percentage up to 100, like 2.5'
          : 'Enter an amount in dollars, like 9,000',
      });
    }
  });

export type DealFormValues = z.infer<typeof schema>;

const numberText = (n: number | null) =>
  n === null ? '' : n.toLocaleString('en-US', { maximumFractionDigits: 4 });

export function valuesFromDeal(deal: Deal): DealFormValues {
  return {
    client: deal.contact_id ?? 'removed',
    side: deal.side as DealSide,
    stage: deal.stage,
    criteria: criteriaFromDeal(deal),
    listing_id: deal.listing_id ?? NONE,
    property_address: deal.property_address ?? '',
    expected_price: numberText(deal.expected_price),
    commission_type: (deal.commission_type as 'percent' | 'flat' | null) ?? NONE,
    commission_value: numberText(deal.commission_value),
    expected_close_date: deal.expected_close_date ?? '',
    notes: deal.notes ?? '',
  };
}

export function blankValues(
  side: DealSide,
  client = '',
  property_address = '',
  criteria: CriteriaText = BLANK_CRITERIA
): DealFormValues {
  return {
    client,
    side,
    stage: DEAL_STAGES[side][0].value,
    criteria,
    listing_id: NONE,
    property_address,
    expected_price: '',
    commission_type: NONE,
    commission_value: '',
    expected_close_date: '',
    notes: '',
  };
}

/**
 * The columns the form writes. The values have passed the schema. Buyer
 * criteria are sent only when there are some to store or to clear, so a deal
 * without any still saves on a database that has no columns for them yet.
 */
export function toDealInput(v: DealFormValues, saved?: Deal): DealInput {
  const criteria = v.side === 'buy' ? toBuyerCriteria(v.criteria) : {};
  const hasCommission = v.commission_type !== NONE;
  return {
    property_address: v.property_address.trim() || null,
    listing_id: v.listing_id === NONE ? null : v.listing_id,
    expected_price: parseAmount(v.expected_price) ?? null,
    commission_type: hasCommission ? (v.commission_type as 'percent' | 'flat') : null,
    commission_value: hasCommission ? (parseAmount(v.commission_value, 4) ?? null) : null,
    expected_close_date: v.expected_close_date || null,
    notes: v.notes.trim() || null,
    ...(hasCriteria(criteria) || hasCriteria(saved ?? {}) ? criteria : {}),
  };
}

interface DealFormProps {
  defaults: DealFormValues;
  isEditing: boolean;
  /** Who the deal is for; the form only holds the chosen value. */
  renderClient?(field: {
    value: string;
    onChange(v: string): void;
    error?: string;
    side: DealSide;
  }): ReactNode;
  onSubmit(values: DealFormValues): Promise<void>;
  onCancel(): void;
}

export function DealForm({ defaults, isEditing, renderClient, onSubmit, onCancel }: DealFormProps) {
  const { listings, isLoading: listingsLoading } = useListings();
  const {
    control,
    register,
    handleSubmit,
    watch,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<DealFormValues>({ resolver: zodResolver(schema), defaultValues: defaults });

  const [side, listingId, commissionType, commissionText, priceText] = watch([
    'side',
    'listing_id',
    'commission_type',
    'commission_value',
    'expected_price',
  ]);

  // A listing that has since sold still has to show as the one chosen.
  const options = useMemo(
    () =>
      listings.filter(
        (l) => l.id === listingId || !['sold', 'off_market'].includes(l.status ?? '')
      ),
    [listings, listingId]
  );

  const chooseListing = (id: string) => {
    setValue('listing_id', id);
    const listing = listings.find((l) => l.id === id);
    if (!listing) return;
    setValue('property_address', [listing.address, listing.city].filter(Boolean).join(', '));
    // listings.price is text; one that is not a plain number is left for the agent.
    const price = parseAmount(listing.price);
    if (price && !getValues('expected_price').trim()) setValue('expected_price', numberText(price));
  };

  const worth =
    commissionType === 'percent'
      ? estimatedCommission({
          expected_price: parseAmount(priceText) ?? null,
          commission_type: 'percent',
          commission_value: parseAmount(commissionText, 4) ?? null,
        })
      : null;

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" noValidate>
      {renderClient && (
        <Controller
          control={control}
          name="client"
          render={({ field }) => (
            <>
              {renderClient({
                value: field.value,
                onChange: (v) => setValue('client', v, { shouldValidate: v !== '' }),
                error: errors.client?.message,
                side,
              })}
            </>
          )}
        />
      )}

      {!isEditing && (
        <div className="grid gap-5 sm:grid-cols-2">
          <fieldset>
            <legend className="text-sm font-medium text-foreground">They are</legend>
            <div className="mt-1 flex gap-6">
              {(['buy', 'sell'] as const).map((s) => (
                <label key={s} className="flex min-h-[44px] items-center gap-2 text-sm">
                  <input
                    type="radio"
                    value={s}
                    className="h-5 w-5 accent-brand-600"
                    {...register('side', {
                      onChange: () => setValue('stage', DEAL_STAGES[getValues('side')][0].value),
                    })}
                  />
                  {s === 'buy' ? 'Buying' : 'Selling'}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="space-y-1.5">
            <Label htmlFor="deal-stage">Stage</Label>
            <Controller
              control={control}
              name="stage"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="deal-stage" className="min-h-[44px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DEAL_STAGES[side].map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </div>
        </div>
      )}

      {side === 'buy' && (
        <DealCriteriaFields control={control} register={register} errors={errors.criteria} />
      )}

      {(options.length > 0 || listingsLoading) && (
        <div className="space-y-1.5">
          <Label htmlFor="deal-listing">Your listing</Label>
          <Select value={listingId} onValueChange={chooseListing} disabled={listingsLoading}>
            <SelectTrigger id="deal-listing" className="min-h-[44px]">
              <SelectValue placeholder="Loading listings…" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>Not one of my listings</SelectItem>
              {options.map((l) => (
                <SelectItem key={l.id} value={l.id}>
                  {[l.address, l.city].filter(Boolean).join(', ')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="deal-address">Property address</Label>
        <Input
          id="deal-address"
          className="min-h-[44px]"
          placeholder={side === 'buy' ? 'Leave blank until they choose one' : undefined}
          aria-invalid={!!errors.property_address}
          {...register('property_address')}
        />
        {errors.property_address && (
          <p className="text-sm text-red-600">{errors.property_address.message}</p>
        )}
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="deal-price">Expected price ($)</Label>
          <Input
            id="deal-price"
            inputMode="decimal"
            className="min-h-[44px]"
            aria-invalid={!!errors.expected_price}
            aria-describedby={errors.expected_price ? 'deal-price-error' : undefined}
            {...register('expected_price')}
          />
          {errors.expected_price && (
            <p id="deal-price-error" className="text-sm text-red-600">
              {errors.expected_price.message}
            </p>
          )}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="deal-close">Expected closing date</Label>
          <Input
            id="deal-close"
            type="date"
            className="min-h-[44px]"
            {...register('expected_close_date')}
          />
        </div>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="deal-commission-type">Commission</Label>
          <Controller
            control={control}
            name="commission_type"
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="deal-commission-type" className="min-h-[44px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Not set</SelectItem>
                  <SelectItem value="percent">Percent of the price</SelectItem>
                  <SelectItem value="flat">Flat amount</SelectItem>
                </SelectContent>
              </Select>
            )}
          />
        </div>
        {commissionType !== NONE && (
          <div className="space-y-1.5">
            <Label htmlFor="deal-commission">
              {commissionType === 'percent' ? 'Percent (%)' : 'Amount ($)'}
            </Label>
            <Input
              id="deal-commission"
              inputMode="decimal"
              className="min-h-[44px]"
              aria-invalid={!!errors.commission_value}
              aria-describedby={
                errors.commission_value
                  ? 'deal-commission-error'
                  : worth !== null
                    ? 'deal-commission-note'
                    : undefined
              }
              {...register('commission_value')}
            />
            {errors.commission_value && (
              <p id="deal-commission-error" className="text-sm text-red-600">
                {errors.commission_value.message}
              </p>
            )}
            {worth !== null && (
              <p id="deal-commission-note" className="text-sm text-muted-foreground">
                {formatPrice(worth)} at the expected price
              </p>
            )}
          </div>
        )}
      </div>
      <p className="-mt-2 text-sm text-muted-foreground">
        Only you see your deals. Teammates and visitors never do.
      </p>

      <div className="space-y-1.5">
        <Label htmlFor="deal-notes">Notes</Label>
        <Textarea id="deal-notes" rows={3} {...register('notes')} />
        {errors.notes && <p className="text-sm text-red-600">{errors.notes.message}</p>}
      </div>

      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {isEditing ? 'Save changes' : 'Start the deal'}
        </Button>
      </DialogFooter>
    </form>
  );
}
