import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7'
import { sendEmail } from '../_shared/email.ts'
import { getCorsHeaders } from '../_shared/cors.ts'
import { validateEmail } from '../_shared/validation.ts'
import { checkRateLimitDb, RATE_LIMITS, type RateLimitConfig } from '../_shared/rate-limiter.ts'
import { getClientIP } from '../_shared/client-ip.ts'
import { stripLinks, safeHtmlText, safeNumber } from '../_shared/public-email.ts'
import { getErrorMessage } from '../_shared/errorHelpers.ts'
import { getFunctionsUrl, getSiteUrl } from '../_shared/env.ts';
import {
  isSuppressed,
  unsubscribeFooterHtml,
  unsubscribeFooterText,
  unsubscribeHeaders,
  unsubscribeLinks,
  unsubscribeSecret,
  type UnsubscribeLinks,
} from '../_shared/marketing-unsubscribe.ts';
import { loadKeyring } from '../_shared/keyring.ts';
import { BIO_DRIP_SEQUENCE_NUMBERS, bioDripSubject } from '../_shared/bio-drip-emails.ts';

interface BioAnalyzerEmailData {
  firstName: string
  market: string
  brokerage?: string
  score: number
  bioRewrites: string[]
}

// US-219: one send per capture, to the address stored on it, while it is fresh.
const CAPTURE_TTL_MINUTES = 15
const PER_RECIPIENT_LIMIT: RateLimitConfig = { maxRequests: 3, windowSeconds: 86400, failClosed: true }
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req.headers.get('origin'));
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    // US-219: this took the recipient, name, score and bio text from the body
    // and rate-limited per recipient address only — so anyone could mail any
    // text to any inbox from agentbio.net, one fresh address at a time. Only
    // the capture id is accepted now (still sent as `analysisId` by older
    // pages; both names are read).
    const body = await req.json()
    const captureId = body.captureId ?? body.analysisId
    if (typeof captureId !== 'string' || !UUID_RE.test(captureId)) {
      return json(400, { error: 'captureId is required' })
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const supabase = createClient(supabaseUrl, supabaseKey)

    // US-425: no marketing email without a working opt-out: v2 links need
    // PII_KEYRING, v1 links PII_ENCRYPTION_KEY (US-718: either will do).
    // US-696: the keyring is read once, so an invalid PII_KEYRING fails
    // loudly instead of skipping every capture one by one.
    const secret = unsubscribeSecret()
    const keyring = loadKeyring()
    if (!secret && !keyring) {
      console.error('[send-bio-analyzer-email] Neither PII_KEYRING nor PII_ENCRYPTION_KEY is set; refusing to send without an unsubscribe link')
      return json(503, { error: 'Email is temporarily unavailable.' })
    }

    const ipLimit = await checkRateLimitDb(supabase, getClientIP(req), 'send-bio-analyzer-email', RATE_LIMITS.submission)
    if (!ipLimit.allowed) {
      return json(429, { error: 'Rate limit exceeded. Please try again later.' })
    }

    // Claim: unsent and recent, atomically.
    const { data: capture, error: claimError } = await supabase
      .from('instagram_bio_email_captures')
      .update({ last_email_sent_at: new Date().toISOString() })
      .eq('id', captureId)
      .is('last_email_sent_at', null)
      .gte('created_at', new Date(Date.now() - CAPTURE_TTL_MINUTES * 60_000).toISOString())
      .select('email, first_name, market, brokerage, analysis_id')
      .maybeSingle()
    if (claimError) throw claimError
    if (!capture?.email || !validateEmail(capture.email)) {
      return json(404, { error: 'Nothing to send for this capture' })
    }

    const recipientLimit = await checkRateLimitDb(
      supabase,
      `recipient:${String(capture.email).toLowerCase()}`,
      'send-bio-analyzer-email',
      PER_RECIPIENT_LIMIT
    )
    if (!recipientLimit.allowed) {
      return json(429, { error: 'This address has received enough email today.' })
    }

    if (await isSuppressed(supabase, String(capture.email), { keyring, legacySecret: secret })) {
      // They opted out before (from either tool's emails): send nothing and
      // schedule nothing. The visitor still has the results on screen.
      await supabase.from('instagram_bio_email_captures').update({ email_sequence_completed: true }).eq('id', captureId)
      return json(200, { success: true, sent: false })
    }

    const { data: analysis } = capture.analysis_id
      ? await supabase.from('instagram_bio_analyses').select('result_data').eq('id', capture.analysis_id).maybeSingle()
      : { data: null }
    const result = (analysis?.result_data ?? {}) as { overallScore?: unknown; rewrittenBios?: { bio?: unknown }[] }
    const bios = Array.isArray(result.rewrittenBios) ? result.rewrittenBios.slice(0, 3).map((b) => b?.bio) : []
    const score = Math.max(0, Math.min(100, safeNumber(result.overallScore)))

    // Visitor-written text either way: link-free, and escaped for HTML.
    const plainData: BioAnalyzerEmailData = {
      firstName: stripLinks(capture.first_name, 100),
      market: stripLinks(capture.market, 100),
      brokerage: capture.brokerage ? stripLinks(capture.brokerage, 100) : undefined,
      score,
      bioRewrites: bios.map((b) => stripLinks(b, 300)),
    }
    const htmlData: BioAnalyzerEmailData = {
      firstName: safeHtmlText(capture.first_name, 100),
      market: safeHtmlText(capture.market, 100),
      brokerage: capture.brokerage ? safeHtmlText(capture.brokerage, 100) : undefined,
      score,
      bioRewrites: bios.map((b) => safeHtmlText(b, 300)),
    }
    const subject = `${plainData.firstName}, Your 3 Optimized Instagram Bios + Action Plan Inside`

    const unsubscribe = await unsubscribeLinks('bio', captureId, { secret, keyring }, {
      siteUrl: getSiteUrl(),
      functionsUrl: getFunctionsUrl(),
    })

    const sent = await sendEmail({
      to: capture.email,
      subject,
      body: `${getEmail1PlainText(plainData)}\n\n${unsubscribeFooterText(unsubscribe, UNSUBSCRIBE_REASON)}`,
      html: getEmail1HTML(htmlData, unsubscribe),
      headers: unsubscribeHeaders(unsubscribe),
    })
    if (!sent.ok) {
      await supabase.from('instagram_bio_email_captures').update({ last_email_sent_at: null }).eq('id', captureId)
      return json(502, { error: 'Failed to send email' })
    }

    await supabase
      .from('instagram_bio_email_sequences')
      .insert({
        email_capture_id: captureId,
        sequence_number: 1,
        email_subject: subject,
        sent_at: new Date().toISOString()
      })

    // Schedule remaining emails (will be picked up by cron job)
    await scheduleEmailSequence(supabase, captureId, capture.email, plainData.firstName, plainData.market, score)

    return json(200, { success: true, message: 'Initial email sent and sequence scheduled' })

  } catch (error) {
    console.error('Error in send-bio-analyzer-email function:', getErrorMessage(error))
    return json(500, { error: 'Failed to send email' })
  }
})

async function scheduleEmailSequence(
  supabase: any,
  captureId: string,
  email: string,
  firstName: string,
  market: string,
  score: number
) {
  const now = new Date()

  // Schedule emails 2-7 (sent by send-scheduled-bio-emails). The subjects come
  // from the module that writes the emails, so what is recorded here is what
  // is sent (US-415).
  const schedules = BIO_DRIP_SEQUENCE_NUMBERS.map((sequence) => ({
    sequence,
    subject: bioDripSubject(sequence, firstName),
  }))

  for (const schedule of schedules) {
    await supabase
      .from('instagram_bio_email_sequences')
      .insert({
        email_capture_id: captureId,
        sequence_number: schedule.sequence,
        email_subject: schedule.subject,
        sent_at: null // Will be set when sent by cron
      })
  }
}

function getEmail1PlainText(data: BioAnalyzerEmailData): string {
  const siteUrl = getSiteUrl()

  return `
Hi ${data.firstName},

Thanks for using the Instagram Bio Analyzer!

Your bio scored ${data.score}/100, and I've got your 3 professionally optimized versions ready.

YOUR OPTIMIZED BIOS:

Option 1 - Professional Authority:
${data.bioRewrites[0] || 'Your first optimized bio'}

Option 2 - Friendly Local Expert:
${data.bioRewrites[1] || 'Your second optimized bio'}

Option 3 - Problem-Solving Specialist:
${data.bioRewrites[2] || 'Your third optimized bio'}

QUICK IMPLEMENTATION CHECKLIST:
☐ Choose your favorite bio (or mix elements from each)
☐ Update your Instagram bio today
☐ Point your bio link at a page built to capture leads (free to create at ${siteUrl}/auth/register)
☐ Post an announcement about your new optimized profile
☐ Track your results for 1-2 weeks

YOUR QUICK WIN:
Update your bio today, then compare your profile visits and link taps a week or two later against what you see now.

WANT TO MAXIMIZE EVERY INSTAGRAM CLICK?
AgentBio gives you a professional link-in-bio built specifically for real estate agents:
→ Active and sold listing showcases
→ Built-in lead capture forms (home valuations, buyer consultations)
→ Analytics to track what's working
→ QR codes for your business cards and flyers

Create Your Free Page: ${siteUrl}/auth/register

To your Instagram success,
The AgentBio Team

P.S. Reply to this email if you have questions about implementing your new bio!
  `.trim()
}

const UNSUBSCRIBE_REASON = 'You received this email because you used our Instagram Bio Analyzer tool.'

function getEmail1HTML(data: BioAnalyzerEmailData, unsubscribe: UnsubscribeLinks): string {
  const siteUrl = getSiteUrl()

  return `
<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #1f2937; margin: 0; padding: 0; }
    .container { max-width: 600px; margin: 0 auto; background: #ffffff; }
    .header { padding: 32px 30px 20px; border-bottom: 1px solid #e5e7eb; }
    .header .brand { margin: 0 0 6px 0; font-size: 14px; font-weight: 600; color: #6d28d9; }
    .header h1 { margin: 0; font-size: 28px; font-weight: 600; color: #1f2937; line-height: 1.25; }
    .header p { margin: 10px 0 0 0; font-size: 16px; color: #52606d; }
    .content { padding: 32px 30px; }
    .score-badge { background: #f5f3ff; border: 1px solid #ddd6fe; padding: 20px; margin: 25px 0; border-radius: 12px; text-align: center; }
    .score-label { margin: 0 0 10px 0; font-size: 14px; font-weight: 600; color: #4c1d95; }
    .score-number { font-size: 48px; font-weight: bold; color: #4c1d95; margin: 0; }
    .bio-box { background: #f9fafb; border: 1px solid #e5e7eb; padding: 20px; margin: 20px 0; border-radius: 12px; }
    .bio-label { font-weight: 600; color: #52606d; font-size: 14px; margin-bottom: 10px; }
    .bio-text { font-size: 15px; line-height: 1.7; color: #1f2937; white-space: pre-wrap; }
    .checklist { margin: 25px 0; padding: 4px 20px; background: #f0fdf4; border-radius: 12px; }
    .checklist-item { padding: 10px 0; color: #14532d; border-bottom: 1px solid #dcfce7; }
    .checklist-item:last-child { border-bottom: 0; }
    .quick-win { background: #fef3c7; border: 1px solid #fde68a; padding: 20px; margin: 25px 0; border-radius: 12px; }
    .cta-box { background: #f5f3ff; color: #1f2937; padding: 30px; text-align: center; border-radius: 12px; margin: 30px 0; }
    .cta-box h3 { margin: 0 0 15px 0; font-size: 22px; }
    .cta-box p, .cta-box li { color: #4c1d95; }
    .cta-box ul { text-align: left; max-width: 400px; margin: 20px auto; }
    .cta-box li { margin-bottom: 8px; }
    .button { display: inline-block; background: #6d28d9; color: #ffffff !important; padding: 14px 32px; text-decoration: none; border-radius: 12px; margin: 15px 0; font-weight: 600; }
    .footer { padding: 24px 30px 30px; font-size: 14px; color: #52606d; border-top: 1px solid #e5e7eb; }
    .footer a { color: #6d28d9; text-decoration: none; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <p class="brand">AgentBio</p>
      <h1>Your optimized Instagram bios are ready</h1>
      <p>3 rewritten versions and an action plan</p>
    </div>

    <div class="content">
      <p>Hi ${data.firstName},</p>

      <p>Thanks for using the Instagram Bio Analyzer!</p>

      <div class="score-badge">
        <p class="score-label">Your effectiveness score</p>
        <div class="score-number">${data.score}/100</div>
      </div>

      <p>I've got your <strong>3 professionally optimized bio versions</strong> ready. Each is tailored to your market (${data.market}) and optimized for maximum lead conversion.</p>

      <h2 style="color: #1f2937; margin-top: 30px;">Your optimized bios</h2>

      <div class="bio-box">
        <div class="bio-label">Option 1 - Professional Authority</div>
        <div class="bio-text">${data.bioRewrites[0] || 'Your first optimized bio'}</div>
      </div>

      <div class="bio-box">
        <div class="bio-label">Option 2 - Friendly Local Expert</div>
        <div class="bio-text">${data.bioRewrites[1] || 'Your second optimized bio'}</div>
      </div>

      <div class="bio-box">
        <div class="bio-label">Option 3 - Problem-Solving Specialist</div>
        <div class="bio-text">${data.bioRewrites[2] || 'Your third optimized bio'}</div>
      </div>

      <h3 style="color: #1f2937; margin-top: 35px;">Quick Implementation Checklist:</h3>

      <div class="checklist">
        <div class="checklist-item">✓ Choose your favorite bio (or mix elements from each)</div>
        <div class="checklist-item">✓ Update your Instagram bio today</div>
        <div class="checklist-item">✓ Point your bio link at a page built to capture leads</div>
        <div class="checklist-item">✓ Post an announcement about your new optimized profile</div>
        <div class="checklist-item">✓ Track your results for 1-2 weeks</div>
      </div>

      <div class="quick-win">
        <p style="margin: 0; font-weight: 600; color: #92400e;">⚡ Your Quick Win:</p>
        <p style="margin: 8px 0 0 0; color: #78350f;">Update your bio today, then compare your profile visits and link taps a week or two later against what you see now.</p>
      </div>

      <div class="cta-box">
        <h3>Want to Maximize Every Instagram Click?</h3>
        <p>AgentBio gives you a professional link-in-bio built specifically for real estate agents:</p>
        <ul>
          <li>→ Active and sold listing showcases</li>
          <li>→ Built-in lead capture forms</li>
          <li>→ Analytics to track what's working</li>
          <li>→ QR codes for offline marketing</li>
        </ul>
        <a href="${siteUrl}/auth/register" class="button">
          Create Your Free Page
        </a>
      </div>

      <p style="color: #6b7280; font-size: 14px; margin-top: 30px;">
        <strong>P.S.</strong> Reply to this email if you have questions about implementing your new bio!
      </p>

      <p style="margin-top: 25px;">To your Instagram success,<br><strong>The AgentBio Team</strong></p>
    </div>

    <div class="footer">
      <p><strong>AgentBio</strong> - Link-in-Bio for Real Estate Agents</p>
      <p style="margin: 10px 0 0 0;">
        <a href="${siteUrl}">Visit AgentBio</a> •
        <a href="${siteUrl}/tools/instagram-bio-analyzer">Bio Analyzer</a> •
        <a href="${siteUrl}/blog">Blog</a>
      </p>
      ${unsubscribeFooterHtml(unsubscribe, UNSUBSCRIBE_REASON)}
    </div>
  </div>
</body>
</html>
  `
}
