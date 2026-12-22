/**
 * How often to be reminded about each kind of client when the client has no
 * number of their own (US-717). The database works out the dates
 * (contacts_set_next_touch); this only describes them.
 */
import type { ContactRelationship } from '@/hooks/useContacts';
import { TOUCH_FREQUENCIES } from '@/lib/keyDates';

/** Days between reminders; null is never. */
export type TouchDefaults = Record<ContactRelationship, number | null>;

/** suggested_touch_days() in migration 20261223000717; a test holds the two together. */
export const SUGGESTED_TOUCH_DAYS: TouchDefaults = {
  active_buyer: 7,
  active_seller: 7,
  past_client: 90,
  sphere: 60,
  prospect: 30,
  referral_partner: 60,
  vendor: null,
};

/** "every 2 months", "weekly", "never". */
export function touchFrequencyLabel(days: number | null): string {
  if (days === null) return 'never';
  const known = TOUCH_FREQUENCIES.find((f) => f.value === days);
  return known ? known.label.toLowerCase() : `every ${days} days`;
}
