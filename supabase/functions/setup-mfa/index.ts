import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { getCorsHeaders } from '../_shared/cors.ts';
import { loadKeyring } from '../_shared/keyring.ts';
import { generateBackupCodes, hashBackupCodes } from '../_shared/mfa-backup-codes.ts';
import { requireAuth, getClientIP } from '../_shared/auth.ts';
import { encode as base32Encode } from "https://deno.land/std@0.168.0/encoding/base32.ts";
import { successResponse, errorResponse, handleUnexpectedError } from '../_shared/response.ts';
import { encryptField } from '../_shared/encryption.ts';

/**
 * Setup MFA (Multi-Factor Authentication)
 * Generates TOTP secret, QR code URL, and backup codes
 */

// Generate a cryptographically secure random secret
function generateSecret(length = 20): Uint8Array {
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  return array;
}



// Generate TOTP URI for authenticator apps
function generateTotpUri(secret: string, email: string, issuer = 'AgentBio'): string {
  const encodedIssuer = encodeURIComponent(issuer);
  const encodedEmail = encodeURIComponent(email);
  return `otpauth://totp/${encodedIssuer}:${encodedEmail}?secret=${secret}&issuer=${encodedIssuer}&algorithm=SHA1&digits=6&period=30`;
}

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req.headers.get('origin'));

  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') as string;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') as string;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Authenticate user
    const user = await requireAuth(req, supabase);
    const clientIP = getClientIP(req);

    // Check if MFA is already enabled
    const { data: existingMfa } = await supabase
      .from('user_mfa_settings')
      .select('mfa_enabled, verified_at')
      .eq('user_id', user.id)
      .single();

    if (existingMfa?.mfa_enabled && existingMfa?.verified_at) {
      return errorResponse('MFA is already enabled. Please disable it first to set up again.', 'AUTH_MFA_ALREADY_ENABLED', req, 400);
    }

    // Generate TOTP secret (20 bytes = 160 bits, recommended for SHA1)
    const secretBytes = generateSecret(20);
    const secret = base32Encode(secretBytes);

    // Generate backup codes
    // US-704: 80-bit codes, stored keyed (HMAC-SHA-384) once PII_KEYRING is set.
    const backupCodes = generateBackupCodes();
    const hashedBackupCodes = await hashBackupCodes(backupCodes, user.id, loadKeyring());

    // Generate TOTP URI for QR code (uses the plaintext secret; only ever
    // returned to the enrolling user, never persisted in plaintext).
    const totpUri = generateTotpUri(secret, user.email || 'user');

    // Encrypt the TOTP secret at rest: enc:v2 bound to this user's
    // user_mfa_settings row (US-694), or enc:v1 until PII_KEYRING is set.
    const encryptedSecret = await encryptField(secret, { field: 'user_mfa_settings.totp_secret', rowId: user.id });

    // Store secret temporarily (not verified yet)
    const { error: upsertError } = await supabase
      .from('user_mfa_settings')
      .upsert({
        user_id: user.id,
        mfa_enabled: false,
        mfa_method: 'totp',
        totp_secret: encryptedSecret,
        backup_codes: hashedBackupCodes,
        backup_codes_generated_at: new Date().toISOString(),
        verified_at: null,
        failed_attempts: 0,
        locked_until: null,
        updated_at: new Date().toISOString(),
      }, {
        onConflict: 'user_id'
      });

    if (upsertError) {
      console.error('Error storing MFA settings:', upsertError);
      return errorResponse('Failed to setup MFA', 'AUTH_MFA_SETUP_FAILED', req, 500);
    }

    // Log the setup attempt
    await supabase.from('mfa_verification_logs').insert({
      user_id: user.id,
      method: 'totp',
      status: 'success',
      ip_address: clientIP,
      user_agent: req.headers.get('user-agent'),
    });

    // Audit trail: MFA enrollment initiated.
    await supabase
      .rpc('log_audit_event', {
        p_user_id: user.id,
        p_action: 'mfa_setup',
        p_status: 'success',
        p_resource_type: 'mfa',
        p_ip_address: clientIP,
        p_user_agent: req.headers.get('user-agent'),
        p_details: JSON.stringify({ method: 'totp' }),
      })
      .then(undefined, () => undefined);

    return successResponse({
      secret,
      totpUri,
      backupCodes,
      message: 'Scan the QR code with your authenticator app, then verify with a code'
    }, req);
  } catch (error) {
    console.error('MFA Setup Error:', error instanceof Error ? error.message : error);
    return handleUnexpectedError(error, req);
  }
});
