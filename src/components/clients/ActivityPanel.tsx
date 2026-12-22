/**
 * What the agent has logged with a client, there or on one of their enquiries,
 * and logging more: the Activity tab.
 */
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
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
import { useEnquiryTouches } from '@/hooks/useClientHistory';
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

export function ActivityPanel({
  contactId,
  firstLeadId,
}: {
  contactId: string;
  /** contacts.lead_id, for a database without contact_leads. */
  firstLeadId: string | null;
}) {
  const own = useContactInteractions(contactId);
  const { logInteraction, deleteInteraction } = own;
  const enquiries = useEnquiryTouches(contactId, firstLeadId);
  const failed = [own, enquiries].filter((q) => q.isError);

  const appointments = new Set(own.interactions.map((i) => i.appointment_id).filter(Boolean));
  const entries = [
    ...own.interactions.map((i) => ({
      id: i.id,
      kind: i.kind,
      summary: i.summary,
      at: i.occurred_at,
      leadId: null,
    })),
    ...(enquiries.data ?? []).filter((t) => !appointments.has(t.appointmentId)),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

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

      {own.isLoading || enquiries.isLoading ? (
        <div className="flex justify-center py-6">
          <LoadingSpinner />
        </div>
      ) : (
        <>
          {failed.length > 0 && (
            // US-612: not "Nothing logged yet" when the history failed to load.
            <SectionLoadError
              message={
                own.isError
                  ? "This client's activity did not load."
                  : 'What you logged on their enquiries did not load.'
              }
              onRetry={() => failed.forEach((q) => void q.refetch())}
              retryLabel="Retry loading activity"
            />
          )}
          {entries.length > 0 ? (
            <ol
              className="divide-y divide-border rounded-xl border border-border"
              aria-label="Activity"
            >
              {entries.map((item) => (
                <li key={item.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">
                      {interactionLabel(item.kind)}
                    </p>
                    {item.summary && (
                      <p className="break-words text-sm text-muted-foreground">{item.summary}</p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      <time dateTime={item.at}>
                        {formatDistanceToNowWithSuffix(new Date(item.at))}
                      </time>
                    </p>
                  </div>
                  {item.leadId ? (
                    // Taken back where it was logged, with the rest of that timeline.
                    <Link
                      to={`/dashboard/leads?lead=${encodeURIComponent(item.leadId)}`}
                      className="inline-flex min-h-[44px] shrink-0 items-center text-sm text-foreground underline underline-offset-4"
                    >
                      From an enquiry
                    </Link>
                  ) : (
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => void handleDelete(item.id)}
                      aria-label={`Delete ${interactionLabel(item.kind).toLowerCase()} entry`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            failed.length === 0 && (
              <p className="text-sm text-muted-foreground">Nothing logged yet.</p>
            )
          )}
        </>
      )}
    </div>
  );
}
