/**
 * What can start a workflow, in words (US-705). Apart from workflowDraft
 * because the list of workflows needs only this, and importing it from there
 * put the whole editor's rules in that page's first load.
 */
import { DEAL_STAGES, isDealSide } from '@/lib/deals';
import type { WorkflowNode } from '../../supabase/functions/_shared/workflow-definition';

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
