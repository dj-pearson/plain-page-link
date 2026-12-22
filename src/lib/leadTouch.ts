/**
 * Whether a lead_activities row is the agent being in touch with the person.
 * lead_activity_is_touch() in the database (20261223000716) is the same rule,
 * and a test holds the two together: notify-lead records the "new lead" email
 * it sends the agent as an email on the lead, and that is not contact.
 */
export const LEAD_TOUCH_TYPES = ['call', 'sms', 'email', 'meeting'] as const;

export const NOT_A_TOUCH_SOURCE = 'notify-lead';

/** `source` is the row's metadata->>source. */
export function isLeadTouch(activityType: string, source: string | null | undefined): boolean {
  return (
    (LEAD_TOUCH_TYPES as readonly string[]).includes(activityType) && source !== NOT_A_TOUCH_SOURCE
  );
}
