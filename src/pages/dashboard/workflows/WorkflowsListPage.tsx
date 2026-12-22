import { PlanLimitNotice } from '@/components/PlanLimitNotice';
import { Suspense, lazy, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useWorkflows } from '@/hooks/useWorkflows';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Plus,
  Search,
  Workflow,
  MoreVertical,
  Trash2,
  Copy,
  Settings,
  Loader2,
  Clock,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { describeTrigger } from '@/lib/workflowTrigger';
import type { Workflow as WorkflowType } from '@/types/workflow';

const TemplatePicker = lazy(() => import('@/components/workflows/TemplatePicker'));

export const WorkflowsListPage = () => {
  const navigate = useNavigate();
  const {
    workflows,
    runCounts,
    isLoading,
    error,
    refetch,
    isRefetching,
    deleteWorkflow,
    duplicateWorkflow,
  } = useWorkflows();

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [isPicking, setIsPicking] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<WorkflowType | null>(null);

  const filteredWorkflows = workflows.filter((workflow) => {
    const query = searchQuery.toLowerCase();
    if (
      query &&
      !workflow.name.toLowerCase().includes(query) &&
      !workflow.description?.toLowerCase().includes(query)
    ) {
      return false;
    }

    if (statusFilter === 'active' && !workflow.isActive) return false;
    if (statusFilter === 'inactive' && workflow.isActive) return false;

    return true;
  });

  const handleCreateNew = () => {
    navigate('/dashboard/workflows/new');
  };

  const formatDate = (dateString: string) => {
    if (!dateString) return 'recently';
    return new Date(dateString).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  const confirmDelete = () => {
    if (pendingDelete) deleteWorkflow.mutate(pendingDelete.id);
    setPendingDelete(null);
  };

  const renderList = () => {
    if (isLoading) {
      return (
        <div className="flex items-center justify-center py-20" role="status">
          <Loader2 aria-hidden="true" className="h-8 w-8 animate-spin text-muted-foreground" />
          <span className="sr-only">Loading workflows</span>
        </div>
      );
    }

    // A failed load is not an empty list: "No workflows yet" here invites the
    // agent to rebuild sequences they already have.
    if (error) {
      return (
        <div role="alert" className="rounded-xl border bg-card px-6 py-16 text-center">
          <AlertCircle aria-hidden="true" className="mx-auto mb-4 h-10 w-10 text-destructive" />
          <h2 className="mb-2 text-lg font-medium text-foreground">Your workflows did not load</h2>
          <p className="mx-auto mb-6 max-w-prose text-muted-foreground">
            Nothing has been lost. Check your connection and try again.
          </p>
          <Button variant="outline" onClick={() => refetch()} disabled={isRefetching}>
            <RefreshCw
              aria-hidden="true"
              className={isRefetching ? 'mr-2 h-4 w-4 animate-spin' : 'mr-2 h-4 w-4'}
            />
            Try again
          </Button>
        </div>
      );
    }

    if (filteredWorkflows.length === 0) {
      return (
        <div className="rounded-xl border bg-card px-6 py-16 text-center">
          <Workflow aria-hidden="true" className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
          <h2 className="mb-2 text-lg font-medium text-foreground">
            {workflows.length === 0 ? 'No workflows yet' : 'No matching workflows'}
          </h2>
          <p className="mx-auto mb-6 max-w-prose text-muted-foreground">
            {workflows.length === 0
              ? 'Set up the emails and reminders you want after a new lead or a closing, and they run on their own.'
              : 'Try adjusting your filters.'}
          </p>
          {workflows.length === 0 && (
            <div className="flex flex-col justify-center gap-3 sm:flex-row">
              <Button className="min-h-[44px]" onClick={() => setIsPicking(true)}>
                Start from a template
              </Button>
              <Button variant="outline" className="min-h-[44px]" onClick={handleCreateNew}>
                Create your own
              </Button>
            </div>
          )}
        </div>
      );
    }

    return (
      <ul className="grid gap-4" aria-label="Workflows">
        {filteredWorkflows.map((workflow) => {
          const counts = runCounts?.[workflow.id];
          return (
            <li
              key={workflow.id}
              className="relative rounded-xl border bg-card p-4 transition-colors focus-within:ring-2 focus-within:ring-ring hover:bg-accent/40"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <h2 className="text-lg font-semibold text-foreground">
                      {/* The whole card opens the builder through this link's
                        stretched hit area, so it is reachable by keyboard and
                        announced as a link, not a clickable div. */}
                      <Link
                        to={`/dashboard/workflows/${workflow.id}`}
                        className="break-words outline-none after:absolute after:inset-0 after:rounded-xl after:content-['']"
                      >
                        {workflow.name}
                      </Link>
                    </h2>
                    <div className="flex flex-wrap items-center gap-2">
                      {workflow.isActive ? (
                        <span className="flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800 dark:bg-green-900/40 dark:text-green-300">
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 rounded-full bg-green-600"
                          />
                          On
                        </span>
                      ) : (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
                          Off
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="mb-3 text-sm text-muted-foreground">
                    {describeTrigger(
                      workflow.nodes.find((n) => n.type === 'trigger') ?? {
                        id: '',
                        type: 'trigger',
                        subtype: '',
                        label: '',
                        config: {},
                      }
                    )}
                  </p>

                  <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-muted-foreground">
                    <div className="flex items-center gap-1">
                      <Clock aria-hidden="true" className="h-3.5 w-3.5" />
                      Updated {formatDate(workflow.updatedAt)}
                    </div>
                    {counts && (
                      <>
                        <span>{counts.in_progress} in progress</span>
                        <span>{counts.finished} finished</span>
                        {counts.stopped > 0 && <span>{counts.stopped} stopped</span>}
                        {counts.needs_attention > 0 && (
                          <span className="font-medium text-destructive">
                            {counts.needs_attention}{' '}
                            {counts.needs_attention === 1 ? 'needs' : 'need'} attention
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Sits above the stretched link so it keeps its own clicks. */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="relative z-10 h-11 w-11 shrink-0"
                      aria-label={`Actions for ${workflow.name}`}
                    >
                      <MoreVertical aria-hidden="true" className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      className="min-h-[44px]"
                      onSelect={() => navigate(`/dashboard/workflows/${workflow.id}`)}
                    >
                      <Settings aria-hidden="true" className="mr-2 h-4 w-4" />
                      Edit
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="min-h-[44px]"
                      disabled={duplicateWorkflow.isPending}
                      onSelect={() => duplicateWorkflow.mutate(workflow.id)}
                    >
                      <Copy aria-hidden="true" className="mr-2 h-4 w-4" />
                      Duplicate
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="min-h-[44px] text-destructive focus:text-destructive"
                      onSelect={() => setPendingDelete(workflow)}
                    >
                      <Trash2 aria-hidden="true" className="mr-2 h-4 w-4" />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div className="mx-auto max-w-7xl">
      {/* Header */}
      <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Workflows</h1>
          <p className="mt-1 max-w-prose text-muted-foreground">
            Follow-up that starts when a lead arrives or a deal moves. Due steps run about once an
            hour, and only people who agreed to your emails are emailed.
          </p>
        </div>
        {/* With no workflows yet, the empty list offers both of these. */}
        {(workflows.length > 0 || isLoading || error) && (
          <div className="flex flex-col gap-3 sm:shrink-0 sm:flex-row">
            <Button
              variant="outline"
              className="min-h-[44px] w-full sm:w-auto"
              onClick={() => setIsPicking(true)}
            >
              Start from a template
            </Button>
            <Button onClick={handleCreateNew} className="min-h-[44px] w-full sm:w-auto">
              <Plus aria-hidden="true" className="mr-2 h-4 w-4" />
              New workflow
            </Button>
          </div>
        )}
      </div>

      {/* Drafts are free; switching one on counts against the plan's
          active-workflow allowance (20260923000003). */}
      <PlanLimitNotice limitKey="workflows" className="mb-6" />

      {/* Filters: stacked on a phone (the two fixed-width selects overflowed
          a 375px screen), one row from sm up. */}
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
        <div className="relative w-full sm:max-w-md sm:flex-1">
          <Search
            aria-hidden="true"
            className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search workflows"
            placeholder="Search workflows..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-10"
          />
        </div>

        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-full sm:w-40" aria-label="Filter by status">
            <SelectValue placeholder="On and off" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">On and off</SelectItem>
            <SelectItem value="active">On</SelectItem>
            <SelectItem value="inactive">Off</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {renderList()}

      {isPicking && (
        <Suspense fallback={null}>
          <TemplatePicker onClose={() => setIsPicking(false)} />
        </Suspense>
      )}

      <AlertDialog
        open={!!pendingDelete}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &ldquo;{pendingDelete?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete?.isActive
                ? 'This workflow is active. Deleting it stops it for everybody in it and removes its history. '
                : 'Its steps and history are removed. '}
              This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={confirmDelete}
            >
              Delete workflow
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default WorkflowsListPage;
