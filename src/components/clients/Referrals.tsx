/** Who sent a client, and who they sent, on the client's page (US-724). */
import { Link } from 'react-router-dom';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { contactName, useContacts, type Contact } from '@/hooks/useContacts';
import { useReferredClients } from '@/hooks/useReferrals';

const linkClass =
  'inline-flex min-h-[44px] items-center text-sm font-medium text-primary underline-offset-4 hover:underline sm:min-h-0';
const clientPath = (id: string) => `/dashboard/clients?client=${encodeURIComponent(id)}`;

/** The client who referred them, and whatever else the agent had written. */
export function ReferredBy({
  contact,
}: {
  contact: Pick<Contact, 'referred_by' | 'referred_by_contact_id'>;
}) {
  const { contacts } = useContacts();
  const { referred_by: text, referred_by_contact_id: id } = contact;
  if (!id) return <>{text || '—'}</>;
  const referrer = contacts?.find((c) => c.id === id);
  const name = referrer ? contactName(referrer) : 'One of your clients';
  const saysMore = text && text.trim().toLowerCase() !== name.toLowerCase();
  return (
    <>
      <Link to={clientPath(id)} className={linkClass}>
        {name}
      </Link>
      {saysMore && <span className="block">{text}</span>}
    </>
  );
}

/** Nothing at all for a client who has referred nobody. */
export function ReferredClients({ contactId }: { contactId: string }) {
  const { data: referred = [], isError, refetch } = useReferredClients(contactId);
  if (isError) {
    return (
      <SectionLoadError
        message="The clients they referred did not load."
        onRetry={() => void refetch()}
        retryLabel="Retry loading referrals"
      />
    );
  }
  if (referred.length === 0) return null;
  return (
    <section aria-labelledby="referred-heading" className="space-y-1">
      <h3 id="referred-heading" className="text-sm font-semibold text-foreground">
        Referred {referred.length} {referred.length === 1 ? 'client' : 'clients'}
      </h3>
      <ul className="flex flex-wrap gap-x-4 sm:gap-y-1">
        {referred.map((c) => (
          <li key={c.id}>
            <Link to={clientPath(c.id)} className={linkClass}>
              {contactName(c)}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
