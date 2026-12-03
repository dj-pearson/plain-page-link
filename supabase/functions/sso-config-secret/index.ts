/**
 * US-714: set or clear an enterprise SSO connection's OIDC client secret.
 *
 *   POST { configId: uuid, secret: string | null }  → { configId, secretSet }
 *
 * Admins only. The secret is sealed for its row (enc:v2 under PII_KEYRING,
 * enc:v1 until it is set) and written with the service role: the browser
 * holds no privilege on the column at all, so it can replace the secret but
 * never read it back. The response never echoes it.
 */
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { getCorsHeaders } from '../_shared/cors.ts';
import { requireAdmin } from '../_shared/auth.ts';
import { successResponse, errorResponse, handleUnexpectedError } from '../_shared/response.ts';
import { encryptField } from '../_shared/encryption.ts';
import { SSO_SECRET_FIELD, parseSetSecretBody } from '../_shared/sso-secret.ts';

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req.headers.get('origin'));
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return errorResponse('Method not allowed', 'METHOD_NOT_ALLOWED', req, 405);

  try {
    const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    await requireAdmin(req, service);

    const parsed = parseSetSecretBody(await req.json().catch(() => null));
    if (parsed.ok === false) return errorResponse(parsed.message, 'VALIDATION_ERROR', req, 400);

    const { data: config, error: readError } = await service
      .from('enterprise_sso_config')
      .select('id')
      .eq('id', parsed.configId)
      .maybeSingle();
    if (readError) throw readError;
    if (!config) return errorResponse('SSO configuration not found', 'NOT_FOUND', req, 404);

    const sealed = parsed.secret
      ? await encryptField(parsed.secret, { field: SSO_SECRET_FIELD, rowId: parsed.configId })
      : null;
    if (parsed.secret && (typeof sealed !== 'string' || !sealed.startsWith('enc:'))) {
      throw new Error('The SSO client secret could not be sealed');
    }

    const { error: writeError } = await service
      .from('enterprise_sso_config')
      .update({ oidc_client_secret: sealed, updated_at: new Date().toISOString() })
      .eq('id', parsed.configId);
    if (writeError) throw writeError;

    return successResponse({ configId: parsed.configId, secretSet: sealed !== null }, req);
  } catch (error) {
    return handleUnexpectedError(error, req);
  }
});
