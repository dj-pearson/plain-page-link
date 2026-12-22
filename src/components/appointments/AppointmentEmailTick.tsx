/**
 * The tick that emails the client this appointment (US-727). Off until ticked,
 * says who it goes to and what they get, and says why when it cannot be sent.
 */
import { useId } from 'react';
import { useAppointmentEmailCheck, type AppointmentPerson } from '@/hooks/useAppointmentEmail';

export function AppointmentEmailTick({
  person,
  name,
  isOver,
  isCancelling = false,
  checked,
  onChange,
}: {
  person: AppointmentPerson;
  name: string;
  isOver: boolean;
  isCancelling?: boolean;
  checked: boolean;
  onChange(checked: boolean): void;
}) {
  const id = useId();
  const { isChecking, isAllowed, refusal } = useAppointmentEmailCheck(isOver ? null : person);
  const canSend = isAllowed && !isOver;
  const note = isOver
    ? 'This time has passed, so there is nothing to tell them.'
    : isChecking
      ? 'Checking whether they can be emailed…'
      : (refusal ??
        (isCancelling
          ? 'They are told it is off, with a file that takes it off their calendar.'
          : 'They get what it is, the time and the place, with a file for their calendar. Your private notes are not included.'));

  return (
    <div className="space-y-1">
      <label
        htmlFor={id}
        className={`flex min-h-[44px] items-center gap-3 text-sm font-medium ${canSend ? 'text-foreground' : 'text-muted-foreground'}`}
      >
        <input
          id={id}
          type="checkbox"
          className="h-5 w-5 shrink-0"
          checked={checked && canSend}
          disabled={!canSend}
          aria-describedby={`${id}-note`}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="min-w-0 break-words">
          {isCancelling ? `Tell ${name} by email` : `Email ${name} the details`}
        </span>
      </label>
      <p id={`${id}-note`} aria-live="polite" className="mb-0 text-sm text-muted-foreground">
        {note}
      </p>
    </div>
  );
}
