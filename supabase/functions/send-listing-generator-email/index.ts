/**
 * Supabase Edge Function: Send Listing Generator Email
 * Sends immediate welcome email with all 3 listing description styles
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { checkRateLimitDb, RATE_LIMITS, type RateLimitConfig } from '../_shared/rate-limiter.ts';
import { getClientIP } from '../_shared/client-ip.ts';
import { sendEmail, SUPPORT_EMAIL } from '../_shared/email.ts';
import { safeHtmlText, safeNumber, stripLinks } from '../_shared/public-email.ts';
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
import { DRIPS } from '../_shared/free-tool-drip.ts';
import { LISTING_UNSUBSCRIBE_REASON } from '../_shared/listing-drip.ts';
import { listingEmailText, listingWelcomeEmail } from '../_shared/listing-drip-emails.ts';

import { HttpError, errorStatus } from '../_shared/http-error.ts';
const SITE_URL = getSiteUrl();
const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

// US-219: one send per capture, to the address stored on it, while it is fresh.
const CAPTURE_TTL_MINUTES = 15;
// However many captures name an address, it gets at most this many a day.
const PER_RECIPIENT_LIMIT: RateLimitConfig = { maxRequests: 3, windowSeconds: 86400, failClosed: true };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

serve(async (req) => {
  const origin = req.headers.get('origin');

  // CORS preflight
  if (req.method === 'OPTIONS') {
    return handleCorsPreFlight(origin);
  }

  const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...getCorsHeaders(origin), ...extra },
    });

  try {
    // US-219: the recipient and every line of content used to come from this
    // body — an open relay for arbitrary HTML from agentbio.net. Only the id of
    // the capture the page just stored is accepted now.
    const { captureId } = await req.json();
    if (typeof captureId !== 'string' || !UUID_RE.test(captureId)) {
      throw new HttpError('captureId is required', 400, 'REQUEST_VALIDATION_FAILED');
    }

    const supabase = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!);

    // US-425: no marketing email without a working opt-out.
    const secret = unsubscribeSecret();
    if (!secret) {
      console.error('[send-listing-generator-email] PII_ENCRYPTION_KEY is not set; refusing to send without an unsubscribe link');
      return json(503, { error: 'Email is temporarily unavailable.' });
    }

    const rateLimitResult = await checkRateLimitDb(
      supabase,
      getClientIP(req),
      'send-listing-generator-email',
      RATE_LIMITS.submission
    );
    if (!rateLimitResult.allowed) {
      return json(
        429,
        { error: 'Too many requests. Please try again shortly.' },
        { 'Retry-After': String(rateLimitResult.retryAfterSeconds) }
      );
    }

    // Claim the capture: unsent and recent. Atomic, so a replayed request sends
    // nothing.
    const { data: capture, error: claimError } = await supabase
      .from('listing_email_captures')
      .update({ last_email_sent_at: new Date().toISOString(), email_sequence_started: true })
      .eq('id', captureId)
      .is('last_email_sent_at', null)
      .gte('created_at', new Date(Date.now() - CAPTURE_TTL_MINUTES * 60_000).toISOString())
      .select('email, first_name, listing_id')
      .maybeSingle();
    if (claimError) throw claimError;
    if (!capture?.email || !capture.listing_id) {
      throw new HttpError('Nothing to send for this capture', 404, 'NOT_FOUND');
    }

    const recipientLimit = await checkRateLimitDb(
      supabase,
      `recipient:${String(capture.email).toLowerCase()}`,
      'send-listing-generator-email',
      PER_RECIPIENT_LIMIT
    );
    if (!recipientLimit.allowed) {
      return json(429, { error: 'This address has received enough email today.' });
    }

    if (await isSuppressed(supabase, String(capture.email), secret)) {
      // They opted out before (from either tool's emails). End this capture's
      // sequence and send nothing; the visitor still has the results on screen.
      await supabase.from('listing_email_captures').update({ email_sequence_completed: true }).eq('id', captureId);
      return json(200, { success: true, sent: false });
    }

    const { data: listing, error: listingError } = await supabase
      .from('listing_descriptions')
      .select('property_details, descriptions')
      .eq('id', capture.listing_id)
      .maybeSingle();
    if (listingError) throw listingError;
    if (!listing) throw new HttpError('Nothing to send for this capture', 404, 'NOT_FOUND');

    const unsubscribe = await unsubscribeLinks('listing', captureId, secret, {
      siteUrl: SITE_URL,
      functionsUrl: getFunctionsUrl(),
    });

    const data = {
      siteUrl: SITE_URL,
      ...safeTemplateData(capture.first_name, listing.property_details, listing.descriptions),
    };
    const welcome = listingWelcomeEmail({
      ...data,
      footerHtml: unsubscribeFooterHtml(unsubscribe, LISTING_UNSUBSCRIBE_REASON),
    });
    const text = listingEmailText(listingWelcomeEmail({ ...data, footerHtml: '' }).html);
    const sent = await sendEmail({
      to: capture.email as string,
      replyTo: SUPPORT_EMAIL,
      fromName: 'AgentBio',
      subject: welcome.subject,
      body: `${text}\n\n${unsubscribeFooterText(unsubscribe, LISTING_UNSUBSCRIBE_REASON)}`,
      html: welcome.html,
      headers: unsubscribeHeaders(unsubscribe),
    });

    if (!sent.ok) {
      // Give the capture back so a retry can send it.
      await supabase.from('listing_email_captures').update({ last_email_sent_at: null }).eq('id', captureId);
      throw new Error('Failed to send email via Resend');
    }

    // The follow-ups (scheduled-maintenance/drips.ts) go only to a capture whose
    // first email is recorded here, where a visitor cannot write.
    const { error: recordError } = await supabase.from('listing_email_sequences').insert({
      email_capture_id: captureId,
      sequence_number: DRIPS.listing.firstEmail,
      email_subject: welcome.subject,
      sent_at: new Date().toISOString(),
    });
    if (recordError) console.error('[send-listing-generator-email] first email not recorded:', recordError.message);

    return json(200, { success: true });
  } catch (error) {
    console.error('Error sending listing generator email:', error);
    return json(errorStatus(error), {
      error: error instanceof HttpError ? error.message : 'Failed to send email',
    });
  }
});

/**
 * Everything the template interpolates, as link-free escaped text (US-219).
 * The stored rows were written by an anonymous visitor, so they are treated
 * exactly like request input.
 */
function safeTemplateData(firstName: unknown, propertyDetails: unknown, descriptions: unknown) {
  const pd = (propertyDetails ?? {}) as Record<string, unknown>;
  const descs = Array.isArray(descriptions) ? (descriptions as Record<string, unknown>[]) : [];
  return {
    firstName: safeHtmlText(firstName, 100),
    subjectName: stripLinks(firstName, 100),
    propertyDetails: {
      city: safeHtmlText(pd.city, 100),
      state: safeHtmlText(pd.state, 50),
      price: safeNumber(pd.price),
      bedrooms: safeNumber(pd.bedrooms),
      bathrooms: safeNumber(pd.bathrooms),
      squareFeet: safeNumber(pd.squareFeet),
    },
    descriptions: descs.slice(0, 3).map((d) => ({
      style: String(d.style ?? ''),
      wordCount: safeNumber(d.wordCount),
      mlsDescription: safeHtmlText(d.mlsDescription, 3000),
      instagramCaption: safeHtmlText(d.instagramCaption, 2200),
      facebookPost: safeHtmlText(d.facebookPost, 3000),
    })),
  };
}
