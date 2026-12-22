/**
 * Whether the public forms and the open house kiosk ask a visitor to agree to
 * marketing email (US-703). Off by owner decision (2026-12-22) until a lawyer
 * has approved the words in supabase/functions/_shared/email-consent.ts.
 *
 * To turn it on: if the words changed, add them there as a new version, then
 * set this to true. Agreement already recorded is kept, and an agent can still
 * record one given to them in person.
 */
export const ASK_VISITORS_FOR_EMAIL_CONSENT: boolean = false;
