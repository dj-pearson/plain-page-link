/** A client's phone number or email address, as a link that logs the touch (US-716). */
import type { AnchorHTMLAttributes } from 'react';
import { useLogClientTouch, type TouchKind } from '@/hooks/useLogClientTouch';
import type { Contact } from '@/hooks/useContacts';

const SCHEME: Record<TouchKind, string> = { call: 'tel', text: 'sms', email: 'mailto' };

interface TouchLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'onClick'> {
  contact: Contact;
  kind: TouchKind;
}

export function TouchLink({ contact, kind, children, ...props }: TouchLinkProps) {
  const logTouch = useLogClientTouch(contact);
  const to = kind === 'email' ? contact.email : contact.phone;
  return (
    <a {...props} href={`${SCHEME[kind]}:${to}`} onClick={() => void logTouch(kind)}>
      {children}
    </a>
  );
}
