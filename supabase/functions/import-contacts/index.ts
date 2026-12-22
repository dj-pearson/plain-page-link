/**
 * Import past clients from a spreadsheet (US-700).
 *
 * The browser reads the file and sends it here in batches of rows. The agent
 * is the one the token names; a user id in the body is ignored. Email and
 * phone are encrypted before anything is stored. See importContacts.ts for the
 * order of work and why a batch can be sent again, and import_contacts()
 * (20261222000700) for the duplicate check and plan limit.
 *
 * Rows hold other people's names, numbers and birthdays: only counts and error
 * codes are logged, never a database message (it can quote the failing row) or
 * a JSON parse error (it quotes the body).
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { requireAuth } from '../_shared/auth.ts';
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
import { decryptSecret, encryptSecretBatch } from '../_shared/encryption.ts';
import { IMPORT_MAX_BODY_CHARS } from '../_shared/contact-import.ts';
import {
  hashUnhashedContacts,
  supabaseContactHashStore,
} from '../_shared/contact-lookup-hashes.ts';
import {
  CannotCheckExistingError,
  importBatch,
  parseImportRequest,
  type WriteResult,
} from './importContacts.ts';

/** A full file is 20 batches, plus the calls that fingerprint existing clients. */
const RATE_LIMIT: RateLimitConfig = { maxRequests: 60, windowSeconds: 60, failClosed: false };

/** Existing clients fingerprinted per request, two 100k-iteration decrypts each. */
const HASH_BATCH = 80;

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

    const rateLimit = await checkRateLimitDb(
      supabase,
      `user:${user.id}`,
      'import-contacts',
      RATE_LIMIT
    );
    if (!rateLimit.allowed) {
      return rateLimitResponse(rateLimit.retryAfterSeconds, req, 'Too many requests.');
    }

    const tooLarge = () =>
      errorResponse('That is too much at once', 'UPLOAD_FILE_TOO_LARGE', req, 413);
    // A character is at most three bytes of UTF-8 per UTF-16 unit.
    if (Number(req.headers.get('content-length') ?? 0) > IMPORT_MAX_BODY_CHARS * 3) {
      return tooLarge();
    }
    const text = await req.text();
    if (text.length > IMPORT_MAX_BODY_CHARS) return tooLarge();

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return errorResponse('The request is not valid JSON', 'REQUEST_VALIDATION_FAILED', req, 400);
    }
    const parsed = parseImportRequest(body);
    if (parsed.ok === false) {
      return errorResponse(parsed.message, 'REQUEST_VALIDATION_FAILED', req, 400);
    }

    const hashSecret = Deno.env.get('PII_ENCRYPTION_KEY') ?? Deno.env.get('ENCRYPTION_KEY');
    if (!hashSecret) {
      return errorResponse('Importing is not configured', 'IMPORT_UNAVAILABLE', req, 503);
    }

    const response = await importBatch(
      {
        hashSecret,
        today: new Date(),
        encrypt: encryptSecretBatch,
        hashExisting: () =>
          hashUnhashedContacts(
            {
              hashSecret,
              decrypt: async (value) => {
                if (!value) return null;
                try {
                  const plain = (await decryptSecret(value)) ?? null;
                  // A value that will not open has nothing to fingerprint.
                  return plain && !plain.startsWith('enc:v1:') ? plain : null;
                } catch {
                  return null;
                }
              },
              ...supabaseContactHashStore(supabase),
            },
            user.id,
            HASH_BATCH
          ),
        write: async (rows) => {
          const { data, error } = await supabase.rpc('import_contacts', {
            _user_id: user.id,
            _rows: rows,
          });
          if (error) throw new Error(`import_contacts failed (${error.code || 'no code'})`);
          return data as WriteResult;
        },
      },
      user.id,
      parsed.request
    );
    return successResponse(response, req);
  } catch (error) {
    if (error instanceof CannotCheckExistingError) {
      console.error('[import-contacts] existing contacts could not be fingerprinted');
      return errorResponse(
        'We could not check your existing clients, so nothing was added',
        'IMPORT_UNAVAILABLE',
        req,
        503
      );
    }
    return handleUnexpectedError(error, req);
  }
};
