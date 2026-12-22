/**
 * US-469: the privacy policy listed things every marketing email carries, and
 * nobody had checked them against the emails. One was not true of any email
 * ("identification as an advertisement"), and the provider it named was one we
 * do not use.
 *
 * Each statement in the policy's email section is listed here with the check
 * that makes it true. A statement added to the page without a check fails, and
 * so does a check whose code goes away.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { render, within } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it } from 'vitest';
import PrivacyPolicy from '@/pages/legal/PrivacyPolicy';
import {
  unsubscribeFooterHtml,
  unsubscribeFooterText,
} from './marketing-unsubscribe.ts';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

/** Everything that sends marketing email, and where its message is built. */
const SENDERS = [
  'supabase/functions/send-listing-generator-email/index.ts',
  'supabase/functions/send-bio-analyzer-email/index.ts',
  'supabase/functions/_shared/free-tool-drip.ts',
  'supabase/functions/_shared/activation-email.ts',
];

const LINKS = { pageUrl: 'https://agentbio.net/unsubscribe?t=1', oneClickUrl: 'https://f.test/1' };
const footers = [
  unsubscribeFooterHtml(LINKS, 'Because you asked.', '123 Main St'),
  unsubscribeFooterText(LINKS, 'Because you asked.', '123 Main St'),
];
const everySenderUsesTheFooter = () => {
  for (const sender of SENDERS) {
    const src = read(sender);
    expect(src, sender).toContain('unsubscribeFooterHtml(');
    expect(src, sender).toContain('unsubscribeFooterText(');
  }
};

/** "All marketing emails include:" */
const INCLUDES: Record<string, () => void> = {
  'The reason you are receiving it': () => {
    everySenderUsesTheFooter();
    for (const footer of footers) expect(footer).toContain('Because you asked.');
  },
  // True once COMPANY_POSTAL_ADDRESS is set on the functions deployment.
  'Our valid physical postal address': () => {
    everySenderUsesTheFooter();
    for (const footer of footers) expect(footer).toContain('AgentBio, 123 Main St');
  },
  'A clear and conspicuous unsubscribe mechanism': () => {
    everySenderUsesTheFooter();
    for (const footer of footers) expect(footer).toContain('https://agentbio.net/unsubscribe?t=1');
    for (const sender of SENDERS) expect(read(sender), sender).toContain('unsubscribeHeaders(');
  },
  'Accurate "From" and subject line information': () => {
    // One From address, ours; none of the marketing senders sets another.
    for (const sender of SENDERS) expect(read(sender), sender).not.toMatch(/^\s*from:/m);
    expect(read('supabase/functions/_shared/email.ts')).toContain("'noreply@agentbio.net'");
  },
};

/** "You may opt out of marketing emails at any time by:" */
const OPT_OUTS: Record<string, () => void> = {
  'Clicking the "Unsubscribe" link in any marketing email': () => {
    expect(read('src/App.tsx')).toContain('path="/unsubscribe"');
    for (const sender of [
      ...SENDERS.slice(0, 2),
      'supabase/functions/scheduled-maintenance/drip-store.ts',
    ]) {
      expect(read(sender), sender).toContain('await isSuppressed(');
    }
    expect(read('supabase/functions/scheduled-maintenance/nudges.ts')).toContain(
      'email_suppressions'
    );
  },
  'Turning off "Setup tips" in your account settings, which stops our emails about setting up your page':
    () => {
      expect(read('src/components/settings/LeadNotificationPreferences.tsx')).toContain(
        'Setup tips'
      );
    },
  // Answered by a person, not by code.
  'Emailing privacy@agentbio.net with "Unsubscribe" in the subject line': () => undefined,
};

let policy: HTMLElement;
beforeAll(() => {
  // A copy: the original is unmounted after the first test.
  policy = render(
    createElement(HelmetProvider, null, createElement(MemoryRouter, null, createElement(PrivacyPolicy)))
  ).container.cloneNode(true) as HTMLElement;
});

/** The items of the list that follows the paragraph starting with `lead`. */
function listAfter(lead: string): string[] {
  const p = [...policy.querySelectorAll('p')].find((el) =>
    el.textContent?.replace(/\s+/g, ' ').includes(lead)
  );
  const list = p?.nextElementSibling as HTMLElement;
  return within(list)
    .getAllByRole('listitem')
    .map((li) => li.textContent!.replace(/\s+/g, ' ').trim());
}

describe('privacy policy, section 5.1: what every marketing email carries', () => {
  it('states only what is checked here', () => {
    expect(listAfter('All marketing emails include:')).toEqual(Object.keys(INCLUDES));
  });
  it.each(Object.entries(INCLUDES))('%s', (_claim, check) => check());
});

describe('privacy policy, section 5.1: ways to opt out', () => {
  it('states only what is checked here', () => {
    expect(listAfter('You may opt out of marketing emails')).toEqual(Object.keys(OPT_OUTS));
  });
  it.each(Object.entries(OPT_OUTS))('%s', (_claim, check) => check());

  it('keeps opt-outs: nothing deletes a suppression (policy section 10.1, 4+ years)', () => {
    for (const file of [
      'supabase/functions/email-unsubscribe/index.ts',
      'supabase/functions/resend-webhook/index.ts',
      'supabase/functions/scheduled-maintenance/index.ts',
      'supabase/migrations/20261108000434_email_suppressions.sql',
      'supabase/migrations/20261108000458_email_suppressions_bounces.sql',
    ]) {
      expect(read(file), file).not.toMatch(/DELETE FROM (public\.)?email_suppressions/i);
      expect(read(file), file).not.toMatch(/from\('email_suppressions'\)\s*\.delete/);
    }
  });
});

describe('privacy policy: who sends the email', () => {
  it('names the provider the code sends through', () => {
    expect(read('supabase/functions/_shared/email.ts')).toContain('https://api.resend.com/emails');
    expect(policy.textContent).toContain('Resend');
    expect(policy.textContent).not.toContain('SendGrid');
  });
});

describe('privacy policy, section 3.3: marketing email needs an opt-in', () => {
  it('setup emails go only to agents who ticked a box nobody ticks for them (US-745)', () => {
    const form = read('src/pages/auth/Register.tsx');
    expect(form).toContain("register('setupTips')");
    expect(form).not.toMatch(/defaultValues[^}]*setupTips: true/);
    expect(read('src/components/onboarding/OnboardingWizard.tsx')).toContain('setupTips: false');
    expect(read('supabase/functions/scheduled-maintenance/nudges.ts')).toContain(
      'if (!profile.setup_tips_agreed_at)'
    );
  });

  it('the free-tool forms say so beside the button that signs people up', () => {
    for (const tool of ['listing-description-generator', 'instagram-bio-analyzer']) {
      expect(read(`src/components/tools/${tool}/EmailCaptureModal.tsx`), tool).toMatch(
        /By submitting, you agree to receive/
      );
    }
  });
});
