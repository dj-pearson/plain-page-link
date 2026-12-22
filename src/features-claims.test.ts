/**
 * The /features/* pages may only claim what ships (US-332, slice 3 of US-143).
 *
 * /features/calendar-booking described a Google Calendar integration, two-way
 * sync, an approval step and "email and SMS reminders"; AgentBio embeds the
 * agent's Calendly and has no SMS provider. /features/testimonials offered
 * video testimonials (the table has no video column) and "unlimited"
 * testimonials (it is a plan limit). /features/analytics promised Story vs
 * Post attribution, time on page, a live activity feed and emailed metric
 * summaries, none of which exists, and quoted two invented agents.
 *
 * Each phrase below was on one of these pages or in the FEATURE_FAQS answers
 * they render (which also go out as FAQPage JSON-LD), and each carries the
 * reason it is false, so removing one from the list is a decision someone
 * writes down. Comments are stripped first, because each removal leaves a note
 * quoting what it removed; whitespace is collapsed, so copy that JSX wraps
 * across two lines is still caught.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const FEATURES_DIR = join(ROOT, 'src/pages/features');

/** Source text with block, JSX and line comments removed and whitespace collapsed. */
function visibleText(source: string): string {
  return source
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"])\/\/.*$/gm, '$1')
    .replace(/\s+/g, ' ');
}

const ALL_PAGES_FALSE: Array<{ pattern: RegExp; why: string }> = [
  { pattern: /\bSMS\b|text message reminder/i, why: 'there is no SMS provider' },
  {
    pattern: /video testimonial|video review|video support/i,
    why: 'testimonials have no video column',
  },
  { pattern: /real[- ]time/i, why: 'nothing on the dashboard updates live' },
];

const PAGE_FALSE: Record<string, Array<{ pattern: RegExp; why: string }>> = {
  'CalendarBooking.tsx': [
    {
      pattern:
        /google calendar (support|sync|integration|connection|account)|integrated calendly and google/i,
      why: 'no Google Calendar integration; bookings go through Calendly',
    },
    {
      pattern: /syncs both ways|one-click connection|OAuth/i,
      why: 'the agent pastes a Calendly URL; nothing is connected',
    },
    { pattern: /manual approval|approve each showing/i, why: 'no approval step exists' },
    { pattern: /require phone number/i, why: 'the booking asks for name and email only' },
  ],
  'Testimonials.tsx': [
    { pattern: /unlimited testimonials/i, why: 'testimonials are a plan limit (3 on Free)' },
    { pattern: /success stor/i, why: 'there is no success-story format' },
    { pattern: /real testimonial examples/i, why: 'the examples were invented' },
    { pattern: /\b\d{2}%/, why: 'unsourced statistics' },
  ],
  'Analytics.tsx': [
    {
      pattern: /stories vs|story, post|posts, reels/i,
      why: 'attribution cannot tell a Story from a Post or Reel',
    },
    { pattern: /time spent|engagement time/i, why: 'time on page is not measured' },
    {
      pattern: /photo gallery engagement|virtual tour click/i,
      why: 'photo and tour interactions are not tracked',
    },
    {
      pattern: /geographic location|device breakdown/i,
      why: 'visitor location and device are not reported',
    },
    { pattern: /live activity feed/i, why: 'there is no live feed' },
    {
      pattern: /email summaries of your key metrics/i,
      why: 'the morning email covers leads, tasks and key dates, not metrics',
    },
    { pattern: /industry average/i, why: 'unsourced benchmark' },
    { pattern: /Maria Lopez|David Kim/, why: 'invented agents' },
  ],
  // US-355: the last /features slice of US-295.
  'PropertyListings.tsx': [
    {
      pattern: /unlimited (properties|property listings|listings on pro)|pro plan/i,
      why: 'Professional allows 25 listings; only Team and above are unlimited',
    },
    { pattern: /monthly payment/i, why: 'the listing shows no payment estimate' },
    { pattern: /price reduc|just listed/i, why: 'there is no price-reduced or just-listed badge' },
    { pattern: /year built|HOA/i, why: 'year built and HOA fees are not shown on the page' },
    { pattern: /neighbo(u)?rhood information|amenities/i, why: 'no neighbourhood data' },
    { pattern: /close dates|before\/after/i, why: 'sold_date is not shown; no before/after view' },
    { pattern: /MLS attribution|fair housing disclaimer/i, why: 'neither is rendered' },
    { pattern: /GDPR/i, why: 'not an attestation anyone has made' },
  ],
  // US-379: the lead-capture slice of US-295.
  'LeadCapture.tsx': [
    {
      pattern: /CRM integration|export to your CRM/i,
      why: 'no CRM integration; there is a CSV export (paid plans) and a Zapier webhook',
    },
    {
      pattern: /all lead details|budget, timeline, pre-approval status, and message/i,
      why: 'the email carries name, contact details, message and source, not the qualifying answers',
    },
    {
      pattern: /nurture campaign/i,
      why: 'there is no nurture campaign; workflow emails do not send',
    },
    {
      pattern:
        /best time to call|current home value estimate|contact preferences|reason for valuation|email for delivery/i,
      why: 'none of these is a field on the buyer, seller or valuation form (leadFormSchema.ts)',
    },
    { pattern: /#1 lead magnet/i, why: 'unsourced ranking' },
    {
      pattern: /0-30 day timeline|30-90 day timeline|90\+ day timeline|budget (defined|undefined)/i,
      why: 'scoring weighs whether a timeline was given and pre-approval, not timeline bands or budget',
    },
  ],
};

/**
 * "MLS compliance" promised something nobody could point at (US-324). What the
 * public page shows is the Equal Housing Opportunity logo and statement, the
 * license number and state, and the MLS number on each listing; marketing copy
 * names those instead.
 */
const MLS_COMPLIANCE_FILES = [
  'src/pages/public/Landing.tsx',
  'src/pages/public/Press.tsx',
  'src/pages/landing/ForRealEstateAgents.tsx',
  'src/pages/landing/VsBeacons.tsx',
  'src/pages/landing/VsLinktree.tsx',
  'src/pages/landing/VsLater.tsx',
  'src/pages/landing/LocationTemplate.tsx',
  'src/config/seo.config.ts',
  'src/lib/faq-schema.ts',
];

const FAQ_FALSE: Array<{ pattern: RegExp; why: string }> = [
  { pattern: /integrates with google calendar/i, why: 'no Google Calendar integration' },
  { pattern: /engagement time/i, why: 'time on page is not measured' },
  { pattern: /update in real-time/i, why: 'nothing updates live' },
  {
    pattern: /testimonials are added by the agent through the dashboard/i,
    why: 'clients can submit reviews at /:username/review',
  },
  { pattern: /create different appointment types/i, why: 'appointment types live in Calendly' },
  {
    pattern: /unlimited (property )?listings/i,
    why: 'listings are a plan limit; the allowance comes from listingAllowanceSummary()',
  },
  { pattern: /\$39/, why: 'no plan costs $39; prices come from PRICING_PLANS' },
  // US-379
  {
    pattern: /all lead details|within seconds/i,
    why: 'the lead email has name, contact details, message and source; locked leads have no contact details',
  },
  {
    pattern: /exported to your CRM/i,
    why: 'there is a CSV export and a Zapier webhook, no CRM integration',
  },
  {
    pattern:
      /scored as hot, warm, or cold based on (their )?responses like budget|scoring based on budget/i,
    why: 'budget is not a scoring input (ml-lead-scoring.ts)',
  },
  { pattern: /0-30 day timelines/i, why: 'scoring has no timeline bands' },
];

const find = (text: string, rules: Array<{ pattern: RegExp; why: string }>) =>
  rules
    .filter(({ pattern }) => pattern.test(text))
    .map(({ pattern, why }) => `${pattern} (${why})`);

describe('/features/* pages claim only what ships', () => {
  const pages = readdirSync(FEATURES_DIR).filter(
    (f) => f.endsWith('.tsx') && !f.includes('.test.')
  );

  it('finds the feature pages', () => {
    expect(pages).toEqual(expect.arrayContaining(Object.keys(PAGE_FALSE)));
  });

  for (const page of pages) {
    it(`${page} carries none of the removed false claims`, () => {
      const text = visibleText(readFileSync(join(FEATURES_DIR, page), 'utf8'));
      expect(find(text, [...ALL_PAGES_FALSE, ...(PAGE_FALSE[page] ?? [])])).toEqual([]);
    });
  }

  it('the FEATURE_FAQS answers (also FAQPage JSON-LD) carry none of them', () => {
    const text = visibleText(readFileSync(join(ROOT, 'src/lib/faq-schema.ts'), 'utf8'));
    expect(find(text, [...ALL_PAGES_FALSE, ...FAQ_FALSE])).toEqual([]);
  });

  for (const file of [...MLS_COMPLIANCE_FILES, 'src/pages/features/PropertyListings.tsx']) {
    it(`${file} does not say "MLS compliance" without naming what it is`, () => {
      const text = visibleText(readFileSync(join(ROOT, file), 'utf8'));
      const hits = [...text.matchAll(/.{0,60}MLS complian.{0,40}/gi)].map((m) => m[0]);
      expect(hits).toEqual([]);
    });
  }

  // US-699: Professional, the upgrade dialog, the landing FAQ, 26 city pages and
  // llms.txt all sold a custom domain, and nothing routes or verifies one. Drop
  // this only in the change that serves an agent's page from their own domain.
  describe('nothing sells a custom domain before one is served', () => {
    const CLAIM = /custom[- ]domains?\b|\bown (web )?domain\b|white[- ]?label/i;
    // General advice about bio links, not something AgentBio offers.
    const ADVICE = ['src/lib/instagram-bio-analyzer/link-strategy.ts'];

    const sources = (dir: string): string[] =>
      readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path);
        return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
      });

    it('in the app, the emails, or anything Stripe or a crawler reads', () => {
      const code = [...sources('src'), ...sources('supabase/functions'), ...sources('functions')];
      expect(code.length).toBeGreaterThan(300);
      const claims = [
        ...code
          .filter((file) => !ADVICE.includes(file))
          .map((file) => [file, visibleText(readFileSync(join(ROOT, file), 'utf8'))]),
        // Not TypeScript: every line counts.
        ...[
          'public/llms.txt',
          'index.html',
          'scripts/setup-stripe-products.sh',
          'scripts/setup-stripe-products.ps1',
        ].map((file) => [file, readFileSync(join(ROOT, file), 'utf8')]),
      ]
        .filter(([, text]) => CLAIM.test(text))
        .map(([file, text]) => `${file}: ${CLAIM.exec(text)?.[0]}`);
      expect(claims).toEqual([]);
    });

    it('recognises the copy that was removed', () => {
      for (const copy of ['Your own domain', 'Custom domain', 'custom domains, advanced themes']) {
        expect(copy).toMatch(CLAIM);
      }
    });
  });

  // Professional's line sold four features nobody has built, and Starter's sold
  // emails that nothing sends (US-136), to every AI assistant that reads it.
  it('llms.txt lists no plan feature that is not built', () => {
    const text = readFileSync(join(ROOT, 'public/llms.txt'), 'utf8');
    expect(text).not.toMatch(/market reports?|virtual staging|video tours?|\bCMA\b|\d+ emails/i);
  });

  // US-743: appointments shipped in US-725 and the page still knew only Calendly.
  it('CalendarBooking.tsx describes Calendly and appointments, and does not merge them', () => {
    const text = visibleText(readFileSync(join(FEATURES_DIR, 'CalendarBooking.tsx'), 'utf8'));
    expect(text).toContain('Appointments You Arrange Yourself');
    expect(text).toMatch(/Nothing is sent unless you tick it/);
    expect(text).toMatch(/Calendly bookings are kept in Calendly .* not added to this list/);
  });

  it('strips comments but keeps copy JSX wrapped across lines', () => {
    const src = `{/* SMS was here */}\n// SMS too\n<p>Buyer gets email and\n  SMS reminder</p> https://x.test`;
    const text = visibleText(src);
    expect(text).toMatch(/email and SMS reminder/);
    expect(text).not.toMatch(/SMS was here|SMS too/);
    expect(text).toMatch(/https:\/\/x\.test/);
  });
});
