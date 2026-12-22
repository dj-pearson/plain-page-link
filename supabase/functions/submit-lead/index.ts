import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7'
import { sendEmail, createLeadAutoReply } from '../_shared/email.ts'
import { reportError } from '../_shared/report.ts'
import { getFunctionsUrl, getSiteUrl } from '../_shared/env.ts'
import { encryptSecret } from '../_shared/encryption.ts'
import { readSpamSignals, botReason, leadLookupHashes } from '../_shared/spam-guard.ts'
import {
  buildEnrichment,
  addedAnswers,
  enrichmentUpdate,
  generateEnrichToken,
  hashEnrichToken,
  ENRICH_TOKEN_RE,
  ENRICH_TOKEN_TTL_MINUTES,
} from '../_shared/lead-enrichment.ts'
import { getCorsHeaders } from '../_shared/cors.ts'
import { fillVisitorId, mergeRepeatEnquiry } from '../_shared/lead-repeat.ts'
import { resolveOwnedListing, type OwnedListing } from '../_shared/lead-listing.ts'
import { openHouseSignInRefusal, readHeldMs, signInLeadId } from '../_shared/open-house-sign-in.ts'
import { RATE_LIMITS } from '../_shared/rate-limiter.ts'
import {
  checkLeadLock,
  checkLeadRateLimit,
  databaseError,
  findEarlierLead,
  insertLead,
} from '../_shared/lead-storage.ts'
import { validateLeadData, sanitizeString, getClientIP, isValidWebhookUrl, leadVisitorId } from '../_shared/validation.ts'
import { readFormConsent } from '../_shared/email-consent.ts'
import { safeFetch } from '../_shared/ssrf-guard.ts'
import { getAgentContact } from '../_shared/agent-contact.ts'
import { successResponse, validationError, rateLimitResponse, handleUnexpectedError } from '../_shared/response.ts'

interface LeadData {
  user_id: string
  name: string
  email?: string
  phone?: string
  message?: string
  lead_type: string
  source?: string
  listing_id?: string
  /** Set by the open house sign-in kiosk; checked against user_id below. */
  open_house_id?: string
  price_range?: string
  timeline?: string
  property_address?: string
  preapproved?: boolean
  referrer_url?: string
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  device?: string
  /**
   * The browser's client-generated visitor id (US-531), so the lead detail can
   * list the listings this visitor opened. Never set for a kiosk sign-in.
   */
  visitor_id?: string
  /**
   * Structured extras the capture form collected that have no dedicated column
   * (bedrooms, condition, year built, …). Persisted to leads.form_data so the
   * richer inquiry and valuation forms do not lose the answers they ask for.
   */
  form_data?: Record<string, unknown>
}

/**
 * Sanitise a flat bag of form answers before it goes into leads.form_data.
 * Values are stringified and length-capped; nested objects are dropped rather
 * than walked, since no caller sends them and unbounded nesting is a DoS shape.
 */
function sanitizeFormData(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined

  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= 40) break
    if (value === null || value === undefined || value === '') continue
    if (typeof value === 'boolean' || typeof value === 'number') {
      out[sanitizeString(key).slice(0, 64)] = value
    } else if (typeof value === 'string') {
      out[sanitizeString(key).slice(0, 64)] = sanitizeString(value).slice(0, 1000)
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Something was worked round so the enquiry still goes through; say so (US-694). */
function reportDegraded(error: Error): void {
  console.error(`[submit-lead] ${error.message}`)
  void reportError(error, { functionName: 'submit-lead' })
}

/**
 * A single-use token for step two of the form (US-228), valid for
 * ENRICH_TOKEN_TTL_MINUTES. Only its hash is stored. Best effort: a lead
 * without one is still a lead, the visitor just cannot add details to it.
 */
async function issueEnrichToken(leadId: string): Promise<string | null> {
  try {
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const token = generateEnrichToken()
    const { error } = await supabase
      .from('leads')
      .update({
        update_token_hash: await hashEnrichToken(token),
        update_token_expires_at: new Date(Date.now() + ENRICH_TOKEN_TTL_MINUTES * 60_000).toISOString(),
      })
      .eq('id', leadId)
    if (error) throw databaseError(`could not issue a step-two token for ${leadId}`, error)
    return token
  } catch (e) {
    reportDegraded(e instanceof Error ? e : new Error(String(e)))
    return null
  }
}

/**
 * The visitor ticked "may email me" (US-703): keep what they agreed to, against
 * the keyed hash of their address. Best effort, and never the visitor's
 * problem: the enquiry is stored either way, and consent that could not be
 * kept means only that no marketing email goes to them.
 */
async function recordFormConsent(
  raw: unknown,
  lead: { id: string; userId: string; emailHash: string | null | undefined },
  agreedAt: Date
): Promise<void> {
  if (!raw || !lead.emailHash) return
  try {
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: agent, error: agentError } = await supabase
      .from('profiles')
      .select('full_name, username')
      .eq('id', lead.userId)
      .maybeSingle()
    if (agentError) throw databaseError('reading the agent named in a consent', agentError)
    const consent = readFormConsent(raw, [agent?.full_name, agent?.username])
    if (!consent) return
    if (consent === 'invalid') {
      console.warn(`[submit-lead] consent on lead ${lead.id} was not the wording shown; not recorded`)
      return
    }
    const { error } = await supabase.from('client_email_consents').insert({
      user_id: lead.userId,
      email_hash: lead.emailHash,
      source: 'form',
      origin: consent.form,
      wording_version: consent.version,
      wording: consent.wording,
      agreed_at: agreedAt.toISOString(),
      lead_id: lead.id,
    })
    if (error) throw new Error(`could not record email consent on lead ${lead.id} (${error.code || 'no code'})`)
  } catch (e) {
    reportDegraded(e instanceof Error ? e : new Error(String(e)))
  }
}

/**
 * Ask notify-lead to email the agent about a lead, or about the answers step
 * two added to it. Never throws: the enquiry is already stored.
 */
async function notifyAgent(leadId: string, added?: string[]): Promise<void> {
  try {
    const response = await fetch(`${getFunctionsUrl()}/notify-lead`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
      },
      body: JSON.stringify({ lead_id: leadId, added }),
    })
    if (!response.ok) {
      const detail = `notify-lead returned ${response.status} for lead ${leadId}: ${await response.text()}`
      console.error(detail)
      // US-250: this failed on every lead for as long as the URL pointed at
      // the runtime that serves nothing, and only a console line said so.
      void reportError(new Error(detail.slice(0, 500)), { functionName: 'submit-lead' })
    }
  } catch (notifyError) {
    console.error(`Could not reach notify-lead for lead ${leadId}:`, notifyError)
    void reportError(notifyError, { functionName: 'submit-lead' })
  }
}

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req.headers.get('origin'));

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const supabase = createClient(supabaseUrl, supabaseKey)

    const rawData = await req.json()

    // Database-backed rate limiting - 5 requests per minute per IP. When the
    // source IP is unavailable (getClientIP returns 'unknown'), bucket by the
    // target agent instead, so every no-IP request doesn't collapse into one
    // shared global bucket that unrelated agents' visitors would exhaust.
    const clientIP = getClientIP(req);
    const rateIdentifier =
      clientIP !== 'unknown' ? clientIP : `target:${rawData?.user_id ?? 'anon'}`;
    //
    // An open house kiosk is one tablet on one connection, so every visitor
    // shares an IP; five a minute would turn away a family signing in one after
    // another. Kiosk sign-ins get their own, wider bucket per open house. A
    // made-up open_house_id buys a fresh bucket but no lead: the ownership
    // check below refuses it before anything is written.
    const kioskOpenHouseId =
      rawData?.lead_type === 'open_house' && typeof rawData?.open_house_id === 'string'
        ? rawData.open_house_id.slice(0, 36)
        : null;
    const rateLimit = kioskOpenHouseId
      ? await checkLeadRateLimit(
          supabase,
          `${rateIdentifier}:open-house:${kioskOpenHouseId}`,
          'submit-lead-open-house',
          { ...RATE_LIMITS.submission, maxRequests: 20 }
        )
      : await checkLeadRateLimit(supabase, rateIdentifier, 'submit-lead', RATE_LIMITS.submission);

    if (rateLimit.functionMissing) {
      reportDegraded(new Error('check_rate_limit does not exist; limiting enquiries in this process only'))
    }

    if (!rateLimit.allowed) {
      console.warn(`Rate limit exceeded for identifier: ${rateIdentifier}`);
      return rateLimitResponse(rateLimit.retryAfterSeconds, req, 'Too many requests. Please try again later.');
    }

    // US-220: invisible bot signals. A trip gets the ordinary success answer
    // and nothing is stored or sent, so the bot learns nothing.
    const spamReason = botReason(readSpamSignals(rawData));
    if (spamReason) {
      console.warn(`[submit-lead] dropped a submission for ${rawData?.user_id ?? '?'}: ${spamReason}`);
      return successResponse({ lead_id: null }, req);
    }

    // US-228: step two of a form — the qualifiers, added to the lead step one
    // created, authorised by the single-use token step one returned.
    if (rawData?.action === 'enrich') {
      const token = rawData.update_token
      if (typeof rawData.lead_id !== 'string' || typeof token !== 'string' || !ENRICH_TOKEN_RE.test(token)) {
        return validationError(['lead_id and update_token are required'], req)
      }
      const enrichment = buildEnrichment(rawData)
      if (enrichment.errors.length > 0) return validationError(enrichment.errors, req)

      const { data: target, error: targetError } = await supabase
        .from('leads')
        .select('id, message, form_data, source, price_range, timeline, property_address, preapproved')
        .eq('id', rawData.lead_id)
        .eq('update_token_hash', await hashEnrichToken(token))
        .gt('update_token_expires_at', new Date().toISOString())
        .maybeSingle()
      if (targetError) throw targetError
      if (!target) return validationError(['This form has expired. Your details were already sent.'], req)

      // US-565: a step-two message is appended, never written over step one's.
      const update = enrichmentUpdate(target, enrichment)
      const { data: enriched, error: enrichError } = await supabase
        .from('leads')
        .update({
          ...update,
          update_token_hash: null,
          update_token_expires_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', target.id)
        // The same form sent twice at once: only one of them still has the token.
        .eq('update_token_hash', await hashEnrichToken(token))
        .select('id')
      if (enrichError) throw enrichError

      // US-418: step one's email has gone, so tell the agent what was added.
      const added = addedAnswers(target, update)
      if ((enriched ?? []).length > 0 && added.length > 0) await notifyAgent(target.id, added)
      return successResponse({ lead_id: target.id }, req)
    }

    // Validate input data
    const validation = validateLeadData(rawData);
    if (!validation.valid) {
      console.error('Validation errors:', validation.errors);
      return validationError(validation.errors, req);
    }

    // Sanitize string inputs
    const leadData: LeadData = {
      user_id: rawData.user_id,
      name: sanitizeString(rawData.name),
      // US-228: optional when a phone is given.
      email: rawData.email ? String(rawData.email).trim().toLowerCase() : undefined,
      phone: rawData.phone ? sanitizeString(rawData.phone) : undefined,
      message: rawData.message ? sanitizeString(rawData.message) : undefined,
      lead_type: rawData.lead_type,
      source: rawData.source ? sanitizeString(rawData.source) : 'website',
      listing_id: rawData.listing_id,
      open_house_id: rawData.open_house_id,
      price_range: rawData.price_range ? sanitizeString(rawData.price_range) : undefined,
      timeline: rawData.timeline ? sanitizeString(rawData.timeline) : undefined,
      property_address: rawData.property_address ? sanitizeString(rawData.property_address) : undefined,
      preapproved: rawData.preapproved,
      referrer_url: rawData.referrer_url,
      utm_source: rawData.utm_source ? sanitizeString(rawData.utm_source) : undefined,
      utm_medium: rawData.utm_medium ? sanitizeString(rawData.utm_medium) : undefined,
      utm_campaign: rawData.utm_campaign ? sanitizeString(rawData.utm_campaign) : undefined,
      device: rawData.device ? sanitizeString(rawData.device) : undefined,
      visitor_id: leadVisitorId(rawData),
      form_data: sanitizeFormData(rawData.form_data),
    };

    // US-719: a kiosk without a signal keeps the sign-in and sends it later, or
    // sends again one whose answer it never got. `held_ms` is how long it
    // waited; the id makes the second copy the same row as the first.
    const heldMs = leadData.open_house_id ? readHeldMs(rawData.held_ms) : 0
    const signedInAt = new Date(Date.now() - heldMs)
    const signInId = leadData.open_house_id
      ? await signInLeadId(leadData.user_id, leadData.open_house_id, rawData.submission_id)
      : null
    const isStored = async (id: string): Promise<boolean> => {
      const { data, error } = await supabase.from('leads').select('id').eq('id', id).maybeSingle()
      if (error) throw databaseError('looking for this sign-in', error)
      return data !== null
    }
    // Before anything that could refuse it: it was accepted the first time.
    if (signInId && (await isStored(signInId))) return successResponse({ lead_id: signInId }, req)

    // An open house sign-in must belong to the agent it is filed under, and it
    // is filed against the open house's listing whatever the request said. The
    // kiosk is a public page, so both ids arrive from a visitor's browser; the
    // service-role insert below would otherwise attach a sign-in to any open
    // house id it was handed.
    if (leadData.open_house_id) {
      const { data: openHouse, error: openHouseError } = await supabase
        .from('open_houses')
        .select('id, user_id, listing_id, status, ends_at')
        .eq('id', leadData.open_house_id)
        .maybeSingle()

      if (openHouseError) throw openHouseError
      const refusal = openHouseSignInRefusal(openHouse, leadData.user_id, Date.now(), heldMs)
      if (refusal) return validationError([refusal], req)
      leadData.listing_id = openHouse.listing_id
      leadData.source = 'open_house'
    }

    // US-555: the listing id arrives from the visitor's browser too. It is kept
    // only when it names one of this agent's own listings. A listing deleted
    // since the page was opened used to fail the insert on the foreign key and
    // lose the enquiry, and another agent's listing id was filed (and named in
    // the auto-reply) as given. The open house's listing is the agent's by the
    // check above, and an open house cascades away with its listing.
    let ownedListing: OwnedListing | null = null
    if (leadData.listing_id) {
      const resolved = await resolveOwnedListing(supabase, leadData.user_id, leadData.listing_id)
      ownedListing = resolved.listing
      if (resolved.dropped) {
        console.warn(
          `[submit-lead] stored an enquiry for ${leadData.user_id} without listing ${leadData.listing_id}: ${resolved.dropped}`
        )
      }
      leadData.listing_id = ownedListing?.id
    }

    // US-086: encrypt the PII before it is stored. This path — the one every
    // public capture form uses — wrote no ciphertext at all, so coverage was
    // inconsistent as well as ineffective: useLeads dual-wrote encrypted_*,
    // submit-lead did not, and the plaintext columns were authoritative
    // either way. The plaintext columns are gone now, so this is the only
    // place the values are stored.
    const [encryptedEmail, encryptedPhone] = await Promise.all([
      encryptSecret(leadData.email),
      encryptSecret(leadData.phone),
    ])

    const { email: _plaintextEmail, phone: _plaintextPhone, ...storedLead } = leadData

    // US-220: the same person enquiring again within a day — a double submit,
    // a refresh, or a bot replaying one address — is folded into the lead they
    // already have, and nothing is notified, auto-replied or counted against
    // the agent's allowance a second time. US-513: the fold keeps both
    // messages (it used to overwrite the first), fills in a listing only when
    // the lead had none, and puts anything new on the lead's timeline.
    // US-522: a phone-only enquiry (US-228) folds by phone_hash the same way;
    // an enquiry that gives an email folds by email only.
    const hashSecret = Deno.env.get('PII_ENCRYPTION_KEY') ?? Deno.env.get('ENCRYPTION_KEY')
    const lookup = await leadLookupHashes({ email: leadData.email, phone: leadData.phone }, hashSecret)
    const fold = lookup.fold
    if (fold) {
      // US-694: a database without the lookup column has nothing to match on,
      // so the enquiry is stored as a new lead rather than lost.
      const { earlier, missing } = await findEarlierLead(fold.column, () =>
        supabase
          .from('leads')
          .select('id, form_data, message, listing_id')
          .eq('user_id', leadData.user_id)
          .eq('lead_type', leadData.lead_type)
          .eq(fold.column, fold.value)
          // From when they signed in, so a held sign-in that is sent twice
          // finds the same earlier lead both times.
          .gte('created_at', new Date(signedInAt.getTime() - 24 * 60 * 60 * 1000).toISOString())
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
      )
      if (missing) {
        reportDegraded(new Error(`leads has no ${missing}; stored without looking for an earlier enquiry`))
      }
      if (earlier) {
        // Only one of this agent's own listings may be attached to (or named
        // on) their lead; ownedListing was resolved above (US-555).
        const repeatListing =
          ownedListing && ownedListing.id !== earlier.listing_id ? ownedListing : null

        const merge = mergeRepeatEnquiry(
          {
            message: earlier.message ?? null,
            listing_id: earlier.listing_id ?? null,
            form_data: (earlier.form_data as Record<string, unknown> | null) ?? null,
          },
          {
            message: leadData.message,
            listing_id: repeatListing?.id ?? null,
            listing_address: repeatListing?.address ?? null,
            form_data: leadData.form_data,
            source: leadData.source,
          }
        )

        const { error: mergeError } = await supabase
          .from('leads')
          .update({ ...merge.update, updated_at: new Date().toISOString() })
          .eq('id', earlier.id)
        if (mergeError) throw databaseError('adding to the earlier enquiry', mergeError)

        const visitorError = await fillVisitorId(supabase, earlier.id, leadData.visitor_id)
        if (visitorError) {
          console.error(`[submit-lead] could not set the visitor id on ${earlier.id}: ${visitorError}`)
        }

        if (merge.activity) {
          // Best effort: the enquiry is already stored on the lead.
          const { error: activityError } = await supabase.from('lead_activities').insert({
            lead_id: earlier.id,
            user_id: leadData.user_id,
            ...merge.activity,
          })
          if (activityError) {
            console.error(`[submit-lead] could not log the repeat enquiry on ${earlier.id}: ${activityError.message}`)
          }
        }
        await recordFormConsent(rawData.email_consent, {
          id: earlier.id,
          userId: leadData.user_id,
          emailHash: lookup.email_hash,
        }, signedInAt)
        return successResponse({ lead_id: earlier.id, update_token: await issueEnrichToken(earlier.id) }, req)
      }
    }

    // Insert lead into database. US-694: a column on OPTIONAL_LEAD_COLUMNS that
    // this database does not have is left off; any other error is thrown.
    const insertRow = (row: Record<string, unknown>) => supabase
      .from('leads')
      .insert(row)
      .select('id, created_at')
      .single()
    const { lead, dropped } = await insertLead<{ id: string; created_at: string }>(
      {
        id: signInId ?? undefined,
        ...storedLead,
        encrypted_email: encryptedEmail,
        encrypted_phone: encryptedPhone,
        email_hash: lookup.email_hash,
        phone_hash: lookup.phone_hash,
      },
      insertRow
    ).catch(async (error: unknown) => {
      // US-719: the first copy was stored while this one was being handled.
      if (signInId && (await isStored(signInId))) return { lead: null, dropped: [] as string[] }
      throw error
    })
    if (!lead) return successResponse({ lead_id: signInId }, req)
    if (dropped.length > 0) {
      reportDegraded(new Error(`leads has no ${dropped.join(', ')}; lead ${lead.id} stored without it`))
    }

    await recordFormConsent(rawData.email_consent, {
      id: lead.id,
      userId: leadData.user_id,
      emailHash: lookup.email_hash,
    }, signedInAt)

    // Get agent contact details for the personalised email and the Zapier
    // webhook. The account address lives in auth.users, not on the profile —
    // see _shared/agent-contact.ts (US-070).
    const agentContact = await getAgentContact(supabase, leadData.user_id)

    if (!agentContact) {
      // The lead is already saved, so this is not fatal to the visitor — but it
      // must be visible rather than silently skipping the notification.
      console.error(`Could not resolve agent contact for ${leadData.user_id}; lead ${lead.id} saved without notification`)
    }

    // agentEmail is no longer read here: the agent notification is notify-lead's
    // job now. agentName still signs the visitor's auto-response below.
    const agentName = agentContact?.fullName || 'Your Real Estate Agent'
    const zapierWebhookUrl = agentContact?.zapierWebhookUrl

    // A lead past the agent's monthly allowance is stored but its contact
    // details are not handed on (20260923000003). Zapier would otherwise be a
    // way round the lock — it receives the plaintext.
    // US-694: nor are they when the check fails, which used to read as "not
    // locked".
    const lock = await checkLeadLock(supabase, leadData.user_id, lead.id)
    if (lock.state === 'unknown') reportDegraded(lock.error)

    // Send lead to Zapier webhook if configured
    if (zapierWebhookUrl && lock.state === 'unlocked') {
      try {
        const zapierPayload = {
          lead_id: lead.id,
          name: leadData.name,
          email: leadData.email,
          phone: leadData.phone,
          message: leadData.message,
          lead_type: leadData.lead_type,
          price_range: leadData.price_range,
          timeline: leadData.timeline,
          property_address: leadData.property_address,
          preapproved: leadData.preapproved,
          referrer_url: leadData.referrer_url,
          utm_source: leadData.utm_source,
          utm_medium: leadData.utm_medium,
          utm_campaign: leadData.utm_campaign,
          device: leadData.device,
          created_at: lead.created_at,
        }

        // The agent controls this value, so it is caller-supplied input that
        // happens to be stored. Without a check an agent could aim it at
        // http://postgres-meta:8080 and have the edge runtime fetch it from
        // inside the Docker network on every lead (US-119). The column now has
        // a CHECK constraint too; this is the guard for rows written before it.
        if (!isValidWebhookUrl(zapierWebhookUrl)) {
          console.error(
            `[submit-lead] refusing zapier_webhook_url for ${leadData.user_id}: not an accepted destination`
          )
          throw new Error('Zapier webhook destination is not allowed')
        }

        const zapierResponse = await safeFetch(zapierWebhookUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(zapierPayload),
        })

        if (!zapierResponse.ok) {
          console.error('Failed to send to Zapier webhook:', await zapierResponse.text())
        } else {
          console.log('Successfully sent lead to Zapier webhook')
        }
      } catch (zapierError) {
        console.error('Error sending to Zapier webhook:', zapierError)
        // Don't fail the entire request if Zapier webhook fails
      }
    }

    // Auto-reply to the lead (US-229: from the shared template, with a
    // reply-to that reaches the agent and their phone, photo, booking link and
    // the listing).
    //
    // US-220: however many leads arrive, one agent's form sends at most this
    // many auto-replies a day — the cap on how much mail a flood through this
    // endpoint can put in strangers' inboxes. The leads themselves are kept.
    const autoReplyBudget = await checkLeadRateLimit(
      supabase,
      `autoreply:${leadData.user_id}`,
      'submit-lead-autoreply',
      { maxRequests: 50, windowSeconds: 86400, failClosed: false }
    )
    if (!leadData.email) {
      // A phone-only lead (US-228) has nowhere to send an auto-reply.
    } else if (!autoReplyBudget.allowed) {
      console.warn(`[submit-lead] auto-reply cap reached for ${leadData.user_id}; lead ${lead.id} stored without one`)
    } else {
      const { data: agentProfile } = await supabase
        .from('profiles')
        .select('username, avatar_url, calendly_url')
        .eq('id', leadData.user_id)
        .maybeSingle()
      // ownedListing is already checked to be this agent's (US-555), so the
      // auto-reply can never name another agent's address.
      const listingRow = ownedListing
      const siteUrl = getSiteUrl()
      const profileUrl = agentProfile?.username ? `${siteUrl}/${agentProfile.username}` : null

      const reply = await sendEmail(
        createLeadAutoReply({
          to: leadData.email,
          leadName: leadData.name,
          leadType: leadData.lead_type,
          agent: {
            name: agentName,
            replyTo: agentContact?.emailDisplay || agentContact?.email || null,
            phone: agentContact?.phone ?? null,
            photoUrl: agentProfile?.avatar_url ?? null,
            calendlyUrl: agentProfile?.calendly_url ?? null,
            profileUrl,
          },
          listing: listingRow?.address
            ? {
                address: listingRow.address,
                url: profileUrl && leadData.listing_id ? `${profileUrl}?listing=${leadData.listing_id}` : null,
              }
            : null,
        })
      )
      if (!reply.ok) {
        console.error(`[submit-lead] auto-reply for lead ${lead.id} failed: ${reply.error}`)
        void reportError(new Error(`auto-reply failed: ${reply.error}`), { functionName: 'submit-lead' })
      }
    }

    // Notify the agent through notify-lead, the one notification path.
    //
    // This block used to compose and send its own agent email, while
    // trg_notify_lead_on_insert called notify-lead for the same row — two
    // emails per lead whenever both worked, and neither honoured the agent's
    // notification_preferences.leads setting from here. It also interpolated
    // the visitor's name and message into HTML unescaped, which the shared
    // template does not. The trigger is dropped in 20260902000003; this is the
    // explicit call that replaces it, so the preference, the decryption and
    // the timeline entry all happen in one place (US-099).
    //
    // Best effort: the lead is already stored, and a notification failure must
    // not tell the visitor their enquiry did not go through.
    await notifyAgent(lead.id)

    return successResponse({ lead_id: lead.id, update_token: await issueEnrichToken(lead.id) }, req)

  } catch (error) {
    console.error('Error in submit-lead function:', error)
    return handleUnexpectedError(error, req)
  }
})
