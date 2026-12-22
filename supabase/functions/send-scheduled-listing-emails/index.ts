/**
 * Supabase Edge Function: Send Scheduled Listing Emails
 * Cron job that sends emails 2-7 of the nurture sequence
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { isServiceRoleRequest } from '../_shared/service-auth.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { getCorsHeaders, handleCorsPreFlight } from '../_shared/cors.ts';
import { getFunctionsUrl, getSiteUrl } from '../_shared/env.ts';
import {
  isSuppressed,
  unsubscribeFooterHtml,
  unsubscribeFooterText,
  unsubscribeHeaders,
  unsubscribeLinks,
  unsubscribeSecret,
} from '../_shared/marketing-unsubscribe.ts';
import { sendEmail, SUPPORT_EMAIL } from '../_shared/email.ts';
import { safeHtmlText } from '../_shared/public-email.ts';
import { maskEmail } from '../_shared/log-redaction.ts';
import { LISTING_DRIP_DAY, LISTING_UNSUBSCRIBE_REASON } from '../_shared/listing-drip.ts';
import { listingDripEmail, listingEmailText } from '../_shared/listing-drip-emails.ts';
import { isFinalDripEmail, isPastDripWindow, nextDueDripEmail } from '../_shared/drip-schedule.ts';

const SITE_URL = getSiteUrl();
const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

// The emails are in _shared/listing-drip-emails.ts.
//
// US-479: the subjects and send days now live in _shared/listing-drip.ts. This
// used to look the email up by the exact day count since capture,
// keyed a day later than the database's schedule and with nothing due on day 1
// or day 5. A day the job did not run, or a failed send, lost that email for
// good, and a second run on the same day sent it again. Each capture now gets
// the earliest due email it has not been sent (_shared/drip-schedule.ts).

serve(async (req) => {
  const origin = req.headers.get('origin');

  // CORS preflight
  if (req.method === 'OPTIONS') {
    return handleCorsPreFlight(origin);
  }

  try {
    const supabase = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!);

    // US-078: scheduled job. Only the scheduler, which calls with the
    // service-role key, should be able to drive a batch of email sends.
    if (!isServiceRoleRequest(req)) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // US-425: no marketing email without a working opt-out.
    const secret = unsubscribeSecret();
    if (!secret) {
      throw new Error('PII_ENCRYPTION_KEY is not set; refusing to send drip email without an unsubscribe link');
    }

    // Get pending emails from database function
    const { data: pendingEmails, error: queryError } = await supabase.rpc('get_pending_listing_emails');

    if (queryError) {
      throw new Error(`Database query error: ${queryError.message}`);
    }

    if (!pendingEmails || pendingEmails.length === 0) {
      return new Response(JSON.stringify({ message: 'No pending emails to send', sent: 0 }), {
        headers: { 'Content-Type': 'application/json', ...getCorsHeaders(origin) },
      });
    }

    let sentCount = 0;
    const errors = [];

    // Process each pending email
    for (const capture of pendingEmails) {
      const daysSinceCapture = Number(capture.days_since_capture) || 0;

      try {
        // get_pending_listing_emails() has no upper age bound, and no cron ever
        // called this function, so every historical capture still has unsent
        // rows. Past the drip window (dripLookbackDays, the same one the bio
        // sender queries) a capture is closed off instead of being sent a
        // nurture email months after sign-up, or retried on every run.
        if (isPastDripWindow(LISTING_DRIP_DAY, daysSinceCapture)) {
          const { error: closeError } = await supabase
            .from('listing_email_captures')
            .update({ email_sequence_completed: true })
            .eq('id', capture.id);
          if (closeError) throw new Error(`Could not close stale sequence: ${closeError.message}`);
          continue;
        }

        const { data: sentRows, error: sentError } = await supabase
          .from('listing_email_sequences')
          .select('sequence_number')
          .eq('email_capture_id', capture.id)
          .not('sent_at', 'is', null);
        if (sentError) throw new Error(`Could not read sent emails: ${sentError.message}`);

        const sequenceNumber = nextDueDripEmail(
          LISTING_DRIP_DAY,
          daysSinceCapture,
          (sentRows ?? []).map((r: { sequence_number: number }) => r.sequence_number)
        );
        if (sequenceNumber === undefined) continue;
        const email = listingDripEmail(sequenceNumber, {
          firstName: safeHtmlText(capture.first_name, 100), // visitor-written (US-219)
          siteUrl: SITE_URL,
        });
        if (!email) throw new Error(`There is no listing email ${sequenceNumber}`);

        // US-425: an address that opted out (from either tool) gets nothing
        // more, and its sequence is ended so it is not picked up again.
        if (await isSuppressed(supabase, String(capture.email), secret)) {
          await supabase
            .from('listing_email_captures')
            .update({ email_sequence_completed: true })
            .eq('id', capture.id);
          continue;
        }

        const unsubscribe = await unsubscribeLinks('listing', capture.id, secret, {
          siteUrl: SITE_URL,
          functionsUrl: getFunctionsUrl(),
        });

        const footer = unsubscribeFooterHtml(unsubscribe, LISTING_UNSUBSCRIBE_REASON);
        const sent = await sendEmail({
          to: capture.email,
          replyTo: SUPPORT_EMAIL,
          fromName: 'AgentBio',
          subject: email.subject,
          body: `${listingEmailText(email.html)}\n\n${unsubscribeFooterText(unsubscribe, LISTING_UNSUBSCRIBE_REASON)}`,
          html: `${email.html}<div style="max-width: 600px; margin: 0 auto; padding: 0 20px 20px;">${footer}</div>`,
          headers: unsubscribeHeaders(unsubscribe),
        });
        if (!sent.ok) throw new Error(sent.error ?? 'send failed');

        // Mark email as sent in database
        await supabase
          .from('listing_email_sequences')
          .update({
            sent_at: new Date().toISOString(),
          })
          .eq('email_capture_id', capture.id)
          .eq('sequence_number', sequenceNumber);

        // Update last_email_sent_at on capture
        await supabase
          .from('listing_email_captures')
          .update({
            last_email_sent_at: new Date().toISOString(),
          })
          .eq('id', capture.id);

        sentCount++;

        // If this was the last email, mark sequence as complete
        if (isFinalDripEmail(LISTING_DRIP_DAY, sequenceNumber)) {
          await supabase
            .from('listing_email_captures')
            .update({
              email_sequence_completed: true,
            })
            .eq('id', capture.id);
        }
      } catch (error) {
        console.error(`Error sending email to capture ${capture.id} (${maskEmail(capture.email)}):`, error);
        errors.push({ captureId: capture.id, error: error.message });
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        sent: sentCount,
        total: pendingEmails.length,
        errors: errors.length > 0 ? errors : undefined,
      }),
      {
        headers: { 'Content-Type': 'application/json', ...getCorsHeaders(origin) },
      }
    );
  } catch (error) {
    console.error('Error in scheduled email function:', error);

    return new Response(
      JSON.stringify({
        error: error.message || 'Failed to send scheduled emails',
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json', ...getCorsHeaders(origin) },
      }
    );
  }
});
