/**
 * One visitor's sign-in at an open house, and sending it.
 */
import type { FormConsent } from '../../supabase/functions/_shared/email-consent';
import type { SpamSignals } from '@/hooks/useSpamGuard';
import { callEdgeFunction } from '@/lib/edgeFunctions';
import { getLeadAttribution } from '@/lib/attribution';

export interface OpenHouseSignIn {
  agentId: string;
  openHouseId: string;
  name: string;
  email?: string;
  phone?: string;
  /** Already working with a buyer's agent. */
  hasAgent?: boolean;
  preapproved?: boolean;
  timeline?: string;
  /** How they heard about it. */
  heardFrom?: string;
  message?: string;
  /** useSpamGuard().signals() (US-220). */
  spam?: SpamSignals;
  /** The marketing email box, when it was ticked (US-703). */
  emailConsent?: FormConsent;
}

/**
 * How long to wait for an answer. On a weak signal a request can hang for
 * minutes with the next visitor waiting; giving up is safe, because the
 * sign-in is then held and sent again under the same id (US-719).
 */
const SEND_TIMEOUT_MS = 15_000;

/**
 * Sends one kiosk sign-in through submit-lead. Throws with a readable message.
 *
 * `submissionId` names this sign-in, so sending it twice stores it once, and
 * `heldMs` is how long it waited on the device for a connection.
 */
export async function submitOpenHouseSignIn(
  signIn: OpenHouseSignIn,
  attempt: { submissionId: string; heldMs?: number }
): Promise<void> {
  const formData: Record<string, unknown> = {};
  if (signIn.hasAgent !== undefined) formData.hasAgent = signIn.hasAgent;
  if (signIn.heardFrom) formData.heardFrom = signIn.heardFrom;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    await callEdgeFunction('submit-lead', {
      signal: controller.signal,
      body: {
        user_id: signIn.agentId,
        lead_type: 'open_house',
        open_house_id: signIn.openHouseId,
        name: signIn.name,
        email: signIn.email,
        phone: signIn.phone || undefined,
        message: signIn.message || undefined,
        preapproved: signIn.preapproved,
        timeline: signIn.timeline || undefined,
        source: 'open_house',
        ...getLeadAttribution(),
        device: 'open_house_kiosk',
        form_data: Object.keys(formData).length > 0 ? formData : undefined,
        email_consent: signIn.emailConsent,
        ...signIn.spam,
        submission_id: attempt.submissionId,
        held_ms: attempt.heldMs || undefined,
      },
      auth: false,
    });
  } finally {
    clearTimeout(timeout);
  }
}
