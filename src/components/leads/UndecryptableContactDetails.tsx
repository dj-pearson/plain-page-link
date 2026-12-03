/**
 * US-707: what an agent sees when a lead's (or client's) stored email or phone
 * would not decrypt: a corrupt value, or one under a retired key. pii-crypto
 * returns null for it rather than the ciphertext, and this says so instead of
 * leaving the field silently blank. A plain paragraph, not a live region: it
 * is static text, and lists render one per row.
 */
import { AlertTriangle } from 'lucide-react';
import { cn } from '@/lib/utils';

export type UndecryptableField = 'email' | 'phone';

interface UndecryptableContactDetailsProps {
  fields: readonly UndecryptableField[] | undefined;
  className?: string;
}

function describe(fields: readonly UndecryptableField[]): string {
  if (fields.includes('email') && fields.includes('phone')) return 'email and phone';
  return fields.includes('email') ? 'email' : 'phone number';
}

export function UndecryptableContactDetails({
  fields,
  className,
}: UndecryptableContactDetailsProps) {
  if (!fields?.length) return null;
  return (
    <p className={cn('flex items-start gap-1.5 text-sm text-foreground', className)}>
      <AlertTriangle
        className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-amber-700"
        aria-hidden="true"
      />
      <span>
        The stored {describe(fields)} could not be decrypted. It has not been changed; contact
        support if this keeps happening.
      </span>
    </p>
  );
}
