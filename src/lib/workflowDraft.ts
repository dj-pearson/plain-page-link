/**
 * A workflow while the agent edits it: a trigger and a list of steps (US-705).
 *
 * The database stores nodes and edges, from the days of a drag-and-drop
 * canvas. A list is what runs, so a list is what is edited, and the edges are
 * written from its order.
 */
import {
  PLACEHOLDERS,
  orderedSteps,
  readNodes,
  renderMessage,
  waitSeconds,
  type StepKind,
  type WorkflowEdge,
  type WorkflowNode,
} from '../../supabase/functions/_shared/workflow-definition';
import { DEAL_STAGES, isDealSide } from '@/lib/deals';
import { leadStatusLabel } from '@/lib/leadStatus';
import type { Workflow } from '@/types/workflow';

export interface WorkflowDraft {
  name: string;
  trigger: WorkflowNode;
  steps: WorkflowNode[];
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

function node(
  type: string,
  subtype: string,
  config: Record<string, unknown>,
  id: string = crypto.randomUUID()
): WorkflowNode {
  return { id, type, subtype, label: '', config };
}

export const STEP_KINDS: { kind: StepKind; label: string }[] = [
  { kind: 'wait', label: 'Wait' },
  { kind: 'send_email', label: 'Send an email' },
  { kind: 'create_task', label: 'Add a task' },
  { kind: 'update_lead', label: 'Change the lead' },
];

export function newStep(kind: StepKind): WorkflowNode {
  switch (kind) {
    case 'wait':
      return node('delay', kind, { duration: 2, unit: 'days' });
    case 'send_email':
      return node('action', kind, {
        subject: '',
        body: 'Hi {{first_name}},\n\n\n\n{{agent_name}}',
      });
    case 'create_task':
      return node('action', kind, { title: '', dueInDays: 0, priority: 'medium' });
    case 'update_lead':
      return node('action', kind, { status: 'contacted' });
  }
}

export function newTrigger(subtype: string, id?: string): WorkflowNode {
  return subtype === 'deal_stage_changed'
    ? node('trigger', subtype, { side: 'any', stage: 'won' }, id)
    : node('trigger', 'lead_created', { leadTypes: [] }, id);
}

export function blankDraft(): WorkflowDraft {
  return { name: '', trigger: newTrigger('lead_created'), steps: [] };
}

export function toDraft(workflow: Pick<Workflow, 'name' | 'nodes' | 'edges'>): WorkflowDraft {
  const nodes = readNodes(workflow.nodes);
  const trigger = nodes.find((n) => n.type === 'trigger');
  const inOrder = orderedSteps(nodes, workflow.edges);
  // A step nothing leads to is shown at the end, not dropped by the next save.
  const loose = nodes.filter((n) => n.type !== 'trigger' && !inOrder.includes(n));
  return {
    name: workflow.name,
    trigger: trigger ?? newTrigger('lead_created'),
    steps: [...inOrder, ...loose],
  };
}

export function toGraph(draft: WorkflowDraft): { nodes: WorkflowNode[]; edges: WorkflowEdge[] } {
  const nodes = [draft.trigger, ...draft.steps].map((n) => ({
    ...n,
    label: n.type === 'trigger' ? describeTrigger(n) : describeStep(n),
  }));
  return {
    nodes,
    edges: nodes.slice(1).map((n, i) => ({ source: nodes[i].id, target: n.id })),
  };
}

export const LEAD_TYPE_OPTIONS: { value: string; label: string; many: string }[] = [
  { value: 'buyer', label: 'Buyer', many: 'buyer' },
  { value: 'seller', label: 'Seller', many: 'seller' },
  { value: 'valuation', label: 'Home valuation', many: 'home valuation' },
  { value: 'contact', label: 'General question', many: 'general question' },
  { value: 'open_house', label: 'Open house sign-in', many: 'open house' },
];

/** The stages a workflow can start at, in order, for one side or for both. */
export function stageOptions(side: unknown): { value: string; label: string }[] {
  const stages: readonly { value: string; label: string }[] = isDealSide(side)
    ? DEAL_STAGES[side]
    : DEAL_STAGES.buy.filter((s) => DEAL_STAGES.sell.some((other) => other.value === s.value));
  return [...stages, { value: 'won', label: 'Closed' }];
}

const list = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;

export function describeTrigger({ subtype, config }: WorkflowNode): string {
  if (subtype === 'lead_created') {
    const types = Array.isArray(config.leadTypes) ? config.leadTypes : [];
    const names = LEAD_TYPE_OPTIONS.filter((o) => types.includes(o.value)).map((o) => o.many);
    return names.length ? `When a new ${list(names)} lead arrives` : 'When any new lead arrives';
  }
  if (subtype === 'deal_stage_changed') {
    const { side, stage } = config;
    const whose =
      side === 'buy' ? "a buyer's deal" : side === 'sell' ? "a seller's deal" : 'a deal';
    const label = stageOptions(side).find((s) => s.value === stage)?.label;
    if (stage === 'won') return `When ${whose} closes`;
    return label ? `When ${whose} moves to “${label}”` : 'No stage chosen';
  }
  return 'Nothing starts this yet';
}

export function describeWait({ duration, unit }: Record<string, unknown>): string {
  return typeof duration === 'number' && (unit === 'minutes' || unit === 'hours' || unit === 'days')
    ? plural(duration, unit.slice(0, -1))
    : 'no time chosen';
}

/** One line for the step, also kept with each run's history. */
export function describeStep({ subtype, config }: WorkflowNode): string {
  switch (subtype) {
    case 'wait':
      return `Wait ${describeWait(config)}`;
    case 'send_email':
      return `Email: ${text(config.subject).trim() || 'no subject'}`;
    case 'create_task':
      return `Task: ${text(config.title).trim() || 'nothing written'}`;
    case 'update_lead':
      return config.status
        ? `Mark the lead ${leadStatusLabel(text(config.status)).toLowerCase()}`
        : 'Add a note to the lead';
    default:
      return 'A step that no longer runs';
  }
}

function describeAfter(seconds: number): string {
  if (seconds === 0) return 'Within about an hour';
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  const parts = [
    days && plural(days, 'day'),
    hours && plural(hours, 'hour'),
    // Beside a number of days, minutes are noise in an hourly job.
    !days && minutes && plural(minutes, 'minute'),
  ].filter(Boolean);
  return `After ${parts.join(' ')}`;
}

/** Every step that does something, with the time since the start that it is due. */
export function schedule(steps: WorkflowNode[]): { step: WorkflowNode; when: string }[] {
  let seconds = 0;
  const rows: { step: WorkflowNode; when: string }[] = [];
  for (const step of steps) {
    if (step.subtype === 'wait') seconds += waitSeconds(step.config) ?? 0;
    else rows.push({ step, when: describeAfter(seconds) });
  }
  return rows;
}

/** A message as a client would read it, with the example details filled in. */
export function previewText(message: unknown, agentName: string | null | undefined): string {
  const words = text(message);
  return (
    renderMessage(words, {
      clientName: PLACEHOLDERS.first_name.example,
      agentName,
      listingAddress: PLACEHOLDERS.listing_address.example,
      openHouseAddress: PLACEHOLDERS.open_house_address.example,
    }) ?? words
  );
}
