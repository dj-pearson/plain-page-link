/**
 * Telling someone about an SEO alert (US-734).
 *
 * The email channel used to print a log line and report the alert as sent,
 * which also marked it acknowledged. Now an email is sent, to the first of:
 * the addresses named in the request, the alert owner's own notification
 * address, the address they sign in with. An alert is acknowledged only once an
 * email or a Slack message has really gone.
 *
 * No Deno globals here, so it runs under vitest.
 */
import type { EmailOptions, SendEmailResult } from '../_shared/email.ts';

export interface SeoAlert {
  id: string;
  user_id: string | null;
  alert_type: string;
  severity: string;
  title: string;
  message: string;
  affected_url: string | null;
}

export interface SeoPreferences {
  email_enabled: boolean | null;
  slack_enabled: boolean | null;
  in_app_enabled: boolean | null;
  email_address: string | null;
  slack_webhook_url: string | null;
}

export interface NotifyDeps {
  sendEmail(email: EmailOptions): Promise<SendEmailResult>;
  sendSlack(webhookUrl: string): Promise<boolean>;
  /** The address the alert's owner signs in with. */
  ownerEmail(userId: string): Promise<string | null>;
  /** Moves the alert from open to acknowledged. */
  acknowledge(): Promise<void>;
}

export interface NotifyRequest {
  alert: SeoAlert;
  preferences: SeoPreferences | null;
  notificationType?: string;
  recipients?: unknown;
  customMessage?: string;
  siteUrl: string;
  now: Date;
}

export interface ChannelResult {
  channel: string;
  sent: boolean;
  error: string | null;
  timestamp: string;
}

const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const MAX_RECIPIENTS = 20;

export function alertEmail(alert: SeoAlert, siteUrl: string, customMessage?: string): Omit<EmailOptions, 'to'> {
  return {
    fromName: 'AgentBio',
    subject: `SEO alert (${alert.severity}): ${alert.title}`.replace(/\s+/g, ' ').slice(0, 200),
    body: [
      customMessage || alert.message,
      alert.affected_url ? `Page: ${alert.affected_url}` : null,
      `See it in the SEO dashboard: ${siteUrl}/admin?tab=seo`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
}

async function emailRecipients(req: NotifyRequest, deps: NotifyDeps): Promise<string[]> {
  const named = Array.isArray(req.recipients) ? req.recipients : req.recipients ? [req.recipients] : [];
  if (named.length > 0) {
    const valid = named.filter((to): to is string => typeof to === 'string' && ADDRESS.test(to));
    if (valid.length < named.length || valid.length > MAX_RECIPIENTS) {
      throw new Error(`recipients must be up to ${MAX_RECIPIENTS} plain email addresses`);
    }
    return [...new Set(valid)];
  }
  const own = req.preferences?.email_address?.trim();
  if (own && ADDRESS.test(own)) return [own];
  const login = req.alert.user_id ? await deps.ownerEmail(req.alert.user_id) : null;
  if (!login) throw new Error('no email address to send this alert to');
  return [login];
}

async function sendAlertEmail(req: NotifyRequest, deps: NotifyDeps): Promise<{ sent: boolean; error: string | null }> {
  const recipients = await emailRecipients(req, deps);
  const email = alertEmail(req.alert, req.siteUrl, req.customMessage);
  const failures: string[] = [];
  for (const to of recipients) {
    const result = await deps.sendEmail({ ...email, to });
    if (!result.ok) failures.push(result.error ?? 'send failed');
  }
  return {
    sent: failures.length < recipients.length,
    error: failures.length ? `${failures.length} of ${recipients.length} emails not sent: ${failures[0]}` : null,
  };
}

export async function notifyAlert(req: NotifyRequest, deps: NotifyDeps): Promise<ChannelResult[]> {
  const { preferences } = req;
  // US-207: these are columns, one per channel. No settings row still means email.
  const channels = req.notificationType
    ? [req.notificationType]
    : preferences
      ? [preferences.email_enabled && 'email', preferences.slack_enabled && 'slack', preferences.in_app_enabled && 'in_app'].filter(
          (channel): channel is string => !!channel
        )
      : ['email'];

  const results: ChannelResult[] = [];
  let told = false;
  for (const channel of channels) {
    let outcome: { sent: boolean; error: string | null };
    try {
      if (channel === 'email') {
        outcome = await sendAlertEmail(req, deps);
      } else if (channel === 'slack') {
        if (!preferences?.slack_webhook_url) throw new Error('no Slack webhook URL is configured');
        const sent = await deps.sendSlack(preferences.slack_webhook_url);
        outcome = { sent, error: sent ? null : 'Slack refused the message' };
      } else if (channel === 'in_app') {
        // The alert row is the notification. Nobody has been told yet, so it
        // stays open.
        outcome = { sent: true, error: null };
      } else {
        throw new Error('unknown channel');
      }
    } catch (error) {
      outcome = { sent: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (outcome.sent && channel !== 'in_app') told = true;
    results.push({ channel, ...outcome, timestamp: req.now.toISOString() });
  }

  if (told) await deps.acknowledge();
  return results;
}
