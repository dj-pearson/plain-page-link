/**
 * Lead Submission Utilities
 *
 * US-069: this used to insert into `leads` directly, naming four columns that
 * do not exist (agent_id, type, data, referrer) and omitting both NOT NULL ones
 * (user_id, lead_type). Every submission from BuyerInquiryForm,
 * SellerInquiryForm and HomeValuationForm — the three forms reachable from the
 * public profile — was rejected by PostgREST, retried three times, and shown to
 * the visitor as a generic failure. tsc reported it the whole time
 * (TS2769 at the insert) but `npm run build` does not typecheck.
 *
 * The fix is not to rename the columns: a direct insert from the browser also
 * bypasses the rate limiting, validation and sanitisation in the `submit-lead`
 * edge function, and the `leads` RLS policy "Anyone can submit leads" is
 * WITH CHECK (true), so it would accept anything. Everything now goes through
 * that function, which is what ContactBlock.tsx already did.
 */

import { callEdgeFunction } from '@/lib/edgeFunctions';
import { getLeadAttribution } from '@/lib/attribution';
import { logger } from '@/lib/logger';
import type { FormConsent } from '../../supabase/functions/_shared/email-consent';
import type { SpamSignals } from '@/hooks/useSpamGuard';
import { getVisitorId, trackFormSubmit } from '@/lib/analyticsEvents';

/** Lead types accepted by the edge function's validateLeadData(). */
export type LeadType = 'buyer' | 'seller' | 'valuation' | 'contact';

export interface LeadSubmissionData {
  /** The agent receiving the lead. Maps to leads.user_id. */
  agentId: string;
  leadType: LeadType;
  name: string;
  /** An email or a phone is required (US-228); both is best. */
  email?: string;
  phone?: string;
  /**
   * Answers the form collected. Fields with a dedicated column are lifted out
   * below; the rest are persisted to leads.form_data.
   */
  data: Record<string, unknown>;
  /** The property the lead asked about, when the form was opened from one. */
  listingId?: string;
  source?: string;
  referrer?: string;
  /** From useSpamGuard().signals() — honeypot and time-to-submit (US-220). */
  spam?: SpamSignals;
  /** The marketing email box, when it was ticked (US-703). */
  emailConsent?: FormConsent;
}

export interface LeadSubmissionResponse {
  success: boolean;
  leadId?: string;
  /** Single-use, 30 minutes: lets step two add details to this lead (US-228). */
  updateToken?: string;
  error?: string;
}

/**
 * How one form answer maps onto `leads`.
 *
 * `transform` exists because the form's vocabulary and the column's type are
 * not always the same. `raw` names a key in form_data to keep the original
 * answer under, so narrowing a value for storage never loses what was asked.
 */
interface ColumnMapping {
  column: string;
  transform?: (value: unknown) => unknown;
  raw?: string;
}

/**
 * `preapproved` is a boolean column, but the buyer form asks a four-way
 * question: yes / in-process / not-yet / cash. The raw string used to be sent
 * straight through, so Postgres coerced 'yes' and raised 22P02 on the other
 * three — submit-lead rethrew and the buyer saw "Submission Failed". The leads
 * an agent most wants, the not-yet-approved ones, were exactly the ones lost
 * (US-096).
 *
 * A cash buyer needs no approval, so both 'yes' and 'cash' mean financing is
 * settled; anything else is false. The four-way answer itself is not thrown
 * away — it is kept in form_data.preApprovalStatus, where the agent can read
 * whether this is a cash offer or someone who needs a lender introduction.
 */
export const toPreapprovedBoolean = (value: unknown): boolean =>
  value === true || value === 'yes' || value === 'cash';

/** Form answers that have a real column on `leads`, and how they map to it. */
const DEDICATED_COLUMNS: Record<string, ColumnMapping> = {
  priceRange: { column: 'price_range' },
  timeline: { column: 'timeline' },
  address: { column: 'property_address' },
  preApproved: {
    column: 'preapproved',
    transform: toPreapprovedBoolean,
    raw: 'preApprovalStatus',
  },
  message: { column: 'message' },
};

/**
 * Split a form's answer bag into the columns `leads` actually has and the
 * remainder, which the edge function stores in leads.form_data.
 *
 * Exported for test: this is where a form's vocabulary meets the column types,
 * and it is where US-096 went wrong.
 */
export function splitFormData(data: Record<string, unknown>): {
  columns: Record<string, unknown>;
  formData: Record<string, unknown>;
} {
  const columns: Record<string, unknown> = {};
  const formData: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null || value === '') continue;
    const mapping = DEDICATED_COLUMNS[key];
    if (mapping) {
      columns[mapping.column] = mapping.transform ? mapping.transform(value) : value;
      if (mapping.raw) formData[mapping.raw] = value;
    } else {
      formData[key] = value;
    }
  }

  return { columns, formData };
}

/**
 * Submit a lead through the submit-lead edge function.
 *
 * No retry loop: the edge function is rate limited (5/min per IP), so retrying
 * a rejection just burns the visitor's budget. The previous implementation
 * retried three times on every failure, including validation failures it could
 * never recover from.
 */
export async function submitLead(leadData: LeadSubmissionData): Promise<LeadSubmissionResponse> {
  const { columns, formData } = splitFormData(leadData.data);

  try {
    // The function answers { success, data: { lead_id, update_token } } and
    // callEdgeFunction unwraps `data`. This read `leadId`, which the server has
    // never sent, so no caller ever got the id back (found in US-228).
    const result = await callEdgeFunction<{
      lead_id?: string | null;
      update_token?: string | null;
    }>('submit-lead', {
      body: {
        user_id: leadData.agentId,
        lead_type: leadData.leadType,
        name: leadData.name,
        email: leadData.email || undefined,
        phone: leadData.phone || undefined,
        listing_id: leadData.listingId,
        source: leadData.source ?? 'website',
        referrer_url:
          leadData.referrer ?? (typeof document !== 'undefined' ? document.referrer : undefined),
        // Which campaign this visit came from, and on what. submit-lead has
        // accepted, sanitised and written utm_source/utm_medium/utm_campaign
        // and device since it was written; no caller ever sent them, so every
        // lead in the table has four NULLs where its attribution belongs
        // (US-188).
        ...getLeadAttribution(),
        // The id this browser's listing_view events carry, so the lead detail
        // can show which homes the visitor opened before asking (US-531).
        visitor_id: getVisitorId() ?? undefined,
        ...columns,
        form_data: Object.keys(formData).length > 0 ? formData : undefined,
        email_consent: leadData.emailConsent,
        ...leadData.spam,
      },
      auth: false, // public capture — visitors are not signed in
    });

    return {
      success: true,
      leadId: result?.lead_id ?? undefined,
      updateToken: result?.update_token ?? undefined,
    };
  } catch (error) {
    logger.error('Lead submission failed', error as Error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to submit lead. Please try again later.',
    };
  }
}

/**
 * Step two of a lead form: add the optional answers to the lead step one
 * created (US-228). The token is the one submitLead returned.
 */
export async function enrichLead(
  leadId: string,
  updateToken: string,
  data: Record<string, unknown>
): Promise<LeadSubmissionResponse> {
  const { columns, formData } = splitFormData(data);
  try {
    await callEdgeFunction('submit-lead', {
      body: {
        action: 'enrich',
        lead_id: leadId,
        update_token: updateToken,
        ...columns,
        form_data: Object.keys(formData).length > 0 ? formData : undefined,
      },
      auth: false,
    });
    return { success: true, leadId };
  } catch (error) {
    logger.error('Lead enrichment failed', error as Error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Could not save those details.',
    };
  }
}

/**
 * Record a form submission for the agent's funnel (US-227).
 *
 * This sent the event to `window.analytics`, which nothing in the app defines,
 * and to the visitor's own localStorage — so no agent ever saw a submission
 * counted. Successful submissions now go to analytics_events as form_submit;
 * failures are the visitor's problem to retry, not a funnel stage.
 */
export function trackFormSubmission(
  agentId: string | undefined,
  formType: string,
  success: boolean
) {
  if (success) void trackFormSubmit(agentId, formType);
}
