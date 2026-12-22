/**
 * A deal the plan would not let through because of its listing: what the limit
 * is, which plan lifts it, and the way on that leaves the listing alone.
 */
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { usePlanUsage } from '@/hooks/usePlanUsage';
import { dealErrorMessage } from '@/hooks/useCloseDeal';
import { UPGRADE_PATH, planLimitKeyFromError, upgradePitch } from '@/lib/planLimits';

interface PlanRefusalProps {
  error: unknown;
  /** "The deal was not closed." */
  nothingChanged: string;
  alternative: string;
  isPending: boolean;
  onAlternative(): void;
}

export function PlanRefusal(props: PlanRefusalProps) {
  const { plan } = usePlanUsage();
  const key = planLimitKeyFromError(props.error);
  return (
    <div role="alert" className="space-y-3 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
      <p>
        {props.nothingChanged} {dealErrorMessage(props.error, 'Your plan limit has been reached.')}{' '}
        {key && plan && upgradePitch(key, plan.plan_name)}{' '}
        <Link to={UPGRADE_PATH} className="font-medium underline">
          See plans
        </Link>
      </p>
      <Button
        type="button"
        variant="outline"
        className="h-auto min-h-[44px] whitespace-normal text-left"
        disabled={props.isPending}
        onClick={props.onAlternative}
      >
        {props.alternative}
      </Button>
    </div>
  );
}
