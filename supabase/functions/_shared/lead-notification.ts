/**
 * What notify-lead puts in the agent's new-lead email beyond name and contact
 * details (US-409): the listing the visitor asked about, a seller's or
 * valuation's own address, every answer the form collected, and a link that
 * opens this lead rather than the list.
 *
 * Pure, so it is testable without Deno; notify-lead does the reads.
 */
import { describeLeadAnswers, type LeadAnswer, type LeadAnswerSource } from './leadFormSchema.ts';

export interface NotifiableLead {
  id: string;
  lead_type?: string | null;
  listing_id?: string | null;
  property_address?: string | null;
  price_range?: string | null;
  timeline?: string | null;
  preapproved?: boolean | null;
  form_data?: LeadAnswerSource['form_data'];
}

export interface NotifiableListing {
  address?: string | null;
  city?: string | null;
}

export interface LeadNotificationDetails {
  listingAddress?: string;
  propertyAddress?: string;
  answers: LeadAnswer[];
  dashboardUrl: string;
}

const clean = (value: string | null | undefined): string | undefined => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed ? trimmed : undefined;
};

export function buildLeadNotificationDetails(
  lead: NotifiableLead,
  listing: NotifiableListing | null,
  siteUrl: string
): LeadNotificationDetails {
  const address = clean(listing?.address);
  // A listing deleted since (or unreadable) falls back to the address the form
  // sent with it, as LeadListingCard does on the lead detail.
  const listingAddress = address
    ? [address, clean(listing?.city)].filter(Boolean).join(', ')
    : lead.listing_id
      ? clean(lead.property_address)
      : undefined;

  // The modal shows property_address as "Their property" only when the lead is
  // not about a listing (a buyer's fallback copy of the listing address is not
  // their home). Same rule here.
  const propertyAddress = lead.listing_id ? undefined : clean(lead.property_address);

  const answers = describeLeadAnswers({
    lead_type: lead.lead_type ?? 'contact',
    price_range: lead.price_range ?? null,
    timeline: lead.timeline ?? null,
    preapproved: lead.preapproved ?? null,
    form_data: lead.form_data ?? null,
  });

  return {
    listingAddress,
    propertyAddress,
    answers,
    dashboardUrl: `${siteUrl}/dashboard/leads?lead=${encodeURIComponent(lead.id)}`,
  };
}

/**
 * The second email about a lead (US-418): only what step two of the form
 * added, picked from the lead as it is stored now. `added` comes from
 * addedAnswers(). Null when none of it is anything to show.
 */
export function buildLeadUpdateDetails(
  lead: NotifiableLead & { message?: string | null },
  added: readonly string[]
): { answers: LeadAnswer[]; message?: string } | null {
  const answers = buildLeadNotificationDetails(lead, null, '').answers.filter((a) => added.includes(a.key));
  const address = clean(lead.property_address);
  if (address && added.includes('property_address')) {
    answers.push({ key: 'property_address', label: 'Property address', value: address });
  }
  const message = added.includes('message') ? clean(lead.message) : undefined;
  return answers.length > 0 || message ? { answers, message } : null;
}

/**
 * The timeline row that records the update email, and is also the claim on it:
 * one id per lead, taken before sending, so a lead gets at most one however
 * often step two arrives. No column or table of its own, so it holds on a
 * database that is behind the code.
 */
export async function leadUpdateClaimId(leadId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`lead-update-email:v1:${leadId}`));
  const bytes = new Uint8Array(digest).slice(0, 16);
  // Marked as a version 8 (custom) UUID.
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
