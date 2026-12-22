import { ASK_VISITORS_FOR_EMAIL_CONSENT } from '@/config/email-consent';
import { cn } from '@/lib/utils';
import { formConsentWording } from '../../../supabase/functions/_shared/email-consent';

interface EmailConsentFieldProps {
  id: string;
  /** Named in the wording. Without a name there is nobody to agree to, so nothing shows. */
  agentName: string | null | undefined;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}

/**
 * "May this agent send me marketing email?" on a public form (US-703).
 *
 * Starts unticked and is never required: a box ticked for the visitor, or one
 * they must tick to be answered, is not agreement. The label is the exact text
 * that is stored, so it comes from email-consent.ts and is not reworded here.
 * Shows only while config/email-consent.ts says to ask.
 */
export function EmailConsentField({
  id,
  agentName,
  checked,
  onChange,
  disabled,
  className,
}: EmailConsentFieldProps) {
  const wording = ASK_VISITORS_FOR_EMAIL_CONSENT ? formConsentWording(agentName) : null;
  if (!wording) return null;
  return (
    <label
      htmlFor={id}
      className={cn(
        'flex min-h-[44px] cursor-pointer items-start gap-3 py-2 text-sm leading-relaxed',
        className
      )}
    >
      <input
        id={id}
        type="checkbox"
        className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{wording} (Optional)</span>
    </label>
  );
}
