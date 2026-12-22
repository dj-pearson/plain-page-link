/** What a buyer is looking for, inside the deal form (US-708). Every box is optional. */
import { Controller, type Control, type FieldErrors, type UseFormRegister } from 'react-hook-form';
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
import { BUYER_PROPERTY_TYPES } from '@/lib/buyerCriteria';
import type { DealFormValues } from './DealForm';

const ANY = 'any';
const BEDS = ['1', '2', '3', '4', '5', '6'];
const BATHS = ['1', '1.5', '2', '2.5', '3', '3.5', '4', '5'];

interface DealCriteriaFieldsProps {
  control: Control<DealFormValues>;
  register: UseFormRegister<DealFormValues>;
  errors: FieldErrors<DealFormValues>['criteria'];
}

export function DealCriteriaFields({ control, register, errors }: DealCriteriaFieldsProps) {
  return (
    <fieldset className="space-y-5 border-t border-border pt-4">
      <legend className="sr-only">What they are looking for</legend>
      <div>
        <h3 aria-hidden="true" className="text-sm font-semibold text-foreground">
          What they are looking for
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          We check this against your active listings. Anything left blank fits every home.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-5">
        {(['min_price', 'max_price'] as const).map((name) => (
          <div key={name} className="space-y-1.5">
            <Label htmlFor={`criteria-${name}`}>
              {name === 'min_price' ? 'Lowest price ($)' : 'Highest price ($)'}
            </Label>
            <Input
              id={`criteria-${name}`}
              className="min-h-[44px]"
              autoComplete="off"
              aria-invalid={!!errors?.[name]}
              aria-describedby={errors?.[name] ? `criteria-${name}-error` : undefined}
              {...register(`criteria.${name}`)}
            />
            {errors?.[name] && (
              <p id={`criteria-${name}-error`} className="text-sm text-red-600">
                {errors[name].message}
              </p>
            )}
          </div>
        ))}
        <Minimum control={control} name="min_beds" label="Bedrooms" options={BEDS} />
        <Minimum control={control} name="min_baths" label="Bathrooms" options={BATHS} />
      </div>

      <Controller
        control={control}
        name="criteria.types"
        render={({ field }) => (
          <fieldset>
            <legend className="text-sm font-medium text-foreground">Property types</legend>
            <div className="mt-1 grid grid-cols-2 gap-x-4 sm:grid-cols-3">
              {BUYER_PROPERTY_TYPES.map((t) => (
                <label key={t.value} className="flex min-h-[44px] items-center gap-2 text-sm">
                  <Checkbox
                    className="h-5 w-5"
                    checked={field.value.includes(t.value)}
                    onCheckedChange={(on) =>
                      field.onChange(
                        on === true
                          ? [...field.value, t.value]
                          : field.value.filter((v) => v !== t.value)
                      )
                    }
                  />
                  {t.label}
                </label>
              ))}
            </div>
          </fieldset>
        )}
      />

      <div className="space-y-1.5">
        <Label htmlFor="criteria-areas">Cities or zip codes</Label>
        <Input
          id="criteria-areas"
          className="min-h-[44px]"
          placeholder="Austin, Round Rock, 78704"
          aria-invalid={!!errors?.areas}
          aria-describedby={errors?.areas ? 'criteria-areas-error' : 'criteria-areas-note'}
          {...register('criteria.areas')}
        />
        {errors?.areas ? (
          <p id="criteria-areas-error" className="text-sm text-red-600">
            {errors.areas.message}
          </p>
        ) : (
          <p id="criteria-areas-note" className="text-sm text-muted-foreground">
            Separate them with commas. Neighborhood names are not matched.
          </p>
        )}
      </div>
    </fieldset>
  );
}

function Minimum({
  control,
  name,
  label,
  options,
}: {
  control: Control<DealFormValues>;
  name: 'min_beds' | 'min_baths';
  label: string;
  options: string[];
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={`criteria-${name}`}>{label}</Label>
      <Controller
        control={control}
        name={`criteria.${name}`}
        render={({ field }) => (
          <Select
            value={field.value || ANY}
            onValueChange={(v) => field.onChange(v === ANY ? '' : v)}
          >
            <SelectTrigger id={`criteria-${name}`} className="min-h-[44px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>Any</SelectItem>
              {/* A number the list does not offer still shows as the one stored. */}
              {(field.value && !options.includes(field.value)
                ? [...options, field.value]
                : options
              ).map((n) => (
                <SelectItem key={n} value={n}>
                  {n} or more
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      />
    </div>
  );
}
