/**
 * Tells the agent, back in the dashboard on the tablet that ran the kiosk, that
 * open house sign-ins are still on this device (US-719). Showing it is also
 * what sends them. A count only: the tablet is shared.
 */
import { useHeldSignIns } from '@/hooks/useHeldSignIns';
import { HELD_SIGN_IN_MAX_HOURS } from '../../../supabase/functions/_shared/open-house-sign-in';

const signIns = (n: number) => (n === 1 ? '1 open house sign-in' : `${n} open house sign-ins`);

export default function HeldSignInsNotice() {
  const { waiting, lost, clearLost } = useHeldSignIns();
  if (waiting === 0 && lost === 0) return null;
  return (
    <div
      role="status"
      className="mb-4 space-y-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
    >
      {waiting > 0 && (
        <p className="mb-0 max-w-prose">
          <span className="font-semibold">
            {signIns(waiting)} {waiting === 1 ? 'is' : 'are'} waiting to be sent from this device.
          </span>{' '}
          Keep AgentBio open here with an internet connection and they will appear in your Leads.
          After {HELD_SIGN_IN_MAX_HOURS / 24} days they are removed from the device.
        </p>
      )}
      {lost > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <p className="mb-0 max-w-prose">
            {signIns(lost)} could not be sent, and {lost === 1 ? 'has' : 'have'} been removed from
            this device. The open house was cancelled or deleted, or there was no connection for{' '}
            {HELD_SIGN_IN_MAX_HOURS / 24} days.
          </p>
          <button
            type="button"
            onClick={clearLost}
            className="min-h-[44px] font-semibold underline underline-offset-4"
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}
