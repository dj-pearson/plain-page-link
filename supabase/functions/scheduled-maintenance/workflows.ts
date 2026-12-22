/**
 * Runs the steps of follow-up workflows that have come due (US-705).
 *
 * Who is enrolled, which step is next, the lease that keeps two runs off one
 * step, the count of tries and when a run must stop are the database's
 * (20261222000705_workflow_step_queue.sql). This claims one step at a time,
 * does it, and reports what happened.
 *
 * Doing a step twice is harmless, which is what makes a crash between doing it
 * and recording it safe: an email has one key per run and step, so the sender
 * sends it once, and a task or a note has one id per run and step.
 *
 * A message is what the workflow says now, not when the run began. A step the
 * dashboard would not let an agent switch on ends the run here too: the
 * workflow may have been saved before that check, or by another client.
 *
 * No Deno globals here, so it runs under vitest.
 */
import type { ClientEmailInput, SendClientEmailResult } from '../_shared/client-email.ts';
import { addDays, localDateIn, normalizeTimeZone, zonedTimeToUtc } from '../_shared/timeZone.ts';
import {
  nextNode,
  readEdges,
  readNodes,
  renderMessage,
  STOP_REASONS,
  validateWorkflow,
  waitSeconds,
  type MessageFacts,
  type WorkflowNode,
} from '../_shared/workflow-definition.ts';
import { isDaytime } from './nudges.ts';

/** What claim_workflow_step() returns for a step to run. */
export interface ClaimedStep {
  state: 'run';
  queue_id: string;
  lease: string;
  attempt: number;
  run_id: string;
  workflow_id: string;
  user_id: string;
  node_id: string;
  nodes: unknown;
  edges: unknown;
  trigger: string;
  trigger_key: string;
  lead_id: string | null;
  deal_id: string | null;
  contact_id: string | null;
  time_zone: string | null;
  client_name: string | null;
  agent_name: string | null;
  listing_address: string | null;
  open_house_address: string | null;
}

export type Claim = ClaimedStep | { state: 'none' } | { state: 'stopped'; reason: string | null };

export type StepResult = 'done' | 'skipped' | 'retry' | 'defer' | 'stop';

/** What finish_workflow_step() is told. */
export interface StepOutcome {
  result: StepResult;
  output?: Record<string, string | number | boolean>;
  /** Before the next try, or before the next step. */
  delaySeconds?: number;
  reason?: string;
  /** For the agent, on the run. */
  message?: string;
  /** The agent can do something about it. */
  attention?: boolean;
}

export interface TaskInput {
  id: string;
  leadId: string;
  ownerId: string;
  title: string;
  notes: string | null;
  dueAt: Date;
  priority: string;
  workflowId: string;
  nodeId: string;
}

export interface LeadUpdateInput {
  noteId: string;
  leadId: string;
  ownerId: string;
  status: string | null;
  note: string | null;
  workflowId: string;
  nodeId: string;
}

/** Every method throws when it could not do its work; sendEmail answers instead. */
export interface WorkflowStore {
  /** Ends open runs that must not go on; how many it ended. */
  stopEnded(): Promise<number>;
  claim(): Promise<Claim>;
  finish(
    step: ClaimedStep,
    node: Pick<WorkflowNode, 'type' | 'label'>,
    outcome: StepOutcome,
    nextNodeId: string | null
  ): Promise<'recorded' | 'lost'>;
  sendEmail(input: ClientEmailInput): Promise<SendClientEmailResult>;
  createTask(task: TaskInput): Promise<void>;
  updateLead(update: LeadUpdateInput): Promise<void>;
}

export interface WorkflowReport {
  steps: number;
  emails: number;
  retrying: number;
  waitingForDaytime: number;
  /** Ended without finishing: unsubscribed, closed, refused, too late, failed. */
  stopped: number;
  /** The run's time was used up, or the sender is down; the rest wait an hour. */
  leftForNextRun: boolean;
  errors: string[];
}

/**
 * Before the second, third and fourth try. The last falls about 10 hours after
 * the first, inside the 23 hours in which an unconfirmed email may be repeated.
 * A little under a whole hour, so the hourly job does not miss it by seconds.
 */
export const RETRY_SECONDS = [50 * 60, 3 * 3600 - 600, 6 * 3600 - 600];
/** The job itself is cut off at 300 seconds and has other work. */
export const TIME_BUDGET_MS = 90_000;
/** Resend takes two requests a second. */
export const EMAIL_GAP_MS = 550;
/** This many in a row not getting through means the sender is down, not the message. */
export const MAX_SEND_FAILURES_IN_A_ROW = 3;
/** Emails are held at night and asked again about an hour later. */
const DEFER_SECONDS = 50 * 60;
/** Where a date is worked out for an agent who has set no time zone. */
const DEFAULT_ZONE = 'America/New_York';

/** Refusals the agent can put right. The rest are the client's choice or a fact. */
const AGENT_CAN_FIX = new Set([
  'no_postal_address', 'agent_name_missing', 'agent_email_missing', 'not_in_plan', 'quota_used', 'lead_locked',
  'invalid_request',
]);

/** A step's own id for a row it writes, the same on every try. */
export async function stepRowId(runId: string, nodeId: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${runId}:${nodeId}`)));
  digest[6] = (digest[6] & 0x0f) | 0x80;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** One key per run and step. A node id is the browser's to choose, so it is hashed. */
export const emailKey = async (runId: string, nodeId: string) =>
  `workflow:${runId}:${await stepRowId(runId, nodeId)}`;

function invalid(message: string): StepOutcome {
  return { result: 'stop', reason: 'step_invalid', message, attention: true };
}

const retry = (step: ClaimedStep, reason: string, message: string): StepOutcome => ({
  result: 'retry',
  reason,
  message,
  delaySeconds: RETRY_SECONDS[Math.min(step.attempt, RETRY_SECONDS.length) - 1],
});

async function sendStep(store: WorkflowStore, step: ClaimedStep, node: WorkflowNode, facts: MessageFacts, now: Date) {
  if (!isDaytime(now, step.time_zone)) return { result: 'defer', delaySeconds: DEFER_SECONDS } satisfies StepOutcome;
  const subject = renderMessage(String(node.config.subject ?? ''), facts);
  const body = renderMessage(String(node.config.body ?? ''), facts);
  // validateWorkflow has already said so; never send a raw {{placeholder}}.
  if (subject === null || body === null) return invalid('This email has something in it that cannot be filled in.');

  const sent = await store.sendEmail({
    agentId: step.user_id,
    recipient: step.trigger === 'lead_created' ? { leadId: step.lead_id! } : { contactId: step.contact_id! },
    category: 'marketing',
    purpose: step.trigger_key.endsWith(':won') ? 'check_in' : 'follow_up',
    // Long names or addresses may push a subject over what the sender takes.
    subject: Array.from(subject).slice(0, 150).join(''),
    body,
    idempotencyKey: await emailKey(step.run_id, node.id),
  });
  switch (sent.status) {
    case 'sent':
      return { result: 'done', output: { email: 'sent' } } satisfies StepOutcome;
    case 'refused':
      return sent.retryable
        ? retry(step, sent.reason, sent.message)
        : ({
            result: 'stop',
            reason: sent.reason,
            message: sent.message,
            attention: AGENT_CAN_FIX.has(sent.reason),
          } satisfies StepOutcome);
    case 'failed':
      return retry(step, 'send_failed', sent.message);
    case 'unknown':
      return sent.retryable
        ? retry(step, 'send_unconfirmed', sent.message)
        : ({ result: 'stop', reason: 'send_unconfirmed', message: sent.message, attention: true } satisfies StepOutcome);
  }
}

async function carryOut(store: WorkflowStore, step: ClaimedStep, node: WorkflowNode, now: Date): Promise<StepOutcome> {
  const facts: MessageFacts = {
    clientName: step.client_name,
    agentName: step.agent_name,
    listingAddress: step.listing_address,
    openHouseAddress: step.open_house_address,
  };
  const { config } = node;

  switch (node.subtype) {
    case 'send_email':
      return await sendStep(store, step, node, facts, now);
    case 'wait':
      return { result: 'done', delaySeconds: waitSeconds(config)! };
    case 'create_task': {
      if (!step.lead_id) {
        return { result: 'skipped', message: 'No task was added: tasks are kept on a lead, and this client has none.' };
      }
      const zone = normalizeTimeZone(step.time_zone) ?? DEFAULT_ZONE;
      await store.createTask({
        id: await stepRowId(step.run_id, node.id),
        leadId: step.lead_id,
        ownerId: step.user_id,
        title: renderMessage(String(config.title), facts)!.trim(),
        notes: config.notes ? renderMessage(String(config.notes), facts) : null,
        // Due by the end of the day, as a task added by hand is.
        dueAt: zonedTimeToUtc(addDays(localDateIn(now, zone), Number(config.dueInDays ?? 0)), 23, zone),
        priority: String(config.priority ?? 'medium'),
        workflowId: step.workflow_id,
        nodeId: node.id,
      });
      return { result: 'done' };
    }
    case 'update_lead':
      if (!step.lead_id) {
        return { result: 'skipped', message: 'Nothing was changed: this client has no lead.' };
      }
      await store.updateLead({
        noteId: await stepRowId(step.run_id, node.id),
        leadId: step.lead_id,
        ownerId: step.user_id,
        status: config.status ? String(config.status) : null,
        note: config.notes ? renderMessage(String(config.notes), facts) : null,
        workflowId: step.workflow_id,
        nodeId: node.id,
      });
      return { result: 'done' };
    default:
      return invalid('This kind of step does not run.');
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runDueWorkflowSteps(
  store: WorkflowStore,
  opts: { now: () => Date; sleep: (ms: number) => Promise<void>; budgetMs?: number }
): Promise<WorkflowReport> {
  const report: WorkflowReport = {
    steps: 0, emails: 0, retrying: 0, waitingForDaytime: 0, stopped: 0, leftForNextRun: false, errors: [],
  };
  const until = opts.now().getTime() + (opts.budgetMs ?? TIME_BUDGET_MS);
  let sendFailures = 0;

  report.stopped += await store.stopEnded();

  for (;;) {
    if (opts.now().getTime() >= until || sendFailures >= MAX_SEND_FAILURES_IN_A_ROW) {
      report.leftForNextRun = true;
      break;
    }
    const step = await store.claim();
    if (step.state === 'none') break;
    if (step.state === 'stopped') {
      report.stopped++;
      continue;
    }

    const nodes = readNodes(step.nodes);
    const node = nodes.find((n) => n.id === step.node_id);
    let outcome: StepOutcome;
    const issue = validateWorkflow(step.nodes, step.edges).find((i) => i.nodeId === step.node_id);
    if (!node) {
      outcome = { result: 'stop', reason: 'step_removed', message: STOP_REASONS.step_removed };
    } else if (issue) {
      outcome = invalid(issue.message);
    } else if (node.type === 'trigger') {
      outcome = { result: 'done' };
    } else {
      try {
        outcome = await carryOut(store, step, node, opts.now());
      } catch (error) {
        report.errors.push(`run ${step.run_id.slice(0, 8)}: ${messageOf(error)}`);
        outcome = retry(step, 'step_error', 'Something went wrong on our side.');
      }
      if (node.subtype === 'send_email' && outcome.result !== 'defer') {
        sendFailures = outcome.result === 'retry' ? sendFailures + 1 : 0;
        if (outcome.result === 'done') report.emails++;
        await opts.sleep(EMAIL_GAP_MS);
      }
    }

    const following =
      node && (outcome.result === 'done' || outcome.result === 'skipped')
        ? nextNode(nodes, readEdges(step.edges), node.id)
        : null;
    try {
      const recorded = await store.finish(
        step, node ?? { type: 'action', label: 'Removed step' }, outcome, following?.id ?? null
      );
      if (recorded === 'lost') {
        report.errors.push(`run ${step.run_id.slice(0, 8)}: took too long, so another run has the step`);
        continue;
      }
    } catch (error) {
      // The lease runs out and the step is tried again, which repeats nothing.
      report.errors.push(`run ${step.run_id.slice(0, 8)}: recording the step: ${messageOf(error)}`);
      continue;
    }
    if (outcome.result === 'done' || outcome.result === 'skipped') report.steps++;
    else if (outcome.result === 'defer') report.waitingForDaytime++;
    else if (outcome.result === 'retry') report.retrying++;
    else report.stopped++;
  }
  return report;
}

export function summarizeWorkflowReport(r: WorkflowReport): string {
  return (
    `ran ${r.steps} steps, ${r.emails} of them emails; ${r.stopped} runs stopped, ${r.retrying} steps to retry, ` +
    `${r.waitingForDaytime} waiting for daytime${r.leftForNextRun ? '; the rest left for the next run' : ''}`
  );
}
