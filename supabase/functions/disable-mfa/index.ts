import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { getCorsHeaders } from '../_shared/cors.ts';
import { loadKeyring } from '../_shared/keyring.ts';
import { findBackupCode, isBackupCodeShaped } from '../_shared/mfa-backup-codes.ts';
import { requireAuth, getClientIP } from '../_shared/auth.ts';
import { verifyTotp } from '../_shared/totp.ts';
import { successResponse, errorResponse, handleUnexpectedError } from '../_shared/response.ts';
import { decryptField } from '../_shared/encryption.ts';

/**
 * Disable MFA
 * Requires verification of current MFA code before disabling
 */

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

    const { code, password } = await req.json();

    if (!code) {
      return errorResponse('Verification code is required to disable MFA', 'REQUEST_VALIDATION_FAILED', req);
    }

    // Get MFA settings
    const { data: mfaSettings, error: mfaError } = await supabase
      .from('user_mfa_settings')
      .select('*')
      .eq('user_id', user.id)
      .single();

    if (mfaError || !mfaSettings || !mfaSettings.mfa_enabled) {
      return errorResponse('MFA is not enabled for this account', 'AUTH_MFA_INVALID', req);
    }

    // Check if locked
    if (mfaSettings.locked_until && new Date(mfaSettings.locked_until) > new Date()) {
      return errorResponse('Account is temporarily locked due to too many failed attempts', 'AUTH_LOGIN_RATE_LIMITED', req, 429);
    }

    const normalizedCode = code.replace(/\s/g, '');
    let isValid = false;

    // Check backup code first
    if (isBackupCodeShaped(normalizedCode)) {
      isValid = (await findBackupCode(normalizedCode, mfaSettings.backup_codes, user.id, loadKeyring())) !== -1;
    } else {
      // Decrypt the at-rest TOTP secret (passes through legacy plaintext).
      const totpSecret = (await decryptField(mfaSettings.totp_secret, { field: 'user_mfa_settings.totp_secret', rowId: user.id })) as string;
      isValid = await verifyTotp(totpSecret, normalizedCode);
    }

    // Log verification attempt
    await supabase.from('mfa_verification_logs').insert({
      user_id: user.id,
      method: 'totp',
      status: isValid ? 'success' : 'failed',
      ip_address: clientIP,
      user_agent: req.headers.get('user-agent'),
      failure_reason: isValid ? null : 'Invalid code for MFA disable',
    });

    if (!isValid) {
      await supabase.rpc('increment_mfa_failed_attempts', { p_user_id: user.id });
      return errorResponse('Invalid verification code', 'AUTH_MFA_INVALID', req);
    }

    // Disable MFA
    const { error: updateError } = await supabase
      .from('user_mfa_settings')
      .update({
        mfa_enabled: false,
        totp_secret: null,
        backup_codes: [],
        verified_at: null,
        failed_attempts: 0,
        locked_until: null,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', user.id);

    if (updateError) {
      return errorResponse('Failed to disable MFA', 'AUTH_MFA_INVALID', req, 500);
    }

    // Revoke all trusted devices
    await supabase
      .from('mfa_trusted_devices')
      .update({
        revoked: true,
        revoked_at: new Date().toISOString(),
      })
      .eq('user_id', user.id);

    // Audit trail: MFA disabled.
    await supabase
      .rpc('log_audit_event', {
        p_user_id: user.id,
        p_action: 'mfa_disable',
        p_status: 'success',
        p_resource_type: 'mfa',
        p_ip_address: clientIP,
        p_user_agent: req.headers.get('user-agent'),
        p_details: JSON.stringify({ method: 'totp' }),
      })
      .then(undefined, () => undefined);

    return successResponse({ message: 'MFA has been disabled successfully' }, req);
  } catch (error) {
    console.error('MFA Disable Error:', error instanceof Error ? error.message : error);
    return handleUnexpectedError(error, req);
  }
});
