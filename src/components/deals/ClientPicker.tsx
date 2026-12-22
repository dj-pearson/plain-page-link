/**
 * Choose one of the agent's clients by typing part of a name.
 *
 * A dropdown of a few hundred people is unusable on a phone, so this is a
 * search box over a short list of buttons.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { contactName, useContacts } from '@/hooks/useContacts';

const SHOWN = 5;

interface ClientPickerProps {
  value: string;
  onChange(id: string): void;
  error?: string;
  label?: string;
  /** Somebody not to offer, such as the client being merged into. */
  exclude?: string;
  /** What to search for at first. */
  initialQuery?: string;
}

export function ClientPicker({
  value,
  onChange,
  error,
  label = 'Client',
  exclude,
  initialQuery = '',
}: ClientPickerProps) {
  const { contacts: all, isLoading, error: loadError, refetch } = useContacts();
  const contacts = exclude ? all.filter((c) => c.id !== exclude) : all;
  const [query, setQuery] = useState(initialQuery);

  if (loadError) {
    return <SectionLoadError message="Your clients did not load." onRetry={() => void refetch()} />;
  }
  if (!isLoading && all.length === 0) {
    return (
      <p className="text-sm text-foreground">
        A deal belongs to a client, and you have none yet.{' '}
        <Link to="/dashboard/clients" className="font-medium text-brand-700 underline">
          Add a client
        </Link>{' '}
        or open a{' '}
        <Link to="/dashboard/leads" className="font-medium text-brand-700 underline">
          lead
        </Link>{' '}
        and choose Start a deal.
      </p>
    );
  }

  const chosen = contacts.find((c) => c.id === value);
  if (chosen) {
    return (
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-foreground">{label}</p>
        <div className="flex min-h-[44px] items-center justify-between gap-3">
          <p className="min-w-0 break-words text-foreground">{contactName(chosen)}</p>
          <Button type="button" variant="outline" onClick={() => onChange('')}>
            Change
          </Button>
        </div>
      </div>
    );
  }

  const q = query.trim().toLowerCase();
  const matches = contacts.filter((c) => contactName(c).toLowerCase().includes(q));

  return (
    <div className="space-y-1.5">
      <Label htmlFor="deal-client">{label}</Label>
      <Input
        id="deal-client"
        type="search"
        autoComplete="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        // Enter picks a lone match rather than submitting half a form.
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (matches.length === 1) onChange(matches[0].id);
        }}
        placeholder={isLoading ? 'Loading clients…' : 'Search by name'}
        className="min-h-[44px]"
        aria-invalid={!!error}
        aria-describedby={error ? 'deal-client-error' : undefined}
      />
      {error && (
        <p id="deal-client-error" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <ul aria-label="Matching clients" className="divide-y divide-border">
        {matches.slice(0, SHOWN).map((c) => (
          <li key={c.id}>
            <button
              type="button"
              onClick={() => onChange(c.id)}
              className="flex min-h-[44px] w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="min-w-0 break-words">{contactName(c)}</span>
              {c.city && <span className="shrink-0 text-muted-foreground">{c.city}</span>}
            </button>
          </li>
        ))}
      </ul>
      {!isLoading && (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {matches.length === 0
            ? 'No client by that name.'
            : matches.length > SHOWN
              ? `${matches.length - SHOWN} more. Keep typing to narrow it down.`
              : ''}
        </p>
      )}
    </div>
  );
}
