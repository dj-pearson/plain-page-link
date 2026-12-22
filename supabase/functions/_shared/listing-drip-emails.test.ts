/**
 * US-690: the listing generator's emails were sent straight to Resend with no
 * plain-text part. They now go through sendEmail with a text part made from
 * the same HTML.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { htmlToText } from './html-to-text.ts';
import { LISTING_DRIP, LISTING_UNSUBSCRIBE_REASON } from './listing-drip.ts';
import { listingDripEmail, listingEmailText, listingWelcomeEmail } from './listing-drip-emails.ts';
import { unsubscribeFooterText } from './marketing-unsubscribe.ts';
import { safeHtmlText } from './public-email.ts';

const SITE = 'https://agentbio.net';
const welcome = (over: Partial<Parameters<typeof listingWelcomeEmail>[0]> = {}) =>
  listingWelcomeEmail({
    firstName: safeHtmlText("Dana O'Brien"),
    subjectName: "Dana O'Brien",
    siteUrl: SITE,
    footerHtml: '',
    propertyDetails: { city: 'Ames', state: 'IA', price: 425000, bedrooms: 3, bathrooms: 2, squareFeet: 1850 },
    descriptions: ['luxury', 'family-friendly', 'investment'].map((style) => ({
      style,
      wordCount: 90,
      mlsDescription: safeHtmlText(`First line of ${style}.\nSecond line with a <b> & more.`),
      instagramCaption: `caption ${style}`,
      facebookPost: `post ${style}`,
    })),
    ...over,
  });

describe('htmlToText', () => {
  it('keeps the words, the links and the lists, and drops the markup', () => {
    expect(
      htmlToText(
        '<!-- note --><style>p{}</style><h2>Hi\n   Dana</h2><ul><li>One</li>\n<li>Two</li></ul>' +
          '<p><a href="https://x.test/?a=1&amp;b=2" style="color:red">\n  Open\n</a></p>'
      )
    ).toBe('Hi Dana\n\n- One\n- Two\n\nOpen: https://x.test/?a=1&b=2');
  });

  it('decodes entities once, so escaped visitor text reads as it was typed', () => {
    expect(htmlToText('<p>&lt;b&gt; O&#39;Brien &amp;lt;</p>')).toBe("<b> O'Brien &lt;");
  });
});

describe('listing generator emails (US-690)', () => {
  it.each(Object.keys(LISTING_DRIP).map(Number))('drip email %i has a readable text part', (n) => {
    const email = listingDripEmail(n, { firstName: 'Dana', siteUrl: SITE })!;
    expect(email.subject).toBe(LISTING_DRIP[n].subject);
    const text = listingEmailText(email.html);
    expect(text).toContain('Dana');
    expect(text).toContain(`${SITE}/auth/register`);
    expect(text).not.toMatch(/<\/?[a-z]|style=|&[a-z#0-9]+;|undefined/i);
    expect(text.length).toBeGreaterThan(400);
  });

  it('has no email 4, and says so rather than sending a placeholder', () => {
    expect(listingDripEmail(4, { firstName: 'Dana', siteUrl: SITE })).toBeUndefined();
  });

  it('the first email carries all three descriptions as text, line breaks kept', () => {
    const { subject, html } = welcome();
    expect(subject).toContain("Dana O'Brien, ");
    const text = listingEmailText(html);
    expect(text).toContain("Hi Dana O'Brien,");
    expect(text).toContain('$425,000');
    for (const style of ['luxury', 'family-friendly', 'investment']) {
      expect(text).toContain(`First line of ${style}.\nSecond line with a <b> & more.`);
      expect(text).toContain(`caption ${style}`);
      expect(text).toContain(`post ${style}`);
    }
    expect(html).not.toContain('with a <b>');
  });

  it('the text footer carries the unsubscribe link and the postal address', () => {
    const links = { pageUrl: `${SITE}/unsubscribe?l=listing`, oneClickUrl: 'https://f.test/x' };
    const footer = unsubscribeFooterText(links, LISTING_UNSUBSCRIBE_REASON, '123 Main St');
    expect(footer).toContain(links.pageUrl);
    expect(footer).toContain('AgentBio, 123 Main St');
  });

  it.each(['send-listing-generator-email', 'send-scheduled-listing-emails'])('%s sends through sendEmail', (name) => {
    const src = readFileSync(join(process.cwd(), 'supabase/functions', name, 'index.ts'), 'utf8');
    expect(src).not.toMatch(/api\.resend\.com|RESEND_API_KEY|FROM_EMAIL/);
    expect(src).toContain('await sendEmail({');
    // The text part ends in the text footer: unsubscribe link, then address.
    expect(src).toMatch(
      /body: `\$\{[^`]+\}\\n\\n\$\{unsubscribeFooterText\(unsubscribe, LISTING_UNSUBSCRIBE_REASON\)\}`/
    );
    // A refused send is not recorded as sent.
    expect(src).toMatch(/if \(!sent\.ok\)/);
  });
});
