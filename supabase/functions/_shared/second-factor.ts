/**
 * The rule of mfa_satisfied() for functions that use the service role (US-738).
 *
 * RLS does not bind the service role, so a function that has only checked that
 * the caller is signed in would hand an agent's clients to somebody who has the
 * password and not the second factor. This asks the database the same question
 * its policies ask, with the caller's own token, so there is one rule and it
 * starts for functions and tables at the same moment: when
 * supabase/migrations/pending/20260901000002 is applied.
 *
 *   true                      go ahead: no second factor, or it was completed
 *   the function is missing   go ahead: the rule is not in force yet
 *   false                     403 AUTH_MFA_REQUIRED
 *   anything else             503: a rule that could not be checked was not met
 *
 * Call it straight after the caller is authenticated and before any clients'
 * details are read or changed. Scheduled jobs and other callers that hold the
 * service-role key have no second factor and do not call it.
 * second-factor.test.ts fails when a function that needs it leaves it out.
 */
import { HttpError, isHttpError } from './http-error.ts';

/** PostgREST and Postgres for "there is no such function". */
const NOT_IN_FORCE = new Set(['PGRST202', '42883']);
const TIMEOUT_MS = 10_000;

const unavailable = () =>
  new HttpError('We could not check your sign-in. Please try again.', 503, 'AUTH_CHECK_UNAVAILABLE');

export async function requireSecondFactor(req: Request): Promise<void> {
  let status: number;
  let answer: unknown;
  try {
    const response = await fetch(`${Deno.env.get('SUPABASE_URL')}/rest/v1/rpc/mfa_satisfied`, {
      method: 'POST',
      headers: {
        // apikey only opens the gateway; whose rule is asked about is the
        // Authorization below. Without the fallback, an app with no anon key
        // set would refuse every agent their clients' details.
        apikey: Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
        Authorization: req.headers.get('Authorization') ?? '',
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = response.status;
    answer = await response.json();
  } catch {
    console.error('[second-factor] no answer');
    throw unavailable();
  }

  if (status === 200 && answer === true) return;
  if (status === 200 && answer === false) {
    throw new HttpError(
      'Enter your two-step sign-in code to see your clients’ details.',
      403,
      'AUTH_MFA_REQUIRED'
    );
  }
  const code = (answer as { code?: unknown } | null)?.code;
  if (status !== 200 && typeof code === 'string' && NOT_IN_FORCE.has(code)) return;
  console.error(`[second-factor] could not check (${status} ${typeof code === 'string' ? code : 'no code'})`);
  throw unavailable();
}

/** For functions whose own catch block would answer 500 and drop the code. */
export function isSecondFactorError(error: unknown): boolean {
  return isHttpError(error) && ['AUTH_MFA_REQUIRED', 'AUTH_CHECK_UNAVAILABLE'].includes(error.code);
}
