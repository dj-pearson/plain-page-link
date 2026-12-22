/**
 * Emailing a listing to the buyers it matches (US-709), inside the matching
 * buyers dialog: choose who, check the words, send, read what happened.
 *
 * Nothing is sent before the button that says how many people it is for.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/textarea';
import { useSendListing, useSendListingPreview } from '@/hooks/useSendListing';
import { dealStageLabel } from '@/lib/deals';
import { UPGRADE_PATH } from '@/lib/planLimits';
import {
  groupByMessage,
  groupResults,
  type PersonResult,
  type SendPreview,
  type SendPreviewBuyer,
} from '@/lib/sendListing';

const SUBJECT_MAX = 150;
const MESSAGE_MAX = 10_000;
const LINK_CLASS = 'inline-flex min-h-[44px] items-center font-medium text-brand-700 underline';

const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'person' : 'people'}`;

/** Where the agent goes to put a refusal right, when they can. */
const FIXES: Record<string, { to: string; label: string }> = {
  no_postal_address: { to: '/dashboard/settings', label: 'Open Settings' },
  agent_name_missing: { to: '/dashboard/profile', label: 'Edit your profile' },
  quota_used: { to: UPGRADE_PATH, label: 'See plans' },
  not_in_plan: { to: UPGRADE_PATH, label: 'See plans' },
  lead_locked: { to: UPGRADE_PATH, label: 'See plans' },
};
/** Refusals put right on the client's own page, so each name is a link to it. */
const ON_THE_CLIENT = ['no_consent', 'recipient_no_email'];

interface SendListingProps {
  listing: { id: string; address: string };
  onBack(): void;
  onClose(): void;
  /** True while emails are going out, when the dialog must stay open. */
  onBusyChange(busy: boolean): void;
}

export function SendListing({ listing, onBack, onClose, onBusyChange }: SendListingProps) {
  const { preview, isError, isFetching, refetch } = useSendListingPreview(listing.id);
  const { mutateAsync } = useSendListing(listing.id);
  // Only what the agent changed. The rest follows the preview.
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [subject, setSubject] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [step, setStep] = useState<'compose' | 'sending' | 'done'>('compose');
  const [results, setResults] = useState<Map<string, PersonResult>>(new Map());
  const [progress, setProgress] = useState({ done: 0, of: 0 });
  const [stopped, setStopped] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const stopRequested = useRef(false);
  // State is not set yet when a second click of a double click arrives.
  const sending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  // Each step replaces the last, so the reader starts at its heading.
  useEffect(() => heading.current?.focus(), [step]);

  const chosen = (preview?.buyers ?? []).filter(
    (b) => b.outcome === 'ready' && (ticks[b.contact_id] ?? !b.under_contract)
  );
  const email = {
    subject: subject ?? preview?.subject ?? '',
    message: message ?? preview?.message ?? '',
  };

  const send = async (contactIds: string[]) => {
    if (sending.current || contactIds.length === 0) return;
    sending.current = true;
    stopRequested.current = false;
    setStopping(false);
    setProgress({ done: 0, of: contactIds.length });
    setStep('sending');
    onBusyChange(true);
    try {
      const run = await mutateAsync({
        contact_ids: contactIds,
        ...email,
        onProgress: (soFar) => setProgress({ done: soFar.size, of: contactIds.length }),
        shouldStop: () => stopRequested.current,
      });
      setResults((before) => new Map([...before, ...run.results]));
      setStopped(run.stopped);
    } finally {
      sending.current = false;
      onBusyChange(false);
      setStep('done');
    }
  };

  return (
    <>
      <DialogHeader className="text-left">
        <DialogTitle ref={heading} tabIndex={-1} className="break-words pr-10 outline-none">
          {step === 'compose' && `Email ${listing.address}`}
          {step === 'sending' && 'Sending'}
          {step === 'done' && (stopped ? 'Not everyone was reached' : 'Finished')}
        </DialogTitle>
        <DialogDescription>
          {step === 'compose' &&
            'Each person gets their own email from you. Nothing has been sent.'}
          {step === 'sending' && 'Keep this page open until it finishes.'}
          {step === 'done' &&
            (stopped ?? 'What happened for each person. Sent emails are on their timelines.')}
        </DialogDescription>
      </DialogHeader>

      {step === 'compose' &&
        (isError ? (
          <SectionLoadError
            message="We could not check who can get this email."
            onRetry={() => void refetch()}
          />
        ) : !preview || isFetching ? (
          <p role="status" className="text-sm text-muted-foreground">
            Checking who can get this email…
          </p>
        ) : preview.blocked ? (
          <>
            <p role="alert" className="text-sm text-foreground">
              {preview.blocked.message}
            </p>
            <Actions>
              <Button variant="outline" onClick={onBack}>
                Back
              </Button>
            </Actions>
          </>
        ) : (
          <Compose
            preview={preview}
            chosen={chosen}
            onTick={(ids, on) =>
              setTicks((t) => ({ ...t, ...Object.fromEntries(ids.map((id) => [id, on])) }))
            }
            subject={email.subject}
            onSubject={setSubject}
            message={email.message}
            onMessage={setMessage}
            onBack={onBack}
            onSend={() => void send(chosen.map((b) => b.contact_id))}
          />
        ))}

      {step === 'sending' && (
        <div className="space-y-4">
          <Progress
            value={(progress.done / Math.max(1, progress.of)) * 100}
            aria-label="Sending progress"
          />
          <p role="status" className="text-sm text-foreground">
            {progress.done.toLocaleString()} of {people(progress.of)} done
          </p>
          <Actions>
            <Button
              variant="outline"
              disabled={stopping}
              onClick={() => {
                stopRequested.current = true;
                setStopping(true);
              }}
            >
              {stopping && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {stopping ? 'Stopping after these…' : 'Stop'}
            </Button>
          </Actions>
        </div>
      )}

      {step === 'done' && (
        <Results
          buyers={preview?.buyers ?? []}
          results={results}
          onRetry={(ids) => void send(ids)}
          onClose={onClose}
        />
      )}
    </>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">{children}</div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="text-sm font-semibold text-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------

interface ComposeProps {
  preview: SendPreview;
  chosen: SendPreviewBuyer[];
  onTick(ids: string[], on: boolean): void;
  subject: string;
  onSubject(value: string): void;
  message: string;
  onMessage(value: string): void;
  onBack(): void;
  onSend(): void;
}

function Compose(props: ComposeProps) {
  const { preview, chosen, onTick, subject, onSubject, message, onMessage, onBack, onSend } = props;
  const id = useId();
  const ready = preview.buyers.filter((b) => b.outcome === 'ready');
  const alreadySent = preview.buyers.filter((b) => b.outcome === 'already_sent');
  const refused = preview.buyers.filter((b) => b.outcome === 'refused');
  const isChosen = new Set(chosen.map((b) => b.contact_id));
  const allChosen = chosen.length === ready.length;
  const left = preview.emails_left;
  const over = left === null ? 0 : Math.max(0, chosen.length - left);

  const problem =
    ready.length === 0
      ? null
      : !subject.trim() || !message.trim()
        ? 'Write a subject and a message first.'
        : Array.from(subject.trim()).length > SUBJECT_MAX
          ? `Shorten the subject to ${SUBJECT_MAX} characters.`
          : message.trim().length > MESSAGE_MAX
            ? 'Shorten the message to 10,000 characters.'
            : null;

  return (
    <div className="space-y-6">
      <Section title="Who gets it">
        {ready.length === 0 ? (
          <p className="text-sm text-foreground">Nobody can be sent this listing right now.</p>
        ) : (
          <>
            <ul className="divide-y divide-border">
              {ready.map((b) => (
                <li key={b.contact_id}>
                  <label className="flex min-h-[44px] cursor-pointer items-start gap-3 py-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                      checked={isChosen.has(b.contact_id)}
                      onChange={(e) => onTick([b.contact_id], e.target.checked)}
                    />
                    <span className="min-w-0">
                      <span className="block break-words font-medium text-foreground">
                        {b.name}
                      </span>
                      {b.under_contract && (
                        <span className="block text-foreground">
                          Already buying a home: {dealStageLabel('buy', b.stage).toLowerCase()}
                        </span>
                      )}
                      <span className="block text-muted-foreground">{b.fit}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {ready.length > 5 && (
              <Button
                variant="ghost"
                onClick={() =>
                  onTick(
                    ready.map((b) => b.contact_id),
                    !allChosen
                  )
                }
              >
                {allChosen ? 'Untick everyone' : 'Tick everyone'}
              </Button>
            )}
          </>
        )}
      </Section>

      {(alreadySent.length > 0 || refused.length > 0) && (
        <Section title="Who does not">
          {groupByMessage(refused, 'We could not check this client.').map((group) => (
            <Refusals key={group.message} message={group.message} people={group.people} />
          ))}
          {alreadySent.length > 0 && (
            <Refusals message="Already sent this listing." people={alreadySent} />
          )}
        </Section>
      )}

      {preview.to_check.length > 0 && (
        <Section title="Check these yourself">
          <p className="text-sm text-muted-foreground">
            The listing is missing something they asked for, so we cannot tell if it suits them.
            They do not get this email.
          </p>
          <ul className="space-y-1 text-sm">
            {preview.to_check.map((b) => (
              <li key={b.contact_id} className="break-words text-foreground">
                {b.name}: <span className="text-muted-foreground">{b.fit}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {ready.length > 0 && (
        <Section title="What it says">
          <div className="space-y-2">
            <Label htmlFor={`${id}-subject`}>Subject</Label>
            <Input
              id={`${id}-subject`}
              className="min-h-[44px]"
              value={subject}
              onChange={(e) => onSubject(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${id}-message`}>Message</Label>
            <Textarea
              id={`${id}-message`}
              rows={12}
              className="text-base sm:text-sm"
              value={message}
              aria-describedby={`${id}-footer`}
              onChange={(e) => onMessage(e.target.value)}
            />
            <p id={`${id}-footer`} className="text-sm text-muted-foreground">
              Everyone gets the same words. Your name, brokerage, postal address and an unsubscribe
              link are added at the bottom. Replies come to you.
            </p>
          </div>
        </Section>
      )}

      {over > 0 && (
        <p role="alert" className="text-sm text-foreground">
          Your plan has {(left ?? 0).toLocaleString()} client {left === 1 ? 'email' : 'emails'} left
          this month. Untick {people(over)}, or{' '}
          <Link to={UPGRADE_PATH} className="font-medium text-brand-700 underline">
            see plans
          </Link>
          .
        </p>
      )}
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <Actions>
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        {ready.length > 0 && (
          <Button disabled={chosen.length === 0 || over > 0 || problem !== null} onClick={onSend}>
            {chosen.length === 0 ? 'Tick someone to send' : `Send to ${people(chosen.length)}`}
          </Button>
        )}
      </Actions>
    </div>
  );
}

function Refusals({
  message,
  people: who,
}: {
  message: string;
  people: { contact_id: string; name: string; reason: string | null }[];
}) {
  const reason = who[0]?.reason ?? '';
  const fix = FIXES[reason];
  return (
    <div className="text-sm">
      <p className="text-muted-foreground">{message}</p>
      <ul className="flex flex-wrap gap-x-4">
        {who.map((b) => (
          <li key={b.contact_id} className="min-w-0 break-words text-foreground">
            {ON_THE_CLIENT.includes(reason) ? (
              <Link to={`/dashboard/clients?client=${b.contact_id}`} className={LINK_CLASS}>
                {b.name}
              </Link>
            ) : (
              b.name
            )}
          </li>
        ))}
      </ul>
      {fix && (
        <Link to={fix.to} className={LINK_CLASS}>
          {fix.label}
        </Link>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Results({
  buyers,
  results,
  onRetry,
  onClose,
}: {
  buyers: SendPreviewBuyer[];
  results: Map<string, PersonResult>;
  onRetry(contactIds: string[]): void;
  onClose(): void;
}) {
  const { sent, alreadySent, unsure, notSent, retry } = groupResults(buyers, results);
  const names = (list: { name: string }[]) => list.map((p) => p.name).join(', ');
  return (
    <div className="space-y-6">
      {sent.length > 0 && (
        <Section title={`Sent to ${people(sent.length)}`}>
          <p className="break-words text-sm text-foreground">{names(sent)}</p>
        </Section>
      )}
      {alreadySent.length > 0 && (
        <Section title="Sent earlier, so not sent again">
          <p className="break-words text-sm text-foreground">{names(alreadySent)}</p>
        </Section>
      )}
      {notSent.length > 0 && (
        <Section title={`Not sent to ${people(notSent.length)}`}>
          {groupByMessage(notSent, 'Not reached.').map((group) => (
            <Refusals key={group.message} message={group.message} people={group.people} />
          ))}
        </Section>
      )}
      {unsure.length > 0 && (
        <Section title="May or may not have been sent">
          <p className="text-sm text-muted-foreground">
            We did not hear back about these. Trying again never sends anyone a second email.
          </p>
          <p className="break-words text-sm text-foreground">{names(unsure)}</p>
        </Section>
      )}
      <Actions>
        {retry.length > 0 && (
          <Button variant="outline" onClick={() => onRetry(retry)}>
            Try again for {people(retry.length)}
          </Button>
        )}
        <Button onClick={onClose}>Done</Button>
      </Actions>
    </div>
  );
}
