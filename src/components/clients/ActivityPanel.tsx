/** What the agent has logged with a client, and logging more: the Activity tab. */
import { useState, type FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  INTERACTION_KINDS,
  useContactInteractions,
  type InteractionKind,
} from '@/hooks/useContacts';
import { parseCalendarDate, toCalendarDate } from '@/lib/keyDates';
import { formatDistanceToNowWithSuffix } from '@/lib/relativeTime';

const QUICK_LOG: { kind: InteractionKind; label: string }[] = [
  { kind: 'call', label: 'Call' },
  { kind: 'text', label: 'Text' },
  { kind: 'email', label: 'Email' },
  { kind: 'meeting', label: 'Met' },
  { kind: 'gift', label: 'Gift' },
  { kind: 'card', label: 'Card' },
];

function interactionLabel(kind: string): string {
  return INTERACTION_KINDS.find((k) => k.value === kind)?.label ?? kind;
}

/** A picked calendar day as a timestamp: now if it is today, else midday that day. */
function occurredAt(day: string): string | undefined {
  const date = parseCalendarDate(day);
  if (!date) return undefined;
  if (day === toCalendarDate(new Date())) return new Date().toISOString();
  date.setHours(12, 0, 0, 0);
  return date.toISOString();
}

export function ActivityPanel({ contactId }: { contactId: string }) {
  const { interactions, isLoading, isError, refetch, logInteraction, deleteInteraction } =
    useContactInteractions(contactId);
  const [kind, setKind] = useState<InteractionKind>('call');
  const [summary, setSummary] = useState('');
  const [day, setDay] = useState(() => toCalendarDate(new Date()));

  const log = async (input: { kind: InteractionKind; summary?: string; occurred_at?: string }) => {
    try {
      await logInteraction.mutateAsync({ contact_id: contactId, ...input });
      toast.success(`${interactionLabel(input.kind)} logged`);
      return true;
    } catch {
      toast.error('Could not log that. Please try again.');
      return false;
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const ok = await log({
      kind,
      summary: summary.trim() || undefined,
      occurred_at: occurredAt(day),
    });
    if (ok) {
      setSummary('');
      setDay(toCalendarDate(new Date()));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteInteraction.mutateAsync(id);
    } catch {
      toast.error('Could not delete. Please try again.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground" id="quick-log-label">
          Just reached out? Log it in one tap.
        </p>
        <div className="flex flex-wrap gap-2" role="group" aria-labelledby="quick-log-label">
          {QUICK_LOG.map((q) => (
            <Button
              key={q.kind}
              variant="outline"
              disabled={logInteraction.isPending}
              onClick={() => void log({ kind: q.kind })}
            >
              {q.label}
            </Button>
          ))}
        </div>
      </div>

      <form
        onSubmit={handleSubmit}
        className="grid gap-3 rounded-xl border border-border p-4 sm:grid-cols-[10rem_1fr_10rem_auto] sm:items-end"
        aria-label="Log an interaction"
      >
        <div className="space-y-1.5">
          <Label htmlFor={`interaction-kind-${contactId}`}>Kind</Label>
          <Select value={kind} onValueChange={(v) => setKind(v as InteractionKind)}>
            <SelectTrigger id={`interaction-kind-${contactId}`} className="h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {INTERACTION_KINDS.map((k) => (
                <SelectItem key={k.value} value={k.value}>
                  {k.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`interaction-summary-${contactId}`}>What happened</Label>
          <Input
            id={`interaction-summary-${contactId}`}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Caught up about Emma's recital"
            className="h-11"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`interaction-date-${contactId}`}>Date</Label>
          <Input
            id={`interaction-date-${contactId}`}
            type="date"
            value={day}
            max={toCalendarDate(new Date())}
            onChange={(e) => setDay(e.target.value)}
            className="h-11"
          />
        </div>
        <Button type="submit" disabled={logInteraction.isPending}>
          Log
        </Button>
      </form>

      {isLoading ? (
        <div className="flex justify-center py-6">
          <LoadingSpinner />
        </div>
      ) : isError ? (
        // US-612: not "Nothing logged yet" when the history failed to load.
        <SectionLoadError
          message="This client's activity did not load."
          onRetry={() => void refetch()}
          retryLabel="Retry loading activity"
        />
      ) : interactions.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing logged yet.</p>
      ) : (
        <ol
          className="divide-y divide-border rounded-xl border border-border"
          aria-label="Activity"
        >
          {interactions.map((item) => (
            <li key={item.id} className="flex items-start gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">{interactionLabel(item.kind)}</p>
                {item.summary && <p className="text-sm text-muted-foreground">{item.summary}</p>}
                <p className="text-xs text-muted-foreground">
                  <time dateTime={item.occurred_at}>
                    {formatDistanceToNowWithSuffix(new Date(item.occurred_at))}
                  </time>
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => void handleDelete(item.id)}
                aria-label={`Delete ${interactionLabel(item.kind).toLowerCase()} entry`}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
