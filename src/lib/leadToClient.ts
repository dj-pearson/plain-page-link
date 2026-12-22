/**
 * How a lead's details become a sphere contact's. Pure, so the mapping is
 * tested apart from the button that uses it.
 */
import type { ContactInput, ContactRelationship } from '@/hooks/useContacts';
import { leadAddressLabel } from '@/lib/leadAddressLabel';
import { describeLeadAnswers } from '@/lib/leadFormSchema';
import type { Lead } from '@/types/lead';

/** What the lead's form says about where they are, as a sphere relationship. */
export function relationshipForLead(leadType: string): ContactRelationship {
  switch (leadType) {
    case 'buyer':
    case 'open_house':
      return 'active_buyer';
    case 'seller':
    case 'valuation':
      return 'active_seller';
    default:
      return 'prospect';
  }
}

/** "Mary Ann Smith" → first "Mary Ann", last "Smith". One word is a first name. */
export function splitName(full: string): { first_name: string; last_name: string | null } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { first_name: parts[0] ?? full.trim(), last_name: null };
  return { first_name: parts.slice(0, -1).join(' '), last_name: parts[parts.length - 1] };
}

/**
 * The client a lead becomes (US-621). Their own home goes in the address; a
 * property they only asked about is not where they live, so it goes in the
 * notes, under the message and above what they told the form (price range,
 * timeline and the rest). If the agent has already been in touch, the
 * stay-in-touch clock starts from then rather than from never.
 */
export function clientFromLead(lead: Lead): ContactInput {
  const property = lead.property_address?.trim() || null;
  const isTheirHome = leadAddressLabel(lead) === 'Their property';
  const details = [
    ...(property && !isTheirHome ? [`Asked about: ${property}`] : []),
    ...describeLeadAnswers(lead).map(({ label, value }) => `${label}: ${value}`),
  ];
  return {
    ...splitName(lead.name),
    email: lead.email,
    phone: lead.phone,
    relationship: relationshipForLead(lead.lead_type),
    source: lead.source ?? 'lead',
    lead_id: lead.id,
    address: isTheirHome ? property : null,
    notes: [lead.message?.trim(), details.join('\n')].filter(Boolean).join('\n\n') || null,
    last_contacted_at: lead.contacted_at ?? null,
  };
}
