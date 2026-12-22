/** US-705: the list an agent edits and the graph that is stored are one thing. */
import { describe, expect, it } from 'vitest';
import {
  blankDraft,
  describeStep,
  describeTrigger,
  newStep,
  newTrigger,
  schedule,
  stageOptions,
  STEP_KINDS,
  toDraft,
  toGraph,
} from './workflowDraft';
import { LEAD_TYPE_OPTIONS } from './workflowDraft';
import {
  LEAD_TYPES,
  TRIGGER_STAGES,
  orderedSteps,
} from '../../supabase/functions/_shared/workflow-definition';

const saved = (draft: ReturnType<typeof blankDraft>) => ({
  id: 'w',
  description: '',
  isActive: false,
  version: 1,
  updatedAt: '',
  name: draft.name,
  ...toGraph(draft),
});

it('comes back in the order it was saved', () => {
  const draft = { ...blankDraft(), name: 'X', steps: STEP_KINDS.map((k) => newStep(k.kind)) };
  const again = toDraft(saved(draft));
  expect(again.steps.map((s) => s.id)).toEqual(draft.steps.map((s) => s.id));
  const { nodes, edges } = toGraph(draft);
  expect(orderedSteps(nodes, edges).map((s) => s.id)).toEqual(draft.steps.map((s) => s.id));
});

it('keeps a step nothing led to, at the end', () => {
  const draft = { ...blankDraft(), steps: [newStep('wait'), newStep('create_task')] };
  const row = saved(draft);
  expect(toDraft({ ...row, edges: row.edges.slice(0, 1) }).steps.map((s) => s.id)).toEqual(
    draft.steps.map((s) => s.id)
  );
});

describe('the choices', () => {
  it('are the ones the database and the job know', () => {
    expect(LEAD_TYPE_OPTIONS.map((o) => o.value)).toEqual([...LEAD_TYPES]);
    for (const side of ['buy', 'sell'] as const) {
      expect(stageOptions(side).map((s) => s.value)).toEqual(TRIGGER_STAGES[side]);
    }
    expect(stageOptions('any').map((s) => s.value)).toEqual(
      TRIGGER_STAGES.buy.filter((s) => TRIGGER_STAGES.sell.includes(s))
    );
  });
});

it('reads as a sentence', () => {
  const lead = newTrigger('lead_created');
  expect(describeTrigger(lead)).toBe('When any new lead arrives');
  expect(describeTrigger({ ...lead, config: { leadTypes: ['seller', 'valuation'] } })).toBe(
    'When a new seller or home valuation lead arrives'
  );
  expect(describeTrigger(newTrigger('deal_stage_changed'))).toBe('When a deal closes');
  expect(describeStep({ ...newStep('wait'), config: { duration: 1, unit: 'days' } })).toBe(
    'Wait 1 day'
  );
  expect(describeStep(newStep('update_lead'))).toBe('Mark the lead contacted');
});

it('adds the waits up for the agent to read (US-706)', () => {
  const wait = (duration: number, unit: string) => ({
    ...newStep('wait'),
    config: { duration, unit },
  });
  const task = newStep('create_task');
  const steps = [task, wait(3, 'hours'), task, wait(1, 'days'), task, wait(90, 'minutes'), task];
  expect(schedule(steps).map((s) => s.when)).toEqual([
    'Within about an hour',
    'After 3 hours',
    'After 1 day 3 hours',
    'After 1 day 4 hours',
  ]);
});
