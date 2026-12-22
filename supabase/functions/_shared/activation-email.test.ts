import { describe, expect, it } from 'vitest';
import { buildNudgeEmail, STEP_WORDS } from './activation-email.ts';
import { signUnsubscribe } from './marketing-unsubscribe.ts';
import { buildCompletionSteps } from './profile-completion.ts';

const USER = '3f2b6c1e-9a4d-4e8b-8c2f-1a2b3c4d5e6f';
const CONFIG = {
  siteUrl: 'https://site.test', functionsUrl: 'https://fn.test', secret: 'k', address: '1 Main St, Austin, TX 78701',
};
const STEPS = buildCompletionSteps(
  {
    avatar_url: null, bio: null, phone: null, email_display: null, theme: null, brokerage_logo: null,
    service_cities: null, service_zip_codes: null, is_published: false,
  },
  { listings: 0, testimonials: 0, links: 0, clients: 0, linkCopied: false }
);
const build = (over: Partial<Parameters<typeof buildNudgeEmail>[0]> = {}) =>
  buildNudgeEmail({ userId: USER, email: 'dana@example.test', fullName: 'Dana', nudge: 1, step: STEPS[1], ...over }, CONFIG);

describe('the setup email (US-702)', () => {
  it('has words for exactly the steps the checklist has (US-723)', () => {
    expect(Object.keys(STEP_WORDS).sort()).toEqual(STEPS.map((s) => s.id).sort());
    expect(STEPS.map((s) => s.id)).toEqual(expect.arrayContaining(['share-link', 'clients']));
  });

  it.each(STEPS)('$id: names that one step and links to it, and to nothing else in the dashboard', async (step) => {
    const mail = await build({ step });
    expect(mail.subject).toBe(STEP_WORDS[step.id].subject);
    for (const part of [mail.body, mail.html!]) {
      expect(part.match(/https:\/\/site\.test\/dashboard[^\s"<]*/g)).toEqual([`https://site.test${step.link}`]);
    }
  });

  it('carries the one-click headers, a signed unsubscribe link and the postal address', async () => {
    const mail = await build();
    const token = await signUnsubscribe('activation', USER, 'k');
    expect(mail.headers).toEqual({
      'List-Unsubscribe': `<https://fn.test/email-unsubscribe?l=activation&c=${USER}&t=${token}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
    for (const part of [mail.body, mail.html!]) {
      expect(part).toContain('https://site.test/unsubscribe?l=activation');
      expect(part).toContain(CONFIG.address);
    }
    // Lead emails go on after an unsubscribe, so it must not promise silence.
    expect(mail.html).not.toContain('we will not email you again');
  });

  it('escapes the name, and does without one', async () => {
    expect((await build({ fullName: '<b>Dana</b>' })).html).toContain('Hi &lt;b&gt;Dana&lt;/b&gt;,');
    expect((await build({ fullName: '  ' })).body).toMatch(/^Hi,\n/);
  });

  it('says it is the last one only on the second', async () => {
    expect((await build()).body).not.toMatch(/last reminder/);
    expect((await build({ nudge: 2 })).body).toMatch(/last reminder/);
  });
});
