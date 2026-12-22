/**
 * Marketing email consent for an agent's own client (US-703). See
 * clientConsent.ts. The agent is the one the token names. Sends no email.
 *
 * Logs codes only: never an address, a name or a database message.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { requireAuth } from '../_shared/auth.ts';
import { requireSecondFactor } from '../_shared/second-factor.ts';
import { getCorsHeaders } from '../_shared/cors.ts';
import { decryptSecret, isEncrypted } from '../_shared/encryption.ts';
import { checkRateLimitDb, type RateLimitConfig } from '../_shared/rate-limiter.ts';
import {
  errorResponse,
  handleUnexpectedError,
  methodNotAllowedResponse,
  notFoundResponse,
  rateLimitResponse,
  successResponse,
} from '../_shared/response.ts';
import { emailLookupHash } from '../_shared/spam-guard.ts';
import { unsubscribeSecret } from '../_shared/marketing-unsubscribe.ts';
import { handleConsent, parseConsentRequest, type ConsentStore, type Standing } from './clientConsent.ts';

const RATE_LIMIT: RateLimitConfig = { maxRequests: 60, windowSeconds: 60, failClosed: true };

/** A database failure, by code: the message can quote a row. */
class StoreError extends Error {
  constructor(step: string, error: { code?: string | null }) {
    super(`${step} (${error.code || 'no code'})`);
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
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') as string,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') as string
    );
    const user = await requireAuth(req, supabase);
    await requireSecondFactor(req);
    const rateLimit = await checkRateLimitDb(supabase, `user:${user.id}`, 'client-consent', RATE_LIMIT);
    if (!rateLimit.allowed) {
      return rateLimitResponse(rateLimit.retryAfterSeconds, req, 'Too many requests.');
    }

    const parsed = parseConsentRequest(await req.json().catch(() => null), new Date());
    if (parsed.ok === false) {
      return errorResponse(parsed.message, 'REQUEST_VALIDATION_FAILED', req, 400);
    }
    const secret = unsubscribeSecret();
    const agentEmail = user.email;
    if (!secret || !agentEmail) {
      return errorResponse('Email consent is not available', 'CONSENT_UNAVAILABLE', req, 503);
    }
    const agentEmailHash = await emailLookupHash(agentEmail, secret);

    const store: ConsentStore = {
      async recipient(to) {
        const { data, error } = await supabase
          .from(to.contactId ? 'contacts' : 'leads')
          .select('encrypted_email, encrypted_phone')
          .eq('id', (to.contactId ?? to.leadId) as string)
          .eq('user_id', user.id)
          .maybeSingle();
        if (error) throw new StoreError('recipient', error);
        if (!data) return null;
        // By ciphertext, so a client copied from a locked lead counts too.
        const values = [data.encrypted_email, data.encrypted_phone].filter(Boolean);
        const locked = values.length
          ? await supabase.rpc('locked_lead_ciphertexts', { _user_id: user.id, _values: values })
          : { data: [], error: null };
        if (locked.error) throw new StoreError('lock', locked.error);
        if (!Array.isArray(locked.data)) throw new StoreError('lock', {});
        return { encrypted_email: data.encrypted_email, locked: locked.data.length > 0 };
      },
      async hashEmail(ciphertext) {
        const email = (await decryptSecret(ciphertext))?.trim();
        if (isEncrypted(email)) throw new StoreError('decrypt', {});
        return email ? await emailLookupHash(email, secret) : null;
      },
      async standing(emailHash) {
        const { data, error } = await supabase.rpc('client_email_standing', {
          _user_id: user.id,
          _email_hash: emailHash,
          _agent_email_hash: agentEmailHash,
        });
        if (error) throw new StoreError('standing', error);
        return data as Standing;
      },
      async addConsent(row) {
        const { error } = await supabase.from('client_email_consents').insert({ ...row, user_id: user.id });
        if (error) throw new StoreError('consent', error);
      },
      async addOptOut(row) {
        const { error } = await supabase
          .from('client_email_optouts')
          .upsert(
            { ...row, user_id: user.id, agent_email_hash: agentEmailHash },
            { onConflict: 'user_id,email_hash', ignoreDuplicates: true }
          );
        if (error) throw new StoreError('opt-out', error);
      },
    };

    const outcome = await handleConsent(store, parsed.request);
    if (outcome.ok === false) {
      if (outcome.code === 'not_found') return notFoundResponse('Client', req);
      return errorResponse('Consent cannot be changed for this client', 'CONSENT_NOT_CHANGED', req, 409, {
        status: outcome.status,
      });
    }
    return successResponse(outcome.status, req);
  } catch (error) {
    if (error instanceof StoreError) {
      console.error(`[client-consent] ${error.message}`);
      return errorResponse('Email consent is not available', 'CONSENT_UNAVAILABLE', req, 503);
    }
    return handleUnexpectedError(error, req);
  }
};
