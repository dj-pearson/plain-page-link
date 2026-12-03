/**
 * Supabase Edge Function: Send Listing Generator Email
 * Sends immediate welcome email with all 3 listing description styles
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { checkRateLimitDb, RATE_LIMITS, type RateLimitConfig } from '../_shared/rate-limiter.ts';
import { getClientIP } from '../_shared/client-ip.ts';
import { safeHtmlText, safeNumber } from '../_shared/public-email.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { getCorsHeaders, handleCorsPreFlight } from '../_shared/cors.ts';
import { getFunctionsUrl, getSiteUrl } from '../_shared/env.ts';
import {
  isSuppressed,
  unsubscribeFooterHtml,
  unsubscribeHeaders,
  unsubscribeLinks,
  unsubscribeSecret,
  type UnsubscribeLinks,
} from '../_shared/marketing-unsubscribe.ts';
import { loadKeyring } from '../_shared/keyring.ts';
import { LISTING_UNSUBSCRIBE_REASON } from '../_shared/listing-drip.ts';

import { HttpError, errorStatus } from '../_shared/http-error.ts';
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');
const FROM_EMAIL = Deno.env.get('FROM_EMAIL') || 'noreply@agentbio.net';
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

    // US-425: no marketing email without a working opt-out: v2 links need
    // PII_KEYRING, v1 links PII_ENCRYPTION_KEY (US-718: either will do).
    // US-696: the keyring is read once, so an invalid PII_KEYRING fails
    // loudly instead of skipping every capture one by one.
    const secret = unsubscribeSecret();
    const keyring = loadKeyring();
    if (!secret && !keyring) {
      console.error('[send-listing-generator-email] Neither PII_KEYRING nor PII_ENCRYPTION_KEY is set; refusing to send without an unsubscribe link');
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

    if (await isSuppressed(supabase, String(capture.email), { keyring, legacySecret: secret })) {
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

    const unsubscribe = await unsubscribeLinks('listing', captureId, { secret, keyring }, {
      siteUrl: SITE_URL,
      functionsUrl: getFunctionsUrl(),
    });

    const emailSent = await sendWelcomeEmail({
      email: capture.email as string,
      unsubscribe,
      ...safeTemplateData(capture.first_name, listing.property_details, listing.descriptions),
    });

    if (!emailSent) {
      // Give the capture back so a retry can send it.
      await supabase.from('listing_email_captures').update({ last_email_sent_at: null }).eq('id', captureId);
      throw new Error('Failed to send email via Resend');
    }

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

async function sendWelcomeEmail(data: {
  email: string;
  unsubscribe: UnsubscribeLinks;
  firstName: string;
  propertyDetails: any;
  descriptions: any[];
}): Promise<boolean> {
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${RESEND_API_KEY}`,
      },
      body: JSON.stringify({
        from: `AgentBio <${FROM_EMAIL}>`,
        to: [data.email],
        subject: `${data.firstName}, Your 3 Professional Listing Descriptions Are Ready! 🏡`,
        html: getWelcomeEmailHTML(data),
        headers: unsubscribeHeaders(data.unsubscribe),
      }),
    });

    if (!response.ok) {
      console.error('Resend API error:', await response.text());
      return false;
    }

    return true;
  } catch (error) {
    console.error('Error calling Resend API:', error);
    return false;
  }
}

function getWelcomeEmailHTML(data: {
  unsubscribe: UnsubscribeLinks;
  firstName: string;
  propertyDetails: any;
  descriptions: any[];
}): string {
  const { propertyDetails, descriptions } = data;

  const luxuryDesc = descriptions.find((d) => d.style === 'luxury');
  const familyDesc = descriptions.find((d) => d.style === 'family-friendly');
  const investmentDesc = descriptions.find((d) => d.style === 'investment');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Your Listing Descriptions</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">

  <!-- Header -->
  <div style="padding: 8px 0 20px; border-bottom: 1px solid #e5e7eb; margin-bottom: 30px;">
    <p style="margin: 0 0 6px; font-size: 14px; font-weight: 600; color: #6d28d9;">AgentBio</p>
    <h1 style="color: #1f2937; margin: 0; font-size: 28px; line-height: 1.25;">Your listing descriptions are ready</h1>
  </div>

  <!-- Greeting -->
  <p style="font-size: 16px; margin-bottom: 20px;">Hi ${data.firstName},</p>

  <p style="font-size: 16px; margin-bottom: 20px;">
    Thank you for using the AgentBio AI Listing Description Generator! Below are your <strong>3 professionally written listing descriptions</strong>, each optimized for a different buyer persona.
  </p>

  <!-- Property Summary -->
  <div style="background: #f5f3ff; border: 1px solid #ddd6fe; padding: 20px; margin: 30px 0; border-radius: 12px;">
    <h3 style="margin-top: 0; color: #4c1d95;">Property Summary</h3>
    <p style="margin: 5px 0;"><strong>Location:</strong> ${propertyDetails.city}, ${propertyDetails.state}</p>
    <p style="margin: 5px 0;"><strong>Price:</strong> $${propertyDetails.price.toLocaleString()}</p>
    <p style="margin: 5px 0;"><strong>Bedrooms:</strong> ${propertyDetails.bedrooms} | <strong>Bathrooms:</strong> ${propertyDetails.bathrooms}</p>
    <p style="margin: 5px 0;"><strong>Square Feet:</strong> ${propertyDetails.squareFeet.toLocaleString()}</p>
  </div>

  <!-- Style 1: Luxury -->
  ${luxuryDesc ? `
  <div style="margin: 40px 0;">
    <h2 style="color: #9333ea; border-bottom: 2px solid #9333ea; padding-bottom: 10px;">
      ✨ Style 1: Luxury & Prestige
    </h2>

    <h3 style="margin-top: 25px; font-size: 18px;">MLS Description (${luxuryDesc.wordCount} words)</h3>
    <div style="background: #faf5ff; padding: 20px; border-radius: 8px; margin: 15px 0;">
      <p style="margin: 0; white-space: pre-line;">${luxuryDesc.mlsDescription}</p>
    </div>

    <h3 style="margin-top: 25px; font-size: 18px;">Social Media Posts</h3>
    <div style="background: #fef3f9; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Instagram:</strong> ${luxuryDesc.instagramCaption}
    </div>
    <div style="background: #fef3f9; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Facebook:</strong> ${luxuryDesc.facebookPost}
    </div>
  </div>
  ` : ''}

  <!-- Style 2: Family-Friendly -->
  ${familyDesc ? `
  <div style="margin: 40px 0;">
    <h2 style="color: #ec4899; border-bottom: 2px solid #ec4899; padding-bottom: 10px;">
      🏡 Style 2: Warm & Welcoming
    </h2>

    <h3 style="margin-top: 25px; font-size: 18px;">MLS Description (${familyDesc.wordCount} words)</h3>
    <div style="background: #fef3f9; padding: 20px; border-radius: 8px; margin: 15px 0;">
      <p style="margin: 0; white-space: pre-line;">${familyDesc.mlsDescription}</p>
    </div>

    <h3 style="margin-top: 25px; font-size: 18px;">Social Media Posts</h3>
    <div style="background: #faf5ff; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Instagram:</strong> ${familyDesc.instagramCaption}
    </div>
    <div style="background: #faf5ff; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Facebook:</strong> ${familyDesc.facebookPost}
    </div>
  </div>
  ` : ''}

  <!-- Style 3: Investment -->
  ${investmentDesc ? `
  <div style="margin: 40px 0;">
    <h2 style="color: #7c3aed; border-bottom: 2px solid #7c3aed; padding-bottom: 10px;">
      📈 Style 3: Smart Investment
    </h2>

    <h3 style="margin-top: 25px; font-size: 18px;">MLS Description (${investmentDesc.wordCount} words)</h3>
    <div style="background: #f5f3ff; padding: 20px; border-radius: 8px; margin: 15px 0;">
      <p style="margin: 0; white-space: pre-line;">${investmentDesc.mlsDescription}</p>
    </div>

    <h3 style="margin-top: 25px; font-size: 18px;">Social Media Posts</h3>
    <div style="background: #ede9fe; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Instagram:</strong> ${investmentDesc.instagramCaption}
    </div>
    <div style="background: #ede9fe; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Facebook:</strong> ${investmentDesc.facebookPost}
    </div>
  </div>
  ` : ''}

  <!-- Implementation Tips -->
  <div style="background: #ecfdf5; border: 2px solid #10b981; border-radius: 8px; padding: 20px; margin: 30px 0;">
    <h3 style="margin-top: 0; color: #059669;">📝 Quick Implementation Checklist</h3>
    <ul style="margin: 10px 0; padding-left: 20px;">
      <li>Copy your preferred style to your MLS listing</li>
      <li>Post Instagram caption to your feed</li>
      <li>Share Facebook post to your business page</li>
      <li>Send to your buyer leads via email</li>
      <li>Test different styles for different channels</li>
    </ul>
  </div>

  <!-- CTA -->
  <div style="text-align: center; padding: 32px 20px; background: #f5f3ff; border-radius: 12px; margin: 30px 0;">
    <h2 style="color: #1f2937; margin-top: 0;">Put every listing where buyers can act on it</h2>
    <p style="color: #4c1d95; margin-bottom: 25px;">
      AgentBio gives you a link-in-bio page with your listings, a lead form beside each one, and analytics on what visitors click.
    </p>
    <a href="${SITE_URL}/auth/register?utm_source=listing-generator&amp;utm_medium=email&amp;utm_campaign=welcome"
       style="display: inline-block; background: #6d28d9; color: #ffffff; padding: 14px 32px; text-decoration: none; border-radius: 12px; font-weight: 600; font-size: 16px;">
      Create Your Free Page
    </a>
    <p style="color: #4c1d95; font-size: 12px; margin-top: 15px; margin-bottom: 0;">
      Free plan, no credit card required
    </p>
  </div>

  <!-- Footer -->
  <div style="padding: 20px 0 0; margin-top: 40px;">
    <p style="font-size: 14px; color: #52606d; margin: 5px 0;">
      Over the next 7 days, we'll send you advanced listing marketing strategies to help you sell faster.
    </p>
    ${unsubscribeFooterHtml(data.unsubscribe, LISTING_UNSUBSCRIBE_REASON)}
  </div>

</body>
</html>`;
}
