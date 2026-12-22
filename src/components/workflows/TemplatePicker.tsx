/** "Start from a template" (US-706). Choosing one makes a copy that is off. */
import { useNavigate } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useWorkflowTemplates, type WorkflowTemplate } from '@/hooks/useWorkflowTemplates';
import { useReturnFocus } from '@/hooks/useReturnFocus';
import { toastSaveError } from '@/lib/planLimitToast';

export default function TemplatePicker({ onClose }: { onClose: () => void }) {
  const returnFocus = useReturnFocus();
  const navigate = useNavigate();
  const { templates, isLoading, isError, refetch, start } = useWorkflowTemplates();

  const choose = async (template: WorkflowTemplate) => {
    try {
      navigate(`/dashboard/workflows/${await start.mutateAsync(template)}`);
    } catch (error) {
      toastSaveError(error, 'The workflow was not created. Check your connection and try again.');
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent onCloseAutoFocus={returnFocus}>
        <DialogHeader>
          <DialogTitle>Start from a template</DialogTitle>
          <DialogDescription>
            You get your own copy, switched off, to read and change before anything is sent.
          </DialogDescription>
        </DialogHeader>
        {isError ? (
          <SectionLoadError message="The templates did not load." onRetry={() => void refetch()} />
        ) : isLoading || !templates ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : templates.length === 0 ? (
          <p className="text-sm text-foreground">
            There are no templates right now. You can still make a workflow of your own.
          </p>
        ) : (
          <ul className="divide-y border-y">
            {templates.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  disabled={start.isPending}
                  onClick={() => void choose(t)}
                  className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-sm py-3 text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  <span>
                    <span className="block font-medium">{t.name}</span>
                    <span className="mt-0.5 block text-sm text-muted-foreground">
                      {t.description}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
