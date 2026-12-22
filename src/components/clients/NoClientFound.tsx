/**
 * Why a search by email or phone shows nobody (US-722). Apart from the page
 * because few searches end here.
 */
import { Button } from '@/components/ui/button';
import type { ContactLookup } from '@/hooks/useContactLookup';
import { usePlanUsage } from '@/hooks/usePlanUsage';

const WHOLE = {
  email: 'the whole email address',
  phone: 'the whole phone number, with the area code',
};
const NOUN = { email: 'email', phone: 'phone number' };

/** What to say when the list is empty. */
function lookupMessage(
  { kind, status }: Pick<ContactLookup, 'kind' | 'status'>,
  { someLocked }: { someLocked: boolean }
): string {
  if (!kind) return 'No clients match.';
  switch (status) {
    case 'idle':
      return 'No clients match.';
    case 'partial':
      return `Nothing matches so far. To find someone by ${NOUN[kind]}, type ${WHOLE[kind]}.`;
    case 'checking':
      return `Looking for that ${NOUN[kind]}…`;
    case 'found':
      return `A client has that ${NOUN[kind]}, but your filters hide them.`;
    case 'failed':
      return `We could not look up that ${NOUN[kind]} just now.`;
    case 'unfinished':
      return `Not found yet. Some of your clients have not been checked for that ${NOUN[kind]}.`;
    case 'none':
      return [
        `No client found with that ${NOUN[kind]}. It has to be ${WHOLE[kind]}.`,
        someLocked && 'Clients whose email and phone are locked cannot be found this way.',
      ]
        .filter(Boolean)
        .join(' ');
  }
}

export default function NoClientFound({ lookup }: { lookup: ContactLookup }) {
  const leads = usePlanUsage().status('leads_per_month');
  const someLocked = leads.limit >= 0 && leads.used > leads.limit;
  return (
    <>
      <p role="status" className="mx-auto max-w-prose text-foreground">
        {lookupMessage(lookup, { someLocked })}
      </p>
      {lookup.retry && (
        <Button variant="outline" className="mr-2 mt-3" onClick={lookup.retry}>
          Try again
        </Button>
      )}
    </>
  );
}
