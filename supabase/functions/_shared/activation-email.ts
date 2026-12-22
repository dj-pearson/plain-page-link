/**
 * The setup email (US-702): one next step, one link to it, at most twice.
 *
 * The step comes from profile-completion.ts, the list the dashboard's checklist
 * uses, and so does the link. This file only holds how each one is said. The
 * Record below makes a step added there without words here a type error.
 *
 * Marketing email: it always carries the unsubscribe link, the postal address
 * and the List-Unsubscribe headers from marketing-unsubscribe.ts.
 * No Deno globals of its own, so it runs under vitest.
 */
import { escapeHtml, type EmailOptions } from './email.ts';
import {
  unsubscribeFooterHtml,
  unsubscribeFooterText,
  unsubscribeHeaders,
  unsubscribeLinks,
} from './marketing-unsubscribe.ts';
import type { CompletionStep, CompletionStepId } from './profile-completion.ts';

interface StepWords {
  subject: string;
  line: string;
  button: string;
}

/** Say only what the product does; src/marketing-claims.test.ts scans this. */
export const STEP_WORDS: Record<CompletionStepId, StepWords> = {
  avatar: {
    subject: 'Next step: add your photo',
    line: 'Your AgentBio page does not have a photo of you yet. Add one so visitors can see who they are contacting.',
    button: 'Add your photo',
  },
  bio: {
    subject: 'Next step: write your bio',
    line: 'Your AgentBio page needs a bio. A few sentences about the areas and clients you work with is enough.',
    button: 'Write your bio',
  },
  contact: {
    subject: 'Next step: add your phone or email',
    line: 'Your AgentBio page does not show a phone number or email yet. Add one so visitors can reach you directly.',
    button: 'Add contact details',
  },
  listings: {
    subject: 'Next step: add your first listing',
    line: 'Your AgentBio page has no listings yet. Add one with its photos, price and details, and visitors can ask you about it.',
    button: 'Add a listing',
  },
  'share-link': {
    subject: 'Next step: share your page',
    line: 'Copy the link to your AgentBio page and put it in your Instagram bio, your email signature and your texts.',
    button: 'Copy your link',
  },
  clients: {
    subject: 'Next step: bring in your past clients',
    line: 'Add the people you have already worked with, from a spreadsheet or one at a time, and AgentBio reminds you of the birthdays and home anniversaries you enter.',
    button: 'Add your clients',
  },
  'service-areas': {
    subject: 'Next step: add the areas you work in',
    line: 'Add the cities and ZIP codes you cover, so visitors know you work where they are looking.',
    button: 'Add service areas',
  },
  testimonials: {
    subject: 'Next step: add a client review',
    line: 'Your AgentBio page has no client reviews yet. Add one from a past client.',
    button: 'Add a review',
  },
  'brokerage-logo': {
    subject: 'Next step: add your brokerage logo',
    line: 'Your brokerage logo appears beside your name on your AgentBio page. It is not there yet.',
    button: 'Add your logo',
  },
  links: {
    subject: 'Next step: add your links',
    line: 'Add links to your website and social profiles, so visitors find them all on your AgentBio page.',
    button: 'Add links',
  },
  theme: {
    subject: 'Next step: choose a theme',
    line: 'Pick the colors and fonts for your AgentBio page.',
    button: 'Choose a theme',
  },
  publish: {
    subject: 'Next step: publish your page',
    line: 'Your AgentBio page is switched off, so visitors see nothing yet. You can publish it in Settings.',
    button: 'Publish your page',
  },
};

const REASON = 'You are getting this because you created an AgentBio account. We send at most two of these.';
/** Leads and account notices are not marketing and carry on. */
const PROMISE = 'and we will not send you setup tips or marketing email again. Emails about your leads and account continue.';

export interface NudgeEmailInput {
  userId: string;
  email: string;
  /** Agent-written: escaped here. */
  fullName: string | null;
  nudge: 1 | 2;
  step: CompletionStep;
}

export interface NudgeEmailConfig {
  siteUrl: string;
  functionsUrl: string;
  /** The key unsubscribe links are signed with. */
  secret: string;
  /** COMPANY_POSTAL_ADDRESS. Required: nothing is composed without it. */
  address: string;
}

export async function buildNudgeEmail(input: NudgeEmailInput, config: NudgeEmailConfig): Promise<EmailOptions> {
  const words = STEP_WORDS[input.step.id];
  const url = `${config.siteUrl.replace(/\/+$/, '')}${input.step.link}`;
  const links = await unsubscribeLinks('activation', input.userId, config.secret, config);
  const name = input.fullName?.trim();
  const hello = name ? `Hi ${name},` : 'Hi,';
  const last = input.nudge === 2 ? 'This is the last reminder we will send about setting up your page.' : '';
  const e = escapeHtml;

  const body = [
    hello,
    '',
    words.line,
    '',
    `${words.button}: ${url}`,
    '',
    ...(last ? [last, ''] : []),
    'Questions? Email support@agentbio.net.',
    '',
    'The AgentBio team',
    '',
    '--',
    unsubscribeFooterText(links, REASON, config.address),
  ].join('\n');

  const p = (text: string) => `<p style="margin:0 0 20px;font-size:16px;line-height:1.6;">${text}</p>`;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#f6f5f2;font-family:Georgia,'Times New Roman',serif;color:#1f2933;">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px 28px;">
${p(e(hello))}
${p(e(words.line))}
<p style="margin:0 0 28px;"><a href="${e(url)}" style="display:inline-block;background:#1f2933;color:#ffffff;padding:12px 24px;border-radius:8px;font-size:15px;font-weight:700;text-decoration:none;">${e(words.button)}</a></p>
${last ? p(e(last)) : ''}
${p('Questions? Email <a href="mailto:support@agentbio.net" style="color:#1d4ed8;">support@agentbio.net</a>.')}
<p style="margin:0;font-size:16px;line-height:1.6;">The AgentBio team</p>
${unsubscribeFooterHtml(links, REASON, config.address, PROMISE)}
</div>
</body></html>`;

  return { to: input.email, subject: words.subject, body, html, headers: unsubscribeHeaders(links) };
}
