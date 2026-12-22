/**
 * What a follow-up workflow is made of (US-705): the steps that exist, whether
 * one can run, and the words it sends.
 *
 * Shared on purpose. The hourly job, the dashboard and the shipped templates
 * read the same rules, so a workflow the dashboard lets an agent switch on is
 * one the job can carry out, and the preview shows the words that are sent.
 *
 * A workflow is a straight line: one trigger, then steps. Its nodes and edges
 * are whatever the agent's browser saved, so everything here takes `unknown`.
 *
 * No Deno globals and no imports from a URL: the browser bundle uses this.
 */
import { isLeadStatus } from './lead-status.ts';

export type StepKind = 'send_email' | 'wait' | 'create_task' | 'update_lead';
export type TriggerKind = 'lead_created' | 'deal_stage_changed';

export interface WorkflowNode {
  id: string;
  type: string;
  subtype: string;
  label: string;
  config: Record<string, unknown>;
}

export interface WorkflowEdge {
  source: string;
  target: string;
}

export const LEAD_TYPES = ['buyer', 'seller', 'valuation', 'contact', 'open_house'] as const;
/**
 * What can start a workflow on each side: the deal's stages, and 'won' for a
 * deal that closed. A test holds the stages to DEAL_STAGES in src/lib/deals.ts.
 */
export const TRIGGER_STAGES: Record<'buy' | 'sell', readonly string[]> = {
  buy: ['consultation', 'touring', 'offer', 'under_contract', 'clear_to_close', 'won'],
  sell: ['consultation', 'preparing', 'on_market', 'under_contract', 'clear_to_close', 'won'],
};
export const TASK_PRIORITIES = ['low', 'medium', 'high'] as const;

const UNIT_SECONDS: Record<string, number> = { minutes: 60, hours: 3600, days: 86_400 };
export const WAIT_UNITS = ['hours', 'days'] as const;
const MAX_WAIT_SECONDS = 365 * 86_400;
/** begin_client_email_send refuses more. */
export const EMAIL_SUBJECT_MAX = 150;
/** Shorter than the sender's 10,000, so a long name or address cannot push a message over it. */
export const EMAIL_BODY_MAX = 5000;
const TITLE_MAX = 200;
const NOTE_MAX = 5000;
export const MAX_STEPS = 30;

const CLOSED = ['converted', 'closed', 'lost'];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export function readNodes(value: unknown): WorkflowNode[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).map((n) => ({
    id: text(n.id),
    type: text(n.type),
    subtype: text(n.subtype),
    label: text(n.label),
    config: isObject(n.config) ? n.config : {},
  }));
}

export function readEdges(value: unknown): WorkflowEdge[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).map((e) => ({ source: text(e.source), target: text(e.target) }));
}

/** The step after this one, or null at the end. An edge to a step that is gone leads nowhere. */
export function nextNode(nodes: WorkflowNode[], edges: WorkflowEdge[], id: string): WorkflowNode | null {
  for (const edge of edges) {
    if (edge.source !== id) continue;
    const next = nodes.find((n) => n.id === edge.target);
    if (next) return next;
  }
  return null;
}

/** The steps after the trigger, in the order they run. */
export function orderedSteps(nodes: WorkflowNode[], edges: WorkflowEdge[]): WorkflowNode[] {
  const trigger = nodes.find((n) => n.type === 'trigger');
  const steps: WorkflowNode[] = [];
  const seen = new Set<string>(trigger ? [trigger.id] : []);
  let at = trigger ? nextNode(nodes, edges, trigger.id) : null;
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    steps.push(at);
    at = nextNode(nodes, edges, at.id);
  }
  return steps;
}

export function waitSeconds(config: Record<string, unknown>): number | null {
  const duration = config.duration;
  const unit = UNIT_SECONDS[text(config.unit)];
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || !unit) return null;
  const seconds = Math.round(duration * unit);
  return seconds <= MAX_WAIT_SECONDS ? seconds : null;
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

export interface MessageFacts {
  /** Whatever the client typed as their name. */
  clientName?: string | null;
  agentName?: string | null;
  listingAddress?: string | null;
  openHouseAddress?: string | null;
}

/**
 * The first word of a name when it is safe to greet somebody with, or null.
 * The name was typed into a public form, so it may be "asdf123", a phone
 * number or a web address, and it is about to be printed in an email.
 */
export function firstName(name: string | null | undefined): string | null {
  const word = (name ?? '').trim().split(/\s+/)[0] ?? '';
  if (!/^\p{L}[\p{L}\p{M}'’-]{0,29}$/u.test(word) || word.length < 2) return null;
  if (/^(mr|mrs|ms|miss|dr|test|none|unknown|anonymous)$/i.test(word)) return null;
  // "JANE" and "jane" are how people type; "McKay" is left alone.
  return word === word.toUpperCase() || word === word.toLowerCase()
    ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
    : word;
}

/** A stored address on one line, short enough for a sentence. */
function place(value: string | null | undefined): string | null {
  const line = (value ?? '').replace(/[\p{Cc}{}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return line ? line.slice(0, 160) : null;
}

/**
 * Everything a message can fill in. Each has words that read naturally when the
 * fact is not known, so no message goes out with a gap or a raw {{name}}.
 */
export const PLACEHOLDERS: Record<string, { describe: string; example: string; fill: (f: MessageFacts) => string }> = {
  first_name: {
    describe: 'The client\'s first name, or "there"',
    example: 'Sam',
    fill: (f) => firstName(f.clientName) ?? 'there',
  },
  agent_name: {
    describe: 'Your name',
    example: 'Your name',
    fill: (f) => place(f.agentName) ?? 'Your agent',
  },
  listing_address: {
    describe: 'The address they asked about, or "the home you asked about"',
    example: '12 Oak Street',
    fill: (f) => place(f.listingAddress) ?? 'the home you asked about',
  },
  open_house_address: {
    describe: 'The open house address, or "the open house"',
    example: '12 Oak Street',
    fill: (f) => place(f.openHouseAddress) ?? 'the open house',
  },
};

const isPlaceholder = (name: string) => Object.prototype.hasOwnProperty.call(PLACEHOLDERS, name);
const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** The braces in a message that are not a placeholder we fill, as typed. */
export function unknownPlaceholders(message: string): string[] {
  const left = message.replace(PLACEHOLDER, (all, name: string) => (isPlaceholder(name) ? '' : all));
  const found = left.match(/\{\{[^}]*\}?\}?|\}\}/g) ?? [];
  return [...new Set(found)];
}

/** Fills the message in, or returns null when something in it cannot be filled. */
export function renderMessage(message: string, facts: MessageFacts): string | null {
  if (unknownPlaceholders(message).length > 0) return null;
  return message.replace(PLACEHOLDER, (_, name: string) => PLACEHOLDERS[name].fill(facts));
}

// ---------------------------------------------------------------------------
// Can it run
// ---------------------------------------------------------------------------

export interface WorkflowIssue {
  /** The step to fix, or null when it is the workflow as a whole. */
  nodeId: string | null;
  message: string;
}

function messageIssues(what: string, value: unknown, max: number): string[] {
  const words = text(value).trim();
  if (!words) return [`Write ${what}.`];
  const issues = [];
  if (words.length > max) issues.push(`Shorten ${what} to ${max.toLocaleString('en-US')} characters or fewer.`);
  const unknown = unknownPlaceholders(words);
  if (unknown.length > 0) issues.push(`${unknown.join(', ')} cannot be filled in. Remove it from ${what}.`);
  return issues;
}

function stepIssues(step: WorkflowNode, next: WorkflowNode | undefined): string[] {
  const c = step.config;
  switch (step.subtype) {
    case 'send_email':
      return [
        ...messageIssues('the subject', c.subject, EMAIL_SUBJECT_MAX),
        ...messageIssues('the message', c.body, EMAIL_BODY_MAX),
        ...(next?.subtype === 'send_email' ? ['Add a wait before the next email, or both go out together.'] : []),
      ];
    case 'wait':
      return waitSeconds(c) === null ? ['Choose how long to wait, up to 365 days.'] : [];
    case 'create_task': {
      const days = c.dueInDays ?? 0;
      return [
        ...messageIssues('what to do', c.title, TITLE_MAX),
        ...(text(c.notes).trim() ? messageIssues('the note', c.notes, NOTE_MAX) : []),
        ...(typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > 365
          ? ['Choose when the task is due, up to 365 days.']
          : []),
        ...(c.priority !== undefined && !(TASK_PRIORITIES as readonly unknown[]).includes(c.priority)
          ? ['Choose a priority.']
          : []),
      ];
    }
    case 'update_lead': {
      const hasNote = text(c.notes).trim() !== '';
      return [
        ...(c.status ? (isLeadStatus(c.status) ? [] : ['Choose a lead status.']) : hasNote ? [] : ['Choose a lead status.']),
        ...(hasNote ? messageIssues('the note', c.notes, NOTE_MAX) : []),
        ...(next && CLOSED.includes(text(c.status))
          ? ['This closes the lead, which ends the workflow. Move it to the end.']
          : []),
      ];
    }
    default:
      return ['This kind of step does not run. Remove it.'];
  }
}

/** Everything that stops this workflow from being switched on. Empty when it can run. */
export function validateWorkflow(nodesIn: unknown, edgesIn: unknown): WorkflowIssue[] {
  const nodes = readNodes(nodesIn);
  const edges = readEdges(edgesIn);
  const issues: WorkflowIssue[] = [];
  const triggers = nodes.filter((n) => n.type === 'trigger');
  const trigger = triggers[0];

  if (triggers.length !== 1) {
    issues.push({ nodeId: null, message: 'Choose what starts this workflow.' });
  } else if (trigger.subtype === 'lead_created') {
    const types = trigger.config.leadTypes;
    if (types !== undefined && !(Array.isArray(types) && types.every((t) => (LEAD_TYPES as readonly unknown[]).includes(t)))) {
      issues.push({ nodeId: trigger.id, message: 'Choose which leads start this workflow.' });
    }
  } else if (trigger.subtype === 'deal_stage_changed') {
    const { side = 'any', stage } = trigger.config;
    const allowed =
      side === 'buy' || side === 'sell'
        ? TRIGGER_STAGES[side]
        : side === 'any'
          ? TRIGGER_STAGES.buy.filter((s) => TRIGGER_STAGES.sell.includes(s))
          : [];
    if (typeof stage !== 'string' || !allowed.includes(stage)) {
      issues.push({ nodeId: trigger.id, message: 'Choose the stage that starts this workflow.' });
    }
  } else {
    issues.push({ nodeId: trigger.id, message: 'Choose what starts this workflow.' });
  }

  const ids = nodes.map((n) => n.id);
  const steps = orderedSteps(nodes, edges);
  const branches = edges.some((e, i) => edges.findIndex((other) => other.source === e.source) !== i);
  if (ids.includes('') || new Set(ids).size !== ids.length || (trigger && (branches || steps.length !== nodes.length - 1))) {
    issues.push({ nodeId: null, message: 'Some steps are not in one line. Save the workflow again to put them in order.' });
  }
  if (!steps.some((s) => s.subtype !== 'wait')) {
    issues.push({ nodeId: null, message: 'Add at least one step that does something.' });
  }
  if (steps.length > MAX_STEPS) issues.push({ nodeId: null, message: `Use ${MAX_STEPS} steps or fewer.` });
  steps.forEach((step, i) => {
    for (const message of stepIssues(step, steps[i + 1])) issues.push({ nodeId: step.id, message });
  });
  return issues;
}

// ---------------------------------------------------------------------------
// Why a run ended
// ---------------------------------------------------------------------------

/**
 * Every reason the database or the hourly job ends a run, in words for the
 * agent. A refused email ends the run with the refusal's own reason (REFUSALS
 * in client-email.ts) and its words are stored on the run.
 */
export const STOP_REASONS: Record<string, string> = {
  switched_off: 'You switched this workflow off.',
  stopped_by_agent: 'You stopped it.',
  client_removed: 'The client, lead or deal was removed.',
  lead_closed: 'The lead was closed or lost.',
  deal_moved_on: 'The deal moved to another stage.',
  unsubscribed: 'They unsubscribed from your emails.',
  suppressed: 'Email to their address bounced or was marked as spam.',
  lead_locked: "The lead is over your plan's monthly limit.",
  too_late: 'The next step was more than three days late, so it was not sent.',
  step_failed: 'A step failed four times.',
  step_removed: 'The next step was removed from the workflow.',
  step_invalid: 'The next step was not filled in properly.',
  never_ran: 'This was started before workflows could run.',
};
