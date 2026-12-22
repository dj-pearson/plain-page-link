/** US-734: an SEO alert is marked as sent only when it was. */
import { describe, expect, it, vi } from 'vitest';
import { notifyAlert, type NotifyDeps, type NotifyRequest, type SeoPreferences } from './notify.ts';

const prefs = (over: Partial<SeoPreferences> = {}): SeoPreferences => ({
  email_enabled: true, slack_enabled: false, in_app_enabled: false, email_address: null, slack_webhook_url: null, ...over,
});
const request = (over: Partial<NotifyRequest> = {}): NotifyRequest => ({
  alert: {
    id: 'a1', user_id: 'u1', alert_type: 'performance', severity: 'high', title: 'Score fell',
    message: 'Alert triggered: Score fell', affected_url: 'https://agentbio.net/pricing',
  },
  preferences: null,
  siteUrl: 'https://agentbio.net',
  now: new Date('2026-12-22T12:00:00Z'),
  ...over,
});
function deps(over: Partial<NotifyDeps> = {}) {
  return {
    sendEmail: vi.fn<NotifyDeps['sendEmail']>(async () => ({ ok: true })),
    sendSlack: vi.fn(async () => true),
    ownerEmail: vi.fn(async (): Promise<string | null> => 'admin@example.test'),
    acknowledge: vi.fn(async () => {}),
    ...over,
  };
}

describe('an SEO alert by email', () => {
  it('is really sent, to the owner, and then acknowledged', async () => {
    const d = deps();
    const [result] = await notifyAlert(request(), d);
    expect(d.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'admin@example.test',
        subject: 'SEO alert (high): Score fell',
        body: 'Alert triggered: Score fell\n\nPage: https://agentbio.net/pricing\n\nSee it in the SEO dashboard: https://agentbio.net/admin?tab=seo',
      })
    );
    expect(result).toMatchObject({ channel: 'email', sent: true, error: null });
    expect(d.acknowledge).toHaveBeenCalledTimes(1);
  });

  it('stays open, with the reason, when it was not sent', async () => {
    const d = deps({ sendEmail: vi.fn(async () => ({ ok: false, error: 'RESEND_API_KEY is not set' })) });
    const [result] = await notifyAlert(request(), d);
    expect(result).toMatchObject({ sent: false, error: expect.stringContaining('RESEND_API_KEY is not set') });
    expect(d.acknowledge).not.toHaveBeenCalled();
  });

  it('is not sent, and says so, when there is nobody to send it to', async () => {
    const d = deps();
    const [result] = await notifyAlert(request({ alert: { ...request().alert, user_id: null } }), d);
    expect(result).toMatchObject({ sent: false, error: 'no email address to send this alert to' });
    expect(d.sendEmail).not.toHaveBeenCalled();
    expect(d.acknowledge).not.toHaveBeenCalled();
  });

  it.each([
    ['the address in their settings', { preferences: prefs({ email_address: 'seo@example.test' }) }, ['seo@example.test']],
    ['the addresses in the request', { recipients: ['a@x.test', 'b@x.test', 'a@x.test'], preferences: prefs({ email_address: 'seo@example.test' }) }, ['a@x.test', 'b@x.test']],
  ])('goes to %s first', async (_name, over, expected) => {
    const d = deps();
    await notifyAlert(request(over), d);
    expect(d.sendEmail.mock.calls.map(([mail]) => mail.to)).toEqual(expected);
  });

  it('refuses a recipient that is not a plain address', async () => {
    const d = deps();
    const [result] = await notifyAlert(request({ recipients: ['a@x.test', 'x <b@x.test>'] }), d);
    expect(result.sent).toBe(false);
    expect(d.sendEmail).not.toHaveBeenCalled();
  });

  it('reports the ones that failed when others went', async () => {
    const d = deps();
    d.sendEmail.mockResolvedValueOnce({ ok: false, error: 'bounced' });
    const [result] = await notifyAlert(request({ recipients: ['a@x.test', 'b@x.test'] }), d);
    expect(result).toMatchObject({ sent: true, error: '1 of 2 emails not sent: bounced' });
    expect(d.acknowledge).toHaveBeenCalled();
  });
});

describe('the other channels', () => {
  it('the dashboard copy alone does not count as telling anyone', async () => {
    const d = deps({ sendEmail: vi.fn(async () => ({ ok: false, error: 'down' })) });
    const results = await notifyAlert(request({ preferences: prefs({ in_app_enabled: true }) }), d);
    expect(results.map((r) => [r.channel, r.sent])).toEqual([['email', false], ['in_app', true]]);
    expect(d.acknowledge).not.toHaveBeenCalled();
  });

  it('Slack counts when Slack took it, and an unset webhook is reported', async () => {
    const d = deps();
    const slack = prefs({ email_enabled: false, slack_enabled: true });
    expect(await notifyAlert(request({ preferences: slack }), d)).toMatchObject([{ sent: false, error: expect.stringContaining('webhook') }]);
    expect(d.acknowledge).not.toHaveBeenCalled();
    await notifyAlert(request({ preferences: { ...slack, slack_webhook_url: 'https://hooks.example/1' } }), d);
    expect(d.acknowledge).toHaveBeenCalledTimes(1);
  });
});
