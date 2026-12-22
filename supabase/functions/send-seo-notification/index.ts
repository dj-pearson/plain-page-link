import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { getCorsHeaders } from '../_shared/cors.ts';
import { isServiceRoleRequest } from '../_shared/service-auth.ts';
import { sendEmail } from '../_shared/email.ts';
import { getSiteUrl } from '../_shared/env.ts';
import { notifyAlert } from './notify.ts';

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req.headers.get('origin'));
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  // verify_jwt is disabled, so enforce the service-role key in code — otherwise
  // any anonymous caller could post an attacker-supplied customMessage to a
  // user's configured Slack for a known alertId.
  if (!isServiceRoleRequest(req)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    const { alertId, notificationType, recipients, customMessage } = await req.json();

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const supabase = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!);

    // Get alert details
    const { data: alert } = await supabase
      .from('seo_alerts')
      .select('*, seo_alert_rules(*)')
      .eq('id', alertId)
      .single();

    if (!alert) {
      throw new Error('Alert not found');
    }

    // Get user notification preferences
    const { data: preferences } = await supabase
      .from('seo_notification_preferences')
      .select('*')
      .eq('user_id', alert.user_id)
      .single();

    const results = await notifyAlert(
      { alert, preferences, notificationType, recipients, customMessage, siteUrl: getSiteUrl(), now: new Date() },
      {
        sendEmail,
        sendSlack: (webhookUrl) => sendSlack(alert, webhookUrl, customMessage),
        async ownerEmail(userId) {
          const { data, error } = await supabase.auth.admin.getUserById(userId);
          if (error) throw new Error(`finding the alert owner's address: ${error.message}`);
          return data.user?.email ?? null;
        },
        // US-201: seo_alerts tracks this in `status`, whose CHECK allows open /
        // acknowledged / resolved / ignored. Only 'open' alerts are moved, so a
        // human who has already resolved or ignored one does not have it
        // reopened by a late notification.
        async acknowledge() {
          const { error } = await supabase
            .from('seo_alerts')
            .update({ status: 'acknowledged', updated_at: new Date().toISOString() })
            .eq('id', alertId)
            .eq('status', 'open');
          if (error) console.error(`[send-seo-notification] alert ${alertId} was sent but not marked: ${error.message}`);
        },
      }
    );
    const failed = results.filter((r) => !r.sent || r.error);
    for (const r of failed) console.error(`[send-seo-notification] ${r.channel} for alert ${alertId}: ${r.error}`);

    console.log(`Sent ${results.filter(r => r.sent).length}/${results.length} notifications for alert ${alertId}`);

    return new Response(
      JSON.stringify({ success: failed.length === 0, results }),
      { status: failed.length === 0 ? 200 : 207, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error: any) {
    console.error('Error sending notification:', error);
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});

async function sendSlack(alert: any, webhookUrl: string, customMessage?: string): Promise<boolean> {
  const severityColors: any = {
    critical: '#dc2626',
    high: '#ea580c',
    medium: '#f59e0b',
    low: '#3b82f6',
  };

  const payload = {
    text: customMessage || `SEO Alert: ${alert.alert_type}`,
    attachments: [{
      color: severityColors[alert.severity] || '#6b7280',
      fields: [
        {
          title: 'Alert Type',
          value: alert.alert_type,
          short: true,
        },
        {
          title: 'Severity',
          value: alert.severity.toUpperCase(),
          short: true,
        },
        {
          title: 'Message',
          value: alert.message,
          short: false,
        },
        {
          title: 'URL',
          value: alert.affected_url || 'N/A',
          short: false,
        },
      ],
      footer: 'SEO Management System',
      ts: Math.floor(new Date(alert.created_at).getTime() / 1000),
    }],
  };

  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  return response.ok;
}
