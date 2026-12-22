/** US-706: the template copy goes to real clients, so the file that seeds it is checked. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { orderedSteps, readEdges, readNodes, renderMessage, validateWorkflow } from './workflow-definition.ts';

const sql = readFileSync(join(__dirname, '../../migrations/20261222000706_workflow_templates.sql'), 'utf8');
const json = [...sql.matchAll(/\$json\$([\s\S]*?)\$json\$/g)].map((m) => JSON.parse(m[1]) as unknown);
const names = [...sql.matchAll(/'70600000-0000-4000-8000-00000000000\d',\n {2}'([^']+)'/g)].map((m) => m[1]);
const templates = names.map((name, i) => ({ name, nodes: readNodes(json[i * 2]), edges: readEdges(json[i * 2 + 1]) }));

describe('the workflow templates', () => {
  it('are the four the story names', () => {
    expect(names).toEqual(['New buyer', 'New seller', 'Open house follow-up', 'Past client check-in']);
    expect(json).toHaveLength(8);
    expect(templates.map((t) => t.nodes[0].config)).toEqual([
      { leadTypes: ['buyer'] }, { leadTypes: ['seller', 'valuation'] }, { leadTypes: ['open_house'] }, { side: 'any', stage: 'won' },
    ]);
  });

  it.each(templates)('$name can be switched on as it is, and runs every step', ({ nodes, edges }) => {
    expect(validateWorkflow(nodes, edges)).toEqual([]);
    expect(orderedSteps(nodes, edges)).toHaveLength(nodes.length - 1);
  });

  it.each(templates)('$name adds its task before an email could end the run', ({ nodes, edges }) => {
    const kinds = orderedSteps(nodes, edges).map((s) => s.subtype);
    const task = kinds.indexOf('create_task');
    if (task !== -1) expect(task).toBeLessThan(kinds.indexOf('send_email'));
  });

  const emails = templates.flatMap(({ name, nodes }) =>
    nodes.filter((n) => n.subtype === 'send_email').map((n) => ({ step: `${name}, ${n.id}`, ...(n.config as { subject: string; body: string }) }))
  );

  it.each(emails)('$step reads properly for a client nothing is known about', ({ subject, body }) => {
    const words = `${renderMessage(subject, {})}\n${renderMessage(body, {})}`;
    expect(words).not.toMatch(/[{}[\]<>]|null|undefined|XX|TODO/);
    expect(body).toMatch(/^Hi \{\{first_name\}\},\n\n[\s\S]+\n\n\{\{agent_name\}\}$/);
    expect(words).toContain('Hi there,');
    expect(subject).not.toContain('first_name');
  });

  it.each(emails)('$step is short and claims nothing', ({ subject, body }) => {
    expect(body.split(/\s+/).length).toBeLessThan(90);
    const words = `${subject} ${body}`;
    // No figures, results, urgency or superlatives an agent did not write.
    expect(words).not.toMatch(/\d|%|\$|!/);
    expect(words).not.toMatch(/guarantee|best|top |expert|award|proven|free|exclusive|limited|hurry|today only|act now|sold|clients (say|love)|market is|year|month|week/i);
    // Fair housing: nothing about who lives where.
    expect(words).not.toMatch(/famil|school|safe|neighbou?rhood|community|church|walkable|crime/i);
  });
});
