/**
 * Offers to make the home a client has just bought their address (US-722). The
 * address on file is shown first, so nothing is replaced unseen; without it
 * there is no offer.
 */
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useContactAddress } from '@/hooks/useContactAddress';
import { addressLine } from '@/hooks/useMergeContacts';
import type { AddressParts } from '@/lib/splitAddress';

const FIELDS: { key: keyof AddressParts; label: string; className: string; maxLength: number }[] = [
  { key: 'address', label: 'Street address', className: 'sm:col-span-6', maxLength: 300 },
  { key: 'city', label: 'City', className: 'sm:col-span-3', maxLength: 100 },
  { key: 'state', label: 'State', className: 'sm:col-span-1', maxLength: 50 },
  { key: 'zip_code', label: 'ZIP', className: 'sm:col-span-2', maxLength: 20 },
];

export function NewHomeAddress({
  contactId,
  clientName,
  home,
  saves,
  error,
  onSavesChange,
  onEdit,
}: {
  contactId: string;
  clientName: string;
  home: AddressParts;
  saves: boolean;
  error?: string;
  onSavesChange(saves: boolean): void;
  onEdit(edit: Partial<AddressParts>): void;
}) {
  const { data: onFile, isError } = useContactAddress(contactId);

  if (isError) {
    return (
      <p className="text-sm text-muted-foreground">
        {clientName}&apos;s address on file did not load, so it cannot be changed here. You can edit
        it on their client page.
      </p>
    );
  }
  if (!onFile) return null;
  const old = addressLine(onFile);
  if (!saves && old && old.toLowerCase() === addressLine(home).toLowerCase()) return null;

  return (
    <fieldset className="min-w-0 space-y-3">
      <label className="flex min-h-[44px] items-center gap-3 text-sm text-foreground">
        <input
          type="checkbox"
          checked={saves}
          onChange={(e) => onSavesChange(e.target.checked)}
          className="h-5 w-5 shrink-0 accent-brand-600"
        />
        <span>
          This is {clientName}&apos;s new home: save it as their address
          <span className="block text-muted-foreground">
            {old ? `Replaces ${old}` : 'They have no address on file'}
          </span>
        </span>
      </label>
      {saves && (
        <div className="grid gap-3 sm:grid-cols-6">
          {FIELDS.map(({ key, label, className, maxLength }) => {
            const id = key === 'address' ? 'close-home' : `close-home-${key}`;
            const wrong = key === 'address' && error;
            return (
              <div key={key} className={`space-y-1.5 ${className}`}>
                <Label htmlFor={id}>{label}</Label>
                <Input
                  id={id}
                  className="min-h-[44px]"
                  maxLength={maxLength}
                  value={home[key]}
                  onChange={(e) => onEdit({ [key]: e.target.value })}
                  aria-invalid={!!wrong}
                  aria-describedby={wrong ? 'close-home-error' : undefined}
                />
                {wrong && (
                  <p id="close-home-error" className="text-sm text-red-600">
                    {error}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}
