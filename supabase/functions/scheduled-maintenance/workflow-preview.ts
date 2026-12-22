/**
 * What the due workflow steps come to, for a dry run (US-705). Reads the
 * queue and the workflows themselves: no lead, client or message is counted by
 * name, and nothing is claimed.
 *
 * No Deno globals here, so it runs under vitest.
 */
import { nextNode, readEdges, readNodes, waitSeconds } from '../_shared/workflow-definition.ts';

/** As in claim_workflow_step(). */
export const STALE_AFTER_MS = 72 * 3_600_000;

export interface DueStep {
  nodeId: string;
  scheduledFor: string;
  nodes: unknown;
  edges: unknown;
}

export interface DueStepReads {
  listDueSteps(now: string, limit: number): Promise<DueStep[]>;
}

export interface DuePreview {
  due: number;
  /** Runs that would be stopped because the step is more than 72 hours late. */
  tooLate: number;
  emails: number;
  tasksAndUpdates: number;
}

export function previewDueSteps(rows: readonly DueStep[], now: Date): DuePreview {
  const out: DuePreview = { due: rows.length, tooLate: 0, emails: 0, tasksAndUpdates: 0 };
  for (const row of rows) {
    if (now.getTime() - new Date(row.scheduledFor).getTime() > STALE_AFTER_MS) {
      out.tooLate++;
      continue;
    }
    // A run goes on until it reaches a wait.
    const nodes = readNodes(row.nodes);
    const edges = readEdges(row.edges);
    const seen = new Set<string>();
    let node = nodes.find((n) => n.id === row.nodeId) ?? null;
    while (node && !seen.has(node.id)) {
      seen.add(node.id);
      if (node.subtype === 'wait' && waitSeconds(node.config)) break;
      if (node.subtype === 'send_email') out.emails++;
      else if (node.type !== 'trigger') out.tasksAndUpdates++;
      node = nextNode(nodes, edges, node.id);
    }
  }
  return out;
}
