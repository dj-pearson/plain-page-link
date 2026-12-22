/**
 * What an agent reads before a workflow is switched on (US-706): every message
 * as a client would get it, when it goes, and what still has to be set up.
 */
import { Link } from 'react-router-dom';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { usePostalAddress } from '@/hooks/useClientEmail';
import { usePlanUsage } from '@/hooks/usePlanUsage';
import { useProfile } from '@/hooks/useProfile';
import { useReturnFocus } from '@/hooks/useReturnFocus';
import { describeStep, previewText, schedule, type WorkflowDraft } from '@/lib/workflowDraft';
import { describeTrigger } from '@/lib/workflowTrigger';

interface Setup {
  text: string;
  to: string;
  link: string;
  /** Switching on would achieve nothing until this is done. */
  blocks: boolean;
}

export default function SwitchOnReview({
  draft,
  isBusy,
  onConfirm,
  onClose,
}: {
  draft: WorkflowDraft;
  isBusy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const returnFocus = useReturnFocus();
  const address = usePostalAddress();
  const plan = usePlanUsage();
  const { profile, isLoading, isError, refetch } = useProfile();

  const steps = schedule(draft.steps);
  const sends = steps.some(({ step }) => step.subtype === 'send_email');
  const addsTasks = steps.some(({ step }) => step.subtype !== 'send_email');
  const fromDeal = draft.trigger.subtype === 'deal_stage_changed';
  const checking = isLoading || plan.isLoading || address.isLoading;
  const failed = isError || plan.isError || address.isError || (!checking && !plan.plan);
  const known = !checking && !failed;

  const setup: Setup[] = [];
  if (known) {
    if (!plan.canAdd('workflows')) {
      setup.push({
        text:
          plan.status('workflows').limit === 0
            ? 'Your plan does not include workflows.'
            : 'You already have as many workflows on as your plan allows. Switch one off first, or upgrade.',
        to: '/dashboard/subscription',
        link: 'See plans',
        blocks: true,
      });
    }
    if (sends) {
      const emails = plan.status('emails_per_month');
      if (emails.limit === 0) {
        setup.push({
          text: 'Your plan does not include email to clients.',
          to: '/dashboard/subscription',
          link: 'See plans',
          blocks: true,
        });
      } else if (!emails.canAdd) {
        setup.push({
          text: 'You have used all your client emails for this month. Until it turns, an email that comes due stops that person’s run.',
          to: '/dashboard/subscription',
          link: 'See plans',
          blocks: false,
        });
      }
      if (!address.address) {
        setup.push({
          text: 'Add your postal address. US law requires one in every marketing email, so nothing is sent without it.',
          to: '/dashboard/settings',
          link: 'Add it in Settings',
          blocks: true,
        });
      }
      if (!profile?.full_name?.trim()) {
        setup.push({
          text: `Your profile has no name, so emails are signed “${profile?.username ?? 'your username'}”.`,
          to: '/dashboard/profile',
          link: 'Add your name',
          blocks: false,
        });
      }
      if (!profile?.timezone) {
        setup.push({
          text: 'Your time zone is not set, so emails go out only in the afternoon, Eastern time.',
          to: '/dashboard/settings',
          link: 'Set it in Settings',
          blocks: false,
        });
      }
    }
  }
  const agentName = profile?.full_name?.trim() || profile?.username;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl" onCloseAutoFocus={returnFocus}>
        <DialogHeader>
          <DialogTitle>Before you switch this on</DialogTitle>
          <DialogDescription>
            {describeTrigger(draft.trigger)}, the steps below run on their own. Nobody you already
            have is added.
          </DialogDescription>
        </DialogHeader>

        {failed && (
          <SectionLoadError
            message="Your setup could not be checked."
            onRetry={() => {
              void refetch();
              void plan.refetch();
              void address.refetch();
            }}
          />
        )}
        {setup.length > 0 && (
          <section aria-labelledby="setup-heading">
            <h3 id="setup-heading" className="text-base font-medium">
              {setup.some((s) => s.blocks) ? 'Set this up first' : 'Worth knowing'}
            </h3>
            <ul className="mt-1 divide-y border-y">
              {setup.map((s) => (
                <li key={s.text} className="py-2 text-sm">
                  <p>{s.text}</p>
                  <Link
                    to={s.to}
                    className="inline-flex min-h-[44px] items-center font-medium underline"
                  >
                    {s.link}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="sent-heading">
          <h3 id="sent-heading" className="text-base font-medium">
            What happens, and when
          </h3>
          <ol className="mt-1 divide-y border-y">
            {steps.map(({ step, when }) => (
              <li key={step.id} className="py-3 text-sm">
                <p className="text-muted-foreground">{when}</p>
                {step.subtype === 'send_email' ? (
                  <>
                    <p className="mt-1 break-words font-medium">
                      Email: {previewText(step.config.subject, agentName)}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap break-words">
                      {previewText(step.config.body, agentName)}
                    </p>
                  </>
                ) : (
                  <p className="mt-1 break-words font-medium">
                    {previewText(describeStep(step), agentName)}
                  </p>
                )}
              </li>
            ))}
          </ol>
          <div className="mt-3 space-y-2 text-sm text-muted-foreground">
            {sends && (
              <>
                <p>
                  Sam and 12 Oak Street stand in for the client’s own details. Each email also
                  carries your postal address and an unsubscribe link.
                </p>
                <p>
                  Only people who agreed to marketing email from you are emailed. For anyone else
                  the workflow stops at the first email and says why. It does not stop when somebody
                  replies, so stop it for them yourself.
                </p>
              </>
            )}
            {fromDeal && addsTasks && (
              <p>
                Tasks and lead changes need a lead. They are skipped for a client you added by hand.
              </p>
            )}
            <p>Steps run about once an hour, so times are close, not exact.</p>
          </div>
        </section>

        <DialogFooter className="gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={onClose}>
            Not yet
          </Button>
          <Button
            className="min-h-[44px]"
            disabled={!known || isBusy || setup.some((s) => s.blocks)}
            onClick={onConfirm}
          >
            {isBusy ? 'Switching on…' : checking ? 'Checking your setup…' : 'Switch on'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
