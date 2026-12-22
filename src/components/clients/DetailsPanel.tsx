/** How to reach a client, where they live and what the agent wrote down: the Details tab. */
import type { ReactNode } from 'react';
import { MarketingEmailConsent } from '@/components/clients/MarketingEmailConsent';
import type { Contact } from '@/hooks/useContacts';
import { formatDate } from '@/lib/dateFormat';
import { ReferredBy } from './Referrals';
import { TouchLink } from './TouchLink';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground">{children}</dd>
    </div>
  );
}

export function DetailsPanel({ contact }: { contact: Contact }) {
  const address = [
    contact.address,
    [contact.city, contact.state].filter(Boolean).join(', '),
    contact.zip_code,
  ]
    .filter(Boolean)
    .join(' ');
  const work = [contact.occupation, contact.employer].filter(Boolean).join(' at ');

  return (
    <div className="space-y-4">
      <dl className="grid gap-4 sm:grid-cols-2">
        <Fact label="Email">
          {contact.email ? (
            <TouchLink
              contact={contact}
              kind="email"
              className="break-all underline-offset-4 hover:underline"
            >
              {contact.email}
            </TouchLink>
          ) : (
            '—'
          )}
        </Fact>
        <Fact label="Phone">
          {contact.phone ? (
            <TouchLink contact={contact} kind="call" className="underline-offset-4 hover:underline">
              {contact.phone}
            </TouchLink>
          ) : (
            '—'
          )}
        </Fact>
        <Fact label="Prefers">
          {contact.preferred_contact
            ? ({ call: 'A call', text: 'A text', email: 'An email' }[contact.preferred_contact] ??
              contact.preferred_contact)
            : 'No preference'}
        </Fact>
        <Fact label="Address">{address || '—'}</Fact>
        <Fact label="Work">{work || '—'}</Fact>
        <Fact label="Referred by">
          <ReferredBy contact={contact} />
        </Fact>
        <Fact label="Source">{contact.source || '—'}</Fact>
        <Fact label="Client since">{formatDate(new Date(contact.created_at), 'MMM d, yyyy')}</Fact>
      </dl>

      {contact.notes && (
        <section aria-labelledby="contact-notes-heading" className="space-y-1">
          <h3 id="contact-notes-heading" className="text-sm font-semibold text-foreground">
            Notes
          </h3>
          <p className="max-w-prose whitespace-pre-wrap text-sm text-foreground">{contact.notes}</p>
        </section>
      )}

      {contact.email && <MarketingEmailConsent contactId={contact.id} />}
    </div>
  );
}
