/**
 * US-218: workflow steps may only touch the workflow owner's leads, and may
 * make no request of their own. The webhook step and the function that ran it
 * went in US-705; one that comes back must go through safeFetch.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { assertLeadOwnedBy, taskAssignee, type LeadReader } from './workflow-ownership.ts';

const reader = (row: { user_id: string; assigned_to: string | null } | null): LeadReader => ({
  from: () => ({
    select: () => ({
      eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }),
    }),
  }),
});

describe('assertLeadOwnedBy', () => {
  it("returns the owner's own lead", async () => {
    await expect(assertLeadOwnedBy(reader({ user_id: 'a', assigned_to: null }), 'l1', 'a')).resolves.toMatchObject({
      user_id: 'a',
    });
  });

  it("refuses another agent's lead with the same answer as a missing one", async () => {
    await expect(assertLeadOwnedBy(reader({ user_id: 'b', assigned_to: null }), 'l1', 'a')).rejects.toThrow('Lead not found');
    await expect(assertLeadOwnedBy(reader(null), 'l1', 'a')).rejects.toThrow('Lead not found');
  });
});

describe('taskAssignee', () => {
  const lead = { user_id: 'owner', assigned_to: 'teammate' };
  it('allows the owner or the current assignee', () => {
    expect(taskAssignee('owner', lead)).toBe('owner');
    expect(taskAssignee('teammate', lead)).toBe('teammate');
  });
  it('anyone else falls back to the owner', () => {
    expect(taskAssignee('stranger', lead)).toBe('owner');
    expect(taskAssignee(undefined, lead)).toBe('owner');
  });
});

describe('the workflow source', () => {
  const code = (file: string) =>
    readFileSync(join(__dirname, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
  it('never calls bare fetch() — every outbound request goes through safeFetch', () => {
    const files = readdirSync(__dirname).filter((f) => f.startsWith('workflow') && !f.endsWith('.test.ts'));
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const file of files) expect(code(file), file).not.toMatch(/(?<![A-Za-z_.])fetch\(/);
  });
  it('update_lead and create_task check lead ownership', () => {
    expect(code('workflow-store.ts').match(/assertLeadOwnedBy\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });
  it('a browser cannot run a workflow: the function that did is gone', () => {
    expect(existsSync(join(__dirname, '../execute-workflow'))).toBe(false);
  });
});
