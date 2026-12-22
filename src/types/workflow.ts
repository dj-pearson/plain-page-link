/**
 * A follow-up workflow as the dashboard holds it (US-705). The steps
 * themselves are defined in supabase/functions/_shared/workflow-definition.ts,
 * which the hourly job that runs them reads too.
 */
import type {
  WorkflowEdge,
  WorkflowNode,
} from '../../supabase/functions/_shared/workflow-definition';

export type { WorkflowEdge, WorkflowNode };

export interface Workflow {
  id: string;
  name: string;
  description: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  isActive: boolean;
  version: number;
  updatedAt: string;
}
