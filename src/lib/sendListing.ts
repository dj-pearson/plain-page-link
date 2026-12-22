/**
 * Sending a listing to the buyers it matches, from the browser's side (US-709).
 *
 * The rules are the send-listing function's. This asks it for a few people at a
 * time, so there is progress to show and Stop means soon, and keeps one honest
 * answer per person. Nothing is repeated on its own except a request that was
 * turned away for coming too fast: when a connection drops the emails may have
 * gone, and the agent is told that. Trying again never sends anybody a second
 * one, because the server's keys are the listing and the client.
 */
import { EdgeFunctionError } from '@/lib/edgeFunctions';
import { SECOND_FACTOR_CODE } from '@/lib/secondFactor';

/** Mirrors PreviewBuyer in supabase/functions/send-listing/sendListing.ts. */
export interface SendPreviewBuyer {
  contact_id: string;
  name: string;
  stage: string;
  under_contract: boolean;
  fit: string;
  outcome: 'ready' | 'already_sent' | 'refused';
  reason: string | null;
  message: string | null;
}

/** Mirrors SendListingPreview. */
export interface SendPreview {
  blocked: { reason: string; message: string } | null;
  subject: string;
  message: string;
  buyers: SendPreviewBuyer[];
  to_check: { contact_id: string; name: string; fit: string }[];
  emails_left: number | null;
}

/** Mirrors SendResult, plus what only the browser can know. */
export interface PersonResult {
  contact_id: string;
  outcome:
    | 'sent'
    | 'already_sent'
    | 'refused'
    | 'failed'
    | 'unknown'
    | 'not_started'
    /** The request got no answer, so these may have gone. */
    | 'no_answer';
  reason: string | null;
  message: string | null;
  retryable: boolean;
}

export interface SendBatch {
  contact_ids: string[];
  subject: string;
  message: string;
}

export interface SendRun {
  results: Map<string, PersonResult>;
  /** Why it ended before everybody was reached, in words, or null. */
  stopped: string | null;
}

const BATCH = 10;
const MAX_WAITS = 3;

/** The function said no before sending anything, as opposed to not being heard from. */
function saidNo(error: unknown): error is EdgeFunctionError {
  return (
    error instanceof EdgeFunctionError &&
    ((error.status >= 400 && error.status < 500 && error.status !== 408) ||
      error.code === 'LISTING_SEND_UNAVAILABLE')
  );
}

export async function runSend(
  contactIds: readonly string[],
  options: {
    send: (contactIds: string[]) => Promise<{ results: PersonResult[] }>;
    onProgress?: (results: Map<string, PersonResult>) => void;
    shouldStop?: () => boolean;
    sleep?: (ms: number) => Promise<void>;
  }
): Promise<SendRun> {
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const results = new Map<string, PersonResult>();
  const note = (id: string, outcome: PersonResult['outcome'], retryable: boolean) =>
    results.set(id, { contact_id: id, outcome, reason: null, message: null, retryable });
  let queue = [...contactIds];
  let stopped: string | null = null;
  let waits = 0;

  while (queue.length > 0) {
    if (options.shouldStop?.()) {
      stopped = 'You stopped it.';
      break;
    }
    const batch = queue.slice(0, BATCH);
    try {
      const answer = await options.send(batch);
      const byId = new Map(answer.results.map((r) => [r.contact_id, r]));
      const unreached: string[] = [];
      for (const id of batch) {
        const result = byId.get(id);
        if (!result) note(id, 'no_answer', true);
        else if (result.outcome === 'not_started') unreached.push(id);
        else results.set(id, result);
      }
      queue = [...unreached, ...queue.slice(batch.length)];
      waits = 0;
      options.onProgress?.(new Map(results));
      if (unreached.length === batch.length) {
        stopped = 'Sending is slow right now. Try again in a few minutes.';
        break;
      }
    } catch (error) {
      if (error instanceof EdgeFunctionError && error.status === 429 && waits < MAX_WAITS) {
        waits++;
        await sleep(Math.min(error.retryAfterSeconds ?? 20, 60) * 1000);
        continue;
      }
      if (saidNo(error)) {
        // Only these carry a sentence written for the agent.
        stopped = ['LISTING_NOT_SENDABLE', 'LISTING_SEND_UNAVAILABLE', SECOND_FACTOR_CODE].includes(
          error.code ?? ''
        )
          ? error.message
          : error.status === 401
            ? 'You have been signed out. Sign in and try again.'
            : 'Something went wrong on our side. Try again in a few minutes.';
      } else {
        for (const id of batch) note(id, 'no_answer', true);
        queue = queue.slice(batch.length);
        stopped = 'We lost the connection.';
      }
      break;
    }
  }
  for (const id of queue) note(id, 'not_started', true);
  return { results, stopped };
}

/** Everyone in the run by what happened to them, in the order given. */
export function groupResults(
  names: readonly { contact_id: string; name: string }[],
  results: Map<string, PersonResult>
) {
  const people = names.flatMap(({ contact_id, name }) => {
    const result = results.get(contact_id);
    return result ? [{ ...result, name }] : [];
  });
  return {
    sent: people.filter((p) => p.outcome === 'sent'),
    alreadySent: people.filter((p) => p.outcome === 'already_sent'),
    unsure: people.filter((p) => p.outcome === 'unknown' || p.outcome === 'no_answer'),
    notSent: people.filter((p) => ['refused', 'failed', 'not_started'].includes(p.outcome)),
    retry: people.filter((p) => p.retryable).map((p) => p.contact_id),
  };
}

/** Puts people with the same reason together, first come first. */
export function groupByMessage<T extends { message: string | null }>(
  people: readonly T[],
  fallback: string
): { message: string; people: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const person of people) {
    const message = person.message ?? fallback;
    groups.set(message, [...(groups.get(message) ?? []), person]);
  }
  return [...groups].map(([message, members]) => ({ message, people: members }));
}
