/**
 * Send a listing to the buyers it matches (US-709). See sendListing.ts for the
 * rules and _shared/client-email.ts for who may be emailed. The agent is the
 * one the token names.
 *
 * Logs codes only: never a name, an address, a subject or a database message.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { requireAuth } from '../_shared/auth.ts';
import { requireSecondFactor } from '../_shared/second-factor.ts';
import { clientEmailDeps } from '../_shared/client-email.ts';
import { getCorsHeaders } from '../_shared/cors.ts';
import { secretOpener } from '../_shared/encryption.ts';
import { getSiteUrl } from '../_shared/env.ts';
import { checkRateLimitDb, type RateLimitConfig } from '../_shared/rate-limiter.ts';
import {
  errorResponse,
  handleUnexpectedError,
  methodNotAllowedResponse,
  notFoundResponse,
  rateLimitResponse,
  successResponse,
} from '../_shared/response.ts';
import {
  createPacer,
  parseSendListingRequest,
  previewListing,
  sendListing,
  type ListingRow,
  type MatchRow,
  type SendListingDeps,
  type SendListingStore,
} from './sendListing.ts';

const RATE_LIMIT: RateLimitConfig = { maxRequests: 60, windowSeconds: 60, failClosed: true };
/** PostgREST answers at most 1,000 rows, and puts an `in` list in the URL. */
const MATCH_PAGE = 500;
const IDS_AT_ONCE = 100;

const paced = createPacer({
  intervalMs: 600,
  backoffMs: 1500,
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

/** A database failure, by code: the message can quote a row. */
class StoreError extends Error {
  constructor(step: string, error: { code?: string | null } | null) {
    super(`${step} (${error?.code || 'no code'})`);
    this.name = 'StoreError';
  }
}

export default async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, {
      headers: getCorsHeaders(req.headers.get('origin'), 'POST, OPTIONS'),
    });
  }
  if (req.method !== 'POST') return methodNotAllowedResponse(req, ['POST']);

  try {
    const url = Deno.env.get('SUPABASE_URL') as string;
    const supabase = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') as string);
    const user = await requireAuth(req, supabase);
    await requireSecondFactor(req);
    const rateLimit = await checkRateLimitDb(supabase, `user:${user.id}`, 'send-listing', RATE_LIMIT);
    if (!rateLimit.allowed) {
      return rateLimitResponse(rateLimit.retryAfterSeconds, req, 'Too many requests.');
    }

    const parsed = parseSendListingRequest(await req.json().catch(() => null));
    if (parsed.ok === false) {
      return errorResponse(parsed.message, 'REQUEST_VALIDATION_FAILED', req, 400);
    }

    // listing_buyer_matches() answers for auth.uid(), so it is asked as the agent.
    const asAgent = createClient(url, Deno.env.get('SUPABASE_ANON_KEY') as string, {
      global: { headers: { Authorization: req.headers.get('Authorization') as string } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const store: SendListingStore = {
      async listing(listingId) {
        const { data, error } = await supabase
          .from('listings')
          .select('id, address, city, state, zip_code, price, bedrooms, bathrooms, square_feet, status, is_sample')
          .eq('id', listingId)
          .eq('user_id', user.id)
          .maybeSingle();
        if (error) throw new StoreError('listing', error);
        return data as ListingRow | null;
      },
      async page() {
        const [profile, settings] = await Promise.all([
          supabase.from('profiles').select('username, full_name, is_published').eq('id', user.id).maybeSingle(),
          supabase.from('user_settings').select('show_listings').eq('user_id', user.id).maybeSingle(),
        ]);
        if (profile.error) throw new StoreError('profile', profile.error);
        if (settings.error) throw new StoreError('settings', settings.error);
        return profile.data ? { ...profile.data, show_listings: settings.data?.show_listings ?? null } : null;
      },
      async matches(listingId) {
        const rows: MatchRow[] = [];
        for (;;) {
          const { data, error } = await asAgent
            .rpc('listing_buyer_matches', { p_listing_id: listingId })
            .range(rows.length, rows.length + MATCH_PAGE - 1);
          if (error || !Array.isArray(data)) throw new StoreError('matches', error);
          rows.push(...(data as MatchRow[]));
          if (data.length < MATCH_PAGE) return rows;
        }
      },
      async addresses(contactIds) {
        const found = new Map<string, string | null>();
        for (let i = 0; i < contactIds.length; i += IDS_AT_ONCE) {
          const { data, error } = await supabase
            .from('contacts')
            .select('id, encrypted_email')
            .eq('user_id', user.id)
            .in('id', contactIds.slice(i, i + IDS_AT_ONCE));
          if (error) throw new StoreError('contacts', error);
          for (const row of data) found.set(row.id, row.encrypted_email);
        }
        return found;
      },
      async emailsLeft() {
        const args = { _user_id: user.id, _key: 'emails_per_month' };
        const [limit, used] = await Promise.all([
          supabase.rpc('plan_limit', args),
          supabase.rpc('plan_usage', args),
        ]);
        if (limit.error || typeof limit.data !== 'number') throw new StoreError('plan limit', limit.error);
        if (used.error || typeof used.data !== 'number') throw new StoreError('plan usage', used.error);
        return limit.data === -1 ? null : Math.max(0, limit.data - used.data);
      },
    };

    const email = clientEmailDeps(supabase, 'send-listing');
    const deps: SendListingDeps = {
      agentId: user.id,
      store,
      email: { ...email, decrypt: secretOpener(), deliver: paced(email.deliver) },
      siteUrl: getSiteUrl(),
      now: Date.now,
    };

    if (parsed.request.action === 'preview') {
      const preview = await previewListing(deps, parsed.request.listingId);
      return preview ? successResponse(preview, req) : notFoundResponse('Listing', req);
    }
    const outcome = await sendListing(deps, parsed.request);
    if (outcome.ok === true) return successResponse({ results: outcome.results }, req);
    if (outcome.code === 'not_found') return notFoundResponse('Listing', req);
    return errorResponse(outcome.message, 'LISTING_NOT_SENDABLE', req, 409, { reason: outcome.reason });
  } catch (error) {
    if (error instanceof StoreError) {
      // Raised before the first email of a request, never during one.
      console.error(`[send-listing] ${error.message}`);
      return errorResponse('Nothing was sent. Please try again.', 'LISTING_SEND_UNAVAILABLE', req, 503);
    }
    return handleUnexpectedError(error, req);
  }
};
