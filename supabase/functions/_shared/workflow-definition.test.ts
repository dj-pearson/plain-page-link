import { describe, expect, it } from 'vitest';
import {
  firstName, orderedSteps, PLACEHOLDERS, renderMessage, STOP_REASONS, TRIGGER_STAGES, unknownPlaceholders,
  validateWorkflow, waitSeconds, type WorkflowNode,
} from './workflow-definition.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEAL_STAGES } from '../../../src/lib/deals';

const node = (id: string, type: string, subtype: string, config: Record<string, unknown> = {}): WorkflowNode => ({
  id, type, subtype, label: id, config,
});
const trigger = node('t', 'trigger', 'lead_created', { leadTypes: ['buyer'] });
const email = (id: string, over = {}) => node(id, 'action', 'send_email', { subject: 'Hello', body: 'Hi {{first_name}}', ...over });
const wait = (id: string, duration: unknown = 2, unit: unknown = 'days') => node(id, 'delay', 'wait', { duration, unit });
const line = (...nodes: WorkflowNode[]) => nodes.slice(1).map((n, i) => ({ source: nodes[i].id, target: n.id }));
const problems = (...nodes: WorkflowNode[]) => validateWorkflow(nodes, line(...nodes)).map((i) => i.message);

describe('the words of a message', () => {
  it('has a natural reading when nothing is known, so nothing goes out unfilled', () => {
    const every = Object.keys(PLACEHOLDERS).map((k) => `{{${k}}}`).join(' | ');
    const words = renderMessage(every, {})!;
    expect(words).toBe('there | Your agent | the home you asked about | the open house');
    expect(words).not.toMatch(/[{}]|undefined|null/);
  });

  it.each([
    ['Jane Doe', 'Jane'], ['JANE', 'Jane'], ['jane', 'Jane'], ["O'Neil", "O'Neil"], ['McKay Lee', 'McKay'], ['Åsa', 'Åsa'],
    ['x', null], ['asdf123', null], ['http://x.test', null], ['555-0100', null], ['Mr Smith', null], ['{{agent_name}}', null],
    ['', null], [null, null], ['a'.repeat(40), null], ['Buy<b>', null],
  ])('greets %s as %s', (name, expected) => {
    expect(firstName(name)).toBe(expected);
  });

  it('does not let a fact bring in a placeholder or a line break', () => {
    expect(renderMessage('At {{listing_address}}.', { listingAddress: '1 Main St\n{{agent_name}}' })).toBe('At 1 Main St agent_name.');
  });

  it.each(['{{lead.email}}', '{{ First_Name }}', '{{first_name', 'x }}', '{{constructor}}', '{{toString}}'])('refuses %s', (bad) => {
    expect(unknownPlaceholders(bad)).not.toEqual([]);
    expect(renderMessage(`Hi ${bad}`, {})).toBeNull();
  });
});

describe('validateWorkflow', () => {
  it('passes a line of finished steps', () => {
    expect(problems(trigger, email('a'), wait('w'), email('b'))).toEqual([]);
    expect(problems(trigger, node('k', 'action', 'create_task', { title: 'Call', dueInDays: 1, priority: 'high' }))).toEqual([]);
  });

  it.each([
    ['no trigger', [email('a')], /what starts/],
    ['a trigger that never fires', [node('t', 'trigger', 'manual'), email('a')], /what starts/],
    ['no step', [trigger], /at least one step/],
    ['only a wait', [trigger, wait('w')], /at least one step/],
    ['no subject', [trigger, email('a', { subject: ' ' })], /Write the subject/],
    ['a placeholder nothing fills', [trigger, email('a', { body: 'Hi {{lead.name}}' })], /cannot be filled in/],
    ['two emails together', [trigger, email('a'), email('b')], /Add a wait/],
    ['a wait of nothing', [trigger, wait('w', 0), email('a')], /how long/],
    ['a wait of years', [trigger, wait('w', 366), email('a')], /how long/],
    ['a condition', [trigger, node('c', 'condition', 'if_else'), email('a')], /does not run/],
    ['steps after closing', [trigger, node('l', 'action', 'update_lead', { status: 'lost' }), email('a')], /ends the workflow/],
    ['a made-up status', [trigger, node('l', 'action', 'update_lead', { status: 'hot' })], /lead status/],
    ['a stage from the other side', [node('t', 'trigger', 'deal_stage_changed', { side: 'sell', stage: 'touring' }), email('a')], /stage/],
    ['a stage from the prototype', [node('t', 'trigger', 'deal_stage_changed', { side: 'constructor', stage: 'x' }), email('a')], /stage/],
  ])('refuses %s', (_, nodes, message) => {
    expect(problems(...nodes).join(' ')).toMatch(message);
  });

  it('refuses a branch, a loop and a step nothing leads to', () => {
    const nodes = [trigger, email('a'), email('b')];
    for (const edges of [
      [{ source: 't', target: 'a' }, { source: 't', target: 'b' }],
      [{ source: 't', target: 'a' }, { source: 'a', target: 't' }],
      [{ source: 't', target: 'a' }],
    ]) {
      expect(validateWorkflow(nodes, edges).map((i) => i.message).join()).toMatch(/not in one line/);
    }
  });

  it('survives whatever was stored', () => {
    for (const junk of [null, 'x', 7, [null, 3], [{ id: 5 }], { a: 1 }]) {
      expect(validateWorkflow(junk, junk).length).toBeGreaterThan(0);
    }
    expect(orderedSteps([], [])).toEqual([]);
  });

  it('counts a wait in seconds', () => {
    expect(waitSeconds({ duration: 3, unit: 'hours' })).toBe(10_800);
    expect(waitSeconds({ duration: '3', unit: 'hours' })).toBeNull();
    expect(waitSeconds({ duration: 3, unit: 'toString' })).toBeNull();
  });
});

describe('what it repeats from elsewhere', () => {
  it('has the deal stages of the pipeline, plus closing', () => {
    for (const side of ['buy', 'sell'] as const) {
      expect(TRIGGER_STAGES[side]).toEqual([...DEAL_STAGES[side].map((s) => s.value), 'won']);
    }
  });

  it('has words for every reason the database gives', () => {
    const sql = readFileSync(join(__dirname, '../../migrations/20261222000705_workflow_step_queue.sql'), 'utf8');
    const reasons = [...sql.matchAll(/(?:RETURN|v_reason :=|stop_reason =) '([a-z_]+)'/g)].map((m) => m[1])
      .filter((r) => !['lost', 'recorded'].includes(r));
    expect(new Set(reasons).size).toBeGreaterThanOrEqual(11);
    for (const reason of reasons) expect(STOP_REASONS[reason], reason).toBeTruthy();
  });
});
