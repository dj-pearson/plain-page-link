/**
 * Supabase Edge Function: resend-webhook (US-448)
 *
 * Receives Resend's email.bounced and email.complained webhooks and records
 * the recipient in email_suppressions (by keyed hash, like email-unsubscribe),
 * so a hard bounce or a spam complaint stops every later drip send: the drip
 * senders already ask isSuppressed() before each email.
 *
 * Set up: Resend > Webhooks > Add endpoint `<functions-url>/resend-webhook`,
 * events email.bounced and email.complained, then store the endpoint's signing
 * secret (whsec_...) as RESEND_WEBHOOK_SECRET.
 *
 * Every request must carry a valid Svix signature over the raw body, made
 * within the last five minutes; anything else gets 401 and touches nothing.
 * Events that suppress nobody (delivered, opened, a transient bounce) answer
 * 200 so Resend does not retry them.
 */
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.7';
import { writeLookupHash } from '../_shared/lookup-hash.ts';
import { loadKeyring, type Keyring } from '../_shared/keyring.ts';
import { unsubscribeSecret } from '../_shared/marketing-unsubscribe.ts';
import { suppressionFromEvent, verifyResendWebhook } from '../_shared/resend-webhook.ts';

const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...extra } });

serve(async (req) => {
  // Server to server only: no CORS, no browser caller.
  if (req.method !== 'POST') {
    return json(405, { error: 'Method not allowed' }, { Allow: 'POST' });
  }

  // An unsigned request is refused before anything else, configured or not:
  // it cannot be Resend, so there is nothing to retry.
  if (!req.headers.get('svix-id') || !req.headers.get('svix-timestamp') || !req.headers.get('svix-signature')) {
    return json(401, { error: 'Invalid signature' });
  }

  const webhookSecret = Deno.env.get('RESEND_WEBHOOK_SECRET');
  // h2 once PII_KEYRING is set (US-711). An invalid ring is a 503 (Resend
  // retries) rather than a silent fall back to v1.
  let keyring: Keyring | null;
  try {
    keyring = loadKeyring();
  } catch (err) {
    console.error('[resend-webhook] PII_KEYRING is invalid:', (err as Error).message);
    return json(503, { error: 'Webhook not configured' });
  }
  // US-718: either key can fingerprint the address (h2 with the keyring).
  const hashSecret = unsubscribeSecret();
  if (!webhookSecret || !webhookSecret.trim() || (!hashSecret && !keyring)) {
    // 503 makes Resend retry, so events received before the secret is set are
    // not lost once it is.
    console.error('[resend-webhook] RESEND_WEBHOOK_SECRET, or both PII_KEYRING and PII_ENCRYPTION_KEY, are not set');
    return json(503, { error: 'Webhook not configured' });
  }
  const lookupKeys = { keyring, legacySecret: hashSecret };

  try {
    const rawBody = await req.text();
    const verified = await verifyResendWebhook(req.headers, rawBody, webhookSecret.trim());
    if (verified.ok === false) {
      if (verified.reason === 'bad_secret') {
        console.error('[resend-webhook] RESEND_WEBHOOK_SECRET is not a valid whsec_ secret');
        return json(503, { error: 'Webhook not configured' });
      }
      return json(401, { error: 'Invalid signature' });
    }

    let event: unknown;
    try {
      event = JSON.parse(rawBody);
    } catch {
      return json(400, { error: 'Invalid JSON' });
    }

    const decision = suppressionFromEvent(event);
    if (!decision) return json(200, { received: true, suppressed: 0 });

    const hashed = await Promise.all(
      decision.emails.map(async (email) => ({
        email_hash: await writeLookupHash(lookupKeys, 'email', email),
        source: 'resend',
        method: decision.method,
      }))
    );
    const rows = hashed.filter((row): row is typeof row & { email_hash: string } => row.email_hash !== null);

    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    // An address already stored in this form keeps its original row. The same
    // address may also hold a v1 or another kid's h2 row (US-711); US-712
    // collapses those.
    const { error } = await supabase
      .from('email_suppressions')
      .upsert(rows, { onConflict: 'email_hash', ignoreDuplicates: true });
    if (error) throw error;

    return json(200, { received: true, suppressed: rows.length });
  } catch (error) {
    // 500 so Resend retries: a lost complaint means mailing someone who asked us not to.
    console.error('[resend-webhook] failed:', error instanceof Error ? error.message : String(error));
    return json(500, { error: 'Could not record the event' });
  }
});
