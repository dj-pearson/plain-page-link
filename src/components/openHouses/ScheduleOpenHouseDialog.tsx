/**
 * Schedule an open house from the listing it is at (US-720). The same form as
 * the Open Houses page, with the listing chosen, behind the same plan check.
 */
import { lazy, Suspense } from 'react';
import { usePlanUsage } from '@/hooks/usePlanUsage';
import { OpenHouseFormDialog } from './OpenHouseFormDialog';

const UpgradeModal = lazy(() =>
  import('@/components/UpgradeModal').then((m) => ({ default: m.UpgradeModal }))
);

interface ScheduleOpenHouseDialogProps {
  listingId: string;
  onClose(): void;
}

export default function ScheduleOpenHouseDialog({
  listingId,
  onClose,
}: ScheduleOpenHouseDialogProps) {
  const { status, planName } = usePlanUsage();
  const onOpenChange = (open: boolean) => !open && onClose();
  if (status('open_houses_per_month').level === 'locked') {
    return (
      <Suspense fallback={null}>
        <UpgradeModal
          open
          onOpenChange={onOpenChange}
          feature="open_houses_per_month"
          currentPlan={planName}
        />
      </Suspense>
    );
  }
  return <OpenHouseFormDialog open onOpenChange={onOpenChange} defaultListingId={listingId} />;
}
