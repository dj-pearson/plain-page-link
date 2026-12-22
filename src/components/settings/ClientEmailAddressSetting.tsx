/**
 * The agent's business postal address (US-703). US law requires one in every
 * marketing email, so AgentBio sends none until it is saved. It is printed in
 * each email, and the card says so before the agent types their home address.
 */
import { useState, type FormEvent } from 'react';
import { Loader2, Mail } from 'lucide-react';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { usePostalAddress, type PostalAddress } from '@/hooks/useClientEmail';

const EMPTY: PostalAddress = { street: '', city: '', region: '', postal_code: '' };

/** Lengths match the checks on client_email_settings. */
const FIELDS: {
  key: keyof PostalAddress;
  label: string;
  min: number;
  max: number;
  error: string;
  autoComplete: string;
}[] = [
  {
    key: 'street',
    label: 'Street address or PO box',
    min: 3,
    max: 120,
    error: 'Enter a street address or PO box',
    autoComplete: 'street-address',
  },
  {
    key: 'city',
    label: 'City',
    min: 2,
    max: 80,
    error: 'Enter a city',
    autoComplete: 'address-level2',
  },
  {
    key: 'region',
    label: 'State',
    min: 2,
    max: 60,
    error: 'Enter a state',
    autoComplete: 'address-level1',
  },
  {
    key: 'postal_code',
    label: 'ZIP code',
    min: 3,
    max: 12,
    error: 'Enter a ZIP code',
    autoComplete: 'postal-code',
  },
];

export function ClientEmailAddressSetting() {
  const { toast } = useToast();
  const { address, isLoading, isError, refetch, save } = usePostalAddress();
  // Only what the agent has changed; the rest shows what is saved.
  const [edits, setEdits] = useState<Partial<PostalAddress>>({});
  const [errors, setErrors] = useState<Partial<Record<keyof PostalAddress, string>>>({});
  const values: PostalAddress = { ...(address ?? EMPTY), ...edits };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const next = { ...EMPTY };
    const problems: typeof errors = {};
    for (const { key, min, error } of FIELDS) {
      next[key] = values[key].trim();
      if (next[key].length < min) problems[key] = error;
    }
    setErrors(problems);
    const first = FIELDS.find(({ key }) => problems[key]);
    if (first) {
      document.getElementById(`client-email-${first.key}`)?.focus();
      return;
    }
    save.mutate(next, {
      onSuccess: () => {
        setEdits({});
        toast({ title: 'Postal address saved' });
      },
      onError: () =>
        toast({
          title: 'Could not save your postal address',
          description: 'Nothing was changed. Please try again.',
          variant: 'destructive',
        }),
    });
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <Mail className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          <div>
            <CardTitle>Postal address for client email</CardTitle>
            <CardDescription>
              The law requires a postal address in marketing email. Yours is printed at the bottom
              of each one, where every client who gets it can read it, so use your office or a PO
              box if you would rather not share your home.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {isError ? (
          <SectionLoadError
            message="Your postal address did not load."
            onRetry={() => void refetch()}
            retryLabel="Retry loading your postal address"
          />
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-6">
              {FIELDS.map(({ key, label, max, autoComplete }) => {
                const id = `client-email-${key}`;
                return (
                  <div
                    key={key}
                    className={
                      key === 'street' ? 'space-y-2 sm:col-span-6' : 'space-y-2 sm:col-span-2'
                    }
                  >
                    <Label htmlFor={id}>{label}</Label>
                    <Input
                      id={id}
                      autoComplete={autoComplete}
                      maxLength={max}
                      value={values[key]}
                      disabled={isLoading || save.isPending}
                      error={!!errors[key]}
                      errorId={errors[key] ? `${id}-error` : undefined}
                      onChange={(e) => setEdits((prev) => ({ ...prev, [key]: e.target.value }))}
                    />
                    {errors[key] && (
                      <p id={`${id}-error`} className="text-sm text-destructive">
                        {errors[key]}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
            <Button
              type="submit"
              className="min-h-[44px] w-full sm:w-auto"
              disabled={isLoading || save.isPending}
            >
              {save.isPending && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Save postal address
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
