/**
 * Whether one client has agreed to marketing email (US-703).
 *
 * Most clients start with nothing on record: an imported list or a past sale is
 * not agreement. The agent can record agreement they hold, by saying how and
 * when and confirming a statement that is kept with the record, and can record
 * that a client asked to stop. Nobody but the client can undo a stop.
 */
import { useId, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import {
  useClientConsent,
  type ClientConsentChange,
  type ClientConsentStatus,
} from '@/hooks/useClientEmail';
import { formatDate } from '@/lib/dateFormat';
import {
  AGENT_CONSENT_WORDING,
  CONSENT_METHODS,
  isConsentMethod,
} from '../../../supabase/functions/_shared/email-consent';

const DAY = 'MMM d, yyyy';

const FORM_NAMES: Record<string, string> = {
  profile_form: 'a form on your page',
  contact_form: 'your contact form',
  page_form: 'the contact form on your page',
  showing_form: 'your booking form',
  open_house: 'your open house sign-in',
};

function describe(status: ClientConsentStatus): string {
  switch (status.state) {
    case 'agreed': {
      const { source, origin, agreed_at: at } = status.consent;
      if (source === 'form') {
        return `Agreed on ${formatDate(new Date(at), DAY)}, on ${FORM_NAMES[origin] ?? 'one of your forms'}.`;
      }
      // Stored as a day, so it is read as one: midnight UTC is the day before here.
      const day = formatDate(new Date(`${at.slice(0, 10)}T12:00:00`), DAY);
      const how = isConsentMethod(origin) ? `, ${CONSENT_METHODS[origin].toLowerCase()}` : '';
      return `Agreed on ${day}${how}. You recorded this.`;
    }
    case 'none':
      return 'No agreement on record, so AgentBio will not send this client marketing email for you.';
    case 'unsubscribed':
      return `Unsubscribed on ${formatDate(new Date(status.since), DAY)}. AgentBio will not send them marketing email for you, even if you delete them and add them again.`;
    case 'blocked':
      return 'Email to this address bounced, was marked as spam, or was turned off by its owner, so AgentBio will not send to it.';
    case 'locked':
      return "This client came from a lead over your plan's monthly limit.";
    case 'no_email':
      return 'Add an email address first.';
  }
}

function localToday(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

export function MarketingEmailConsent({ contactId }: { contactId: string }) {
  const id = useId();
  const { toast } = useToast();
  const { status, isLoading, isError, refetch, change } = useClientConsent(contactId);
  const [open, setOpen] = useState<'record' | 'stop' | null>(null);

  const submit = (input: ClientConsentChange) =>
    change.mutate(input, {
      onSuccess: () => {
        setOpen(null);
        toast({
          title: input.action === 'stop' ? 'Marketing email stopped' : 'Agreement recorded',
        });
      },
      onError: () =>
        toast({
          title: 'That was not saved',
          description: 'Please check this client’s email status and try again.',
          variant: 'destructive',
        }),
    });

  const canChange = status?.state === 'agreed' || status?.state === 'none';

  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-3">
      <h3 id={`${id}-heading`} className="text-sm font-semibold text-foreground">
        Marketing email
      </h3>
      {isError ? (
        <SectionLoadError
          message="We could not check whether this client agreed to marketing email."
          onRetry={() => void refetch()}
          retryLabel="Retry checking marketing email"
        />
      ) : isLoading || !status ? (
        <p className="text-sm text-muted-foreground">Checking…</p>
      ) : (
        <p className="max-w-prose text-sm text-foreground">{describe(status)}</p>
      )}

      {canChange && open === null && (
        <div className="flex flex-col gap-2 sm:flex-row">
          {status.state === 'none' && (
            <Button variant="outline" className="min-h-[44px]" onClick={() => setOpen('record')}>
              Record their agreement
            </Button>
          )}
          <Button variant="ghost" className="min-h-[44px]" onClick={() => setOpen('stop')}>
            They asked me to stop
          </Button>
        </div>
      )}

      {canChange && open === 'record' && (
        <RecordForm
          id={id}
          busy={change.isPending}
          onCancel={() => setOpen(null)}
          onSave={(input) => submit(input)}
        />
      )}

      {canChange && open === 'stop' && (
        <div className="space-y-3">
          <p className="max-w-prose text-sm text-foreground">
            AgentBio will stop sending this client marketing email for you. You will not be able to
            turn it back on.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              variant="destructive"
              className="min-h-[44px]"
              disabled={change.isPending}
              onClick={() => submit({ action: 'stop' })}
            >
              {change.isPending && (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Stop marketing email
            </Button>
            <Button
              variant="ghost"
              className="min-h-[44px]"
              disabled={change.isPending}
              onClick={() => setOpen(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

function RecordForm({
  id,
  busy,
  onCancel,
  onSave,
}: {
  id: string;
  busy: boolean;
  onCancel: () => void;
  onSave: (input: Extract<ClientConsentChange, { action: 'record' }>) => void;
}) {
  const [method, setMethod] = useState('');
  const [agreedOn, setAgreedOn] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const today = localToday();

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!isConsentMethod(method)) return setProblem('Choose how they agreed.');
    if (!agreedOn || agreedOn > today) return setProblem('Enter the day they agreed.');
    if (!confirmed) return setProblem('Tick the statement if it is true.');
    setProblem(null);
    onSave({ action: 'record', method, agreedOn });
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor={`${id}-method`}>How did they agree?</Label>
          <select
            id={`${id}-method`}
            className="min-h-[44px] w-full rounded-md border border-input bg-background px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-ring sm:text-sm"
            value={method}
            onChange={(e) => setMethod(e.target.value)}
          >
            <option value="">Choose one</option>
            {Object.entries(CONSENT_METHODS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-date`}>When?</Label>
          <Input
            id={`${id}-date`}
            type="date"
            className="min-h-[44px]"
            min="2000-01-01"
            max={today}
            value={agreedOn}
            onChange={(e) => setAgreedOn(e.target.value)}
          />
        </div>
      </div>
      <label
        htmlFor={`${id}-confirm`}
        className="flex min-h-[44px] max-w-prose cursor-pointer items-start gap-3 py-2 text-sm leading-relaxed"
      >
        <input
          id={`${id}-confirm`}
          type="checkbox"
          className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        <span>{AGENT_CONSENT_WORDING}</span>
      </label>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" className="min-h-[44px]" disabled={busy}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          Save
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="min-h-[44px]"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
