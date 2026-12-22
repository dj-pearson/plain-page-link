/** US-705: what the hourly job does with each step it is handed. */
import { describe, expect, it, vi } from 'vitest';
import type { ClientEmailInput, SendClientEmailResult } from '../_shared/client-email.ts';
import {
  emailKey, MAX_SEND_FAILURES_IN_A_ROW, RETRY_SECONDS, runDueWorkflowSteps, stepRowId,
  type Claim, type ClaimedStep, type LeadUpdateInput, type StepOutcome, type TaskInput, type WorkflowStore,
} from './workflows.ts';
import { previewDueSteps } from './workflow-preview.ts';

/** 18:00 UTC: 1 pm in New York. */
const DAY = new Date('2026-12-21T18:00:00Z');
const NIGHT = new Date('2026-12-22T04:00:00Z');
const RUN = '00000000-0000-4000-8000-000000000001';

const node = (id: string, type: string, subtype: string, config: Record<string, unknown> = {}) => ({ id, type, subtype, label: id, config });
const TRIGGER = node('t', 'trigger', 'lead_created');
const EMAIL = node('mail', 'action', 'send_email', { subject: 'About {{listing_address}}', body: 'Hi {{first_name}},\n\n{{agent_name}}' });
const WAIT = node('wait', 'delay', 'wait', { duration: 2, unit: 'days' });
const TASK = node('task', 'action', 'create_task', { title: 'Call {{first_name}}', dueInDays: 1, priority: 'high' });
const UPDATE = node('up', 'action', 'update_lead', { status: 'contacted', notes: 'Emailed' });
const ALL = [TRIGGER, EMAIL, WAIT, TASK, UPDATE];
const edges = (nodes: { id: string }[]) => nodes.slice(1).map((n, i) => ({ source: nodes[i].id, target: n.id }));

const claimed = (nodeId: string, over: Partial<ClaimedStep> = {}, nodes = ALL): ClaimedStep => ({
  state: 'run', queue_id: 'q', lease: 'l', attempt: 1, run_id: RUN, workflow_id: 'wf', user_id: 'agent', node_id: nodeId,
  nodes, edges: edges(nodes), trigger: 'lead_created', trigger_key: 'lead:lead-1', lead_id: 'lead-1', deal_id: null, contact_id: null,
  time_zone: 'America/New_York', client_name: 'jane doe', agent_name: 'Alex Agent', listing_address: '1 Main St', open_house_address: null,
  ...over,
});

function harness(claims: Claim[], answer: SendClientEmailResult = { status: 'sent', sendId: 's', duplicate: false }) {
  const sent: ClientEmailInput[] = [];
  const tasks: TaskInput[] = [];
  const updates: LeadUpdateInput[] = [];
  const finished: { node: string; outcome: StepOutcome; next: string | null }[] = [];
  const queue = [...claims];
  const store: WorkflowStore = {
    stopEnded: () => Promise.resolve(0),
    claim: () => Promise.resolve(queue.shift() ?? { state: 'none' }),
    finish: (_step, n, outcome, next) => { finished.push({ node: n.label, outcome, next }); return Promise.resolve('recorded'); },
    sendEmail: (input) => { sent.push(input); return Promise.resolve(answer); },
    createTask: (t) => { tasks.push(t); return Promise.resolve(); },
    updateLead: (u) => { updates.push(u); return Promise.resolve(); },
  };
  const run = (now = DAY, over: Partial<WorkflowStore> = {}) =>
    runDueWorkflowSteps({ ...store, ...over }, { now: () => now, sleep: () => Promise.resolve() });
  return { run, sent, tasks, updates, finished, left: () => queue.length };
}

describe('a step', () => {
  it('goes from the trigger to the first step at once', async () => {
    const h = harness([claimed('t')]);
    await h.run();
    expect(h.finished).toEqual([{ node: 't', outcome: { result: 'done' }, next: 'mail' }]);
  });

  it('emails the lead as marketing, filled in, with one key per run and step', async () => {
    const h = harness([claimed('mail')]);
    const report = await h.run();
    expect(h.sent).toEqual([{
      agentId: 'agent', recipient: { leadId: 'lead-1' }, category: 'marketing', purpose: 'follow_up',
      subject: 'About 1 Main St', body: 'Hi Jane,\n\nAlex Agent', idempotencyKey: await emailKey(RUN, 'mail'),
    }]);
    expect(h.sent[0].idempotencyKey.length).toBeLessThanOrEqual(200);
    expect(h.finished[0]).toMatchObject({ outcome: { result: 'done' }, next: 'wait' });
    expect(report).toMatchObject({ emails: 1, errors: [] });
  });

  it('uses the same key on the next try, and another for another run', async () => {
    const h = harness([claimed('mail'), claimed('mail', { attempt: 2 }), claimed('mail', { run_id: RUN.replace('1', '2') })]);
    await h.run();
    const [a, b, c] = h.sent.map((s) => s.idempotencyKey);
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });

  it('emails the client of a closed deal as a check-in', async () => {
    const deal = { trigger: 'deal_stage_changed', trigger_key: 'deal:d:won', lead_id: null, deal_id: 'd', contact_id: 'c' };
    const h = harness([claimed('mail', deal), claimed('mail', { ...deal, trigger_key: 'deal:d:offer' })]);
    await h.run();
    expect(h.sent.map((s) => [s.recipient, 'purpose' in s && s.purpose])).toEqual([[{ contactId: 'c' }, 'check_in'], [{ contactId: 'c' }, 'follow_up']]);
  });

  it('waits by asking for the next step later', async () => {
    const h = harness([claimed('wait')]);
    await h.run();
    expect(h.finished[0]).toEqual({ node: 'wait', outcome: { result: 'done', delaySeconds: 172_800 }, next: 'task' });
  });

  it('adds a task for the end of the day it is due, with an id of its own', async () => {
    const h = harness([claimed('task')]);
    await h.run();
    expect(h.tasks[0]).toMatchObject({ id: await stepRowId(RUN, 'task'), leadId: 'lead-1', ownerId: 'agent', title: 'Call Jane', priority: 'high' });
    expect(h.tasks[0].dueAt.toISOString()).toBe('2026-12-23T04:00:00.000Z');
    expect(h.tasks[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('changes the lead and ends the run after the last step', async () => {
    const h = harness([claimed('up')]);
    await h.run();
    expect(h.updates[0]).toMatchObject({ leadId: 'lead-1', ownerId: 'agent', status: 'contacted', note: 'Emailed' });
    expect(h.finished[0].next).toBeNull();
  });

  it('skips a task for a client with no lead, says so and goes on', async () => {
    const h = harness([claimed('task', { lead_id: null })]);
    await h.run();
    expect(h.tasks).toEqual([]);
    expect(h.finished[0]).toMatchObject({ outcome: { result: 'skipped', message: expect.stringMatching(/No task/) }, next: 'up' });
  });
});

describe('at night', () => {
  it('holds an email without using up a try, and still does the rest', async () => {
    const h = harness([claimed('mail'), claimed('task')]);
    const report = await h.run(NIGHT);
    expect(h.sent).toEqual([]);
    expect(h.finished[0].outcome).toEqual({ result: 'defer', delaySeconds: 3000 });
    expect(h.tasks).toHaveLength(1);
    expect(report.waitingForDaytime).toBe(1);
  });
});

describe('an email that does not go', () => {
  const refused = (reason: string, retryable: boolean) =>
    ({ status: 'refused', reason, message: `words for ${reason}`, retryable }) as SendClientEmailResult;

  it.each([
    ['no_consent', false], ['unsubscribed', false], ['no_postal_address', true], ['quota_used', true], ['not_in_plan', true],
  ])('refused for %s: the run stops with that reason', async (reason, attention) => {
    const h = harness([claimed('mail')], refused(reason, false));
    const report = await h.run();
    expect(h.finished[0]).toEqual({
      node: 'mail', outcome: { result: 'stop', reason, message: `words for ${reason}`, attention }, next: null,
    });
    expect(report).toMatchObject({ emails: 0, steps: 0, stopped: 1 });
  });

  it.each<[string, SendClientEmailResult]>([
    ['a refusal that may pass', refused('not_available', true)],
    ['a failure', { status: 'failed', sendId: 's', code: 'http_422', message: 'no', retryable: true }],
    ['no answer', { status: 'unknown', sendId: 's', message: 'maybe', retryable: true }],
  ])('%s is tried again later', async (_, answer) => {
    for (const attempt of [1, 2, 3, 4]) {
      const h = harness([claimed('mail', { attempt })], answer);
      const report = await h.run();
      expect(h.finished[0].outcome).toMatchObject({ result: 'retry', delaySeconds: RETRY_SECONDS[Math.min(attempt, 3) - 1] });
      expect(report).toMatchObject({ emails: 0, retrying: 1 });
    }
  });

  it('is not repeated once it can no longer be settled', async () => {
    const h = harness([claimed('mail')], { status: 'unknown', sendId: 's', message: 'maybe', retryable: false });
    await h.run();
    expect(h.finished[0].outcome).toMatchObject({ result: 'stop', reason: 'send_unconfirmed' });
  });

  it('keeps every try inside the 23 hours a key may be repeated', () => {
    // Each try is found by the next hourly run, so up to an hour late.
    expect(RETRY_SECONDS.reduce((a, b) => a + b + 3600, 0)).toBeLessThan(23 * 3600);
    expect(RETRY_SECONDS).toHaveLength(3);
  });

  it('stops asking when the sender is down, and leaves the rest untouched', async () => {
    const h = harness(Array.from({ length: 10 }, () => claimed('mail')), { status: 'failed', sendId: 's', code: 'http_500', message: 'no', retryable: true });
    const report = await h.run();
    expect(h.sent).toHaveLength(MAX_SEND_FAILURES_IN_A_ROW);
    expect(h.left()).toBe(10 - MAX_SEND_FAILURES_IN_A_ROW);
    expect(report.leftForNextRun).toBe(true);
  });
});

describe('an edited workflow', () => {
  it('sends what it says now', async () => {
    const h = harness([claimed('mail', {}, [TRIGGER, { ...EMAIL, config: { subject: 'New', body: 'New words' } }])]);
    await h.run();
    expect(h.sent[0]).toMatchObject({ subject: 'New', body: 'New words' });
  });

  it('stops a run whose step was removed', async () => {
    const h = harness([claimed('mail', {}, [TRIGGER, TASK])]);
    await h.run();
    expect(h.sent).toEqual([]);
    expect(h.finished[0].outcome).toMatchObject({ result: 'stop', reason: 'step_removed' });
  });

  it.each([
    [{ ...EMAIL, config: { subject: 'Hi', body: 'Hi {{lead.name}}' } }],
    [{ ...EMAIL, config: { subject: '', body: 'x' } }],
    [{ ...EMAIL, subtype: 'webhook_call' }],
    [{ ...EMAIL, subtype: 'if_else', type: 'condition' }],
  ])('does nothing with a step that cannot run (%#)', async (bad) => {
    const h = harness([claimed('mail', {}, [TRIGGER, bad])]);
    await h.run();
    expect(h.sent).toEqual([]);
    expect(h.finished[0].outcome).toMatchObject({ result: 'stop', reason: 'step_invalid', attention: true });
  });
});

describe('trouble', () => {
  it('retries a step that threw, reports it, and goes on to the next run', async () => {
    const h = harness([claimed('task'), claimed('up')]);
    const report = await h.run(DAY, { createTask: () => Promise.reject(new Error('timeout')) });
    expect(h.finished.map((f) => f.outcome.result)).toEqual(['retry', 'done']);
    expect(report.errors).toEqual(['run 00000000: timeout']);
  });

  it('counts nothing when its answer came too late or was not recorded', async () => {
    const lost = await harness([claimed('mail')]).run(DAY, { finish: () => Promise.resolve('lost') });
    expect(lost).toMatchObject({ steps: 0, errors: [expect.stringMatching(/took too long/)] });
    const broken = await harness([claimed('mail')]).run(DAY, { finish: () => Promise.reject(new Error('down')) });
    expect(broken).toMatchObject({ steps: 0, errors: [expect.stringMatching(/recording the step/)] });
  });

  it('stops claiming when its time is up', async () => {
    let t = DAY.getTime();
    const claim = vi.fn(() => { t += 40_000; return Promise.resolve(claimed('task') as Claim); });
    const report = await runDueWorkflowSteps(
      { ...idle, claim }, { now: () => new Date(t), sleep: () => Promise.resolve() }
    );
    expect(claim).toHaveBeenCalledTimes(3);
    expect(report.leftForNextRun).toBe(true);
  });
});

const idle: WorkflowStore = {
    stopEnded: () => Promise.resolve(0), claim: () => Promise.resolve({ state: 'none' }), finish: () => Promise.resolve('recorded'),
    sendEmail: () => Promise.reject(new Error('no')), createTask: () => Promise.resolve(), updateLead: () => Promise.resolve(),
};

describe('previewDueSteps', () => {
  const due = (nodeId: string, hours: number) => ({
    nodeId, scheduledFor: new Date(DAY.getTime() - hours * 3_600_000).toISOString(), nodes: ALL, edges: edges(ALL),
  });
  it('follows each run to its next wait, and leaves out what is too late', () => {
    expect(previewDueSteps([due('t', 1), due('task', 2), due('mail', 73)], DAY)).toEqual({ due: 3, tooLate: 1, emails: 1, tasksAndUpdates: 2 });
  });
});
