/**
 * Email a client the details of their appointment (US-727). See
 * appointmentEmail.ts for the rules and _shared/client-email.ts for who may be
 * emailed. The agent is the one the token names.
 *
 * Logs codes only: never a name, an address, a place or a database message.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { requireAuth } from '../_shared/auth.ts';
import { clientEmailDeps } from '../_shared/client-email.ts';
import { requireSecondFactor } from '../_shared/second-factor.ts';
import { getCorsHeaders } from '../_shared/cors.ts';
import { checkRateLimitDb, type RateLimitConfig } from '../_shared/rate-limiter.ts';
import {
  errorResponse,
  handleUnexpectedError,
  methodNotAllowedResponse,
  rateLimitResponse,
  successResponse,
} from '../_shared/response.ts';
import {
  checkAppointmentEmail,
  parseAppointmentEmailRequest,
  sendAppointmentEmail,
  type AppointmentEmailDeps,
  type AppointmentRow,
} from './appointmentEmail.ts';

const RATE_LIMIT: RateLimitConfig = { maxRequests: 60, windowSeconds: 60, failClosed: true };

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
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') as string,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') as string
    );
    const user = await requireAuth(req, supabase);
    await requireSecondFactor(req);
    const rateLimit = await checkRateLimitDb(supabase, `user:${user.id}`, 'appointment-email', RATE_LIMIT);
    if (!rateLimit.allowed) {
      return rateLimitResponse(rateLimit.retryAfterSeconds, req, 'Too many requests.');
    }

    const request = parseAppointmentEmailRequest(await req.json().catch(() => null));
    if (!request) return errorResponse('Name one appointment or one client.', 'REQUEST_VALIDATION_FAILED', req, 400);

    const deps: AppointmentEmailDeps = {
      agentId: user.id,
      email: clientEmailDeps(supabase, 'appointment-email'),
      store: {
        async appointment(id) {
          // Never `notes`: they hold door and lockbox codes.
          const { data, error } = await supabase
            .from('appointments')
            .select(
              'id, contact_id, lead_id, kind, starts_at, ends_at, location, status, sequence, updated_at, contacts!appointments_contact_id_fkey(first_name), leads!appointments_lead_id_fkey(name)'
            )
            .eq('id', id)
            .eq('user_id', user.id)
            .maybeSingle();
          if (error) throw new StoreError('appointment', error);
          if (!data) return null;
          const { contacts, leads, ...row } = data as unknown as Omit<AppointmentRow, 'person_name'> & {
            contacts: { first_name: string } | null;
            leads: { name: string } | null;
          };
          return { ...row, person_name: contacts?.first_name ?? leads?.name ?? null };
        },
        async agent() {
          const { data, error } = await supabase
            .from('profiles')
            .select('full_name, timezone')
            .eq('id', user.id)
            .maybeSingle();
          if (error) throw new StoreError('profile', error);
          return data;
        },
        async wasTold(appointmentId, personId, exceptKey) {
          // Both ids are uuids, so neither can widen the pattern.
          const { data, error } = await supabase
            .from('client_email_sends')
            .select('id')
            .eq('user_id', user.id)
            .like('idempotency_key', `appointment:${appointmentId}:%:${personId}`)
            .neq('idempotency_key', exceptKey)
            .in('status', ['sent', 'unknown'])
            .limit(1);
          if (error) throw new StoreError('sends', error);
          return data.length > 0;
        },
      },
    };

    const answer =
      request.action === 'check'
        ? await checkAppointmentEmail(deps, request.person)
        : await sendAppointmentEmail(deps, request.appointmentId);
    return successResponse(answer, req);
  } catch (error) {
    if (error instanceof StoreError) {
      // Raised before the email, never during it.
      console.error(`[appointment-email] ${error.message}`);
      return errorResponse('Nothing was sent. Please try again.', 'APPOINTMENT_EMAIL_UNAVAILABLE', req, 503);
    }
    return handleUnexpectedError(error, req);
  }
};
