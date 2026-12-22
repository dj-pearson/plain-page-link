/**
 * One follow-up email of a free tool's series, ready to send (US-126): the
 * copy, then the unsubscribe link and postal address in both parts.
 *
 * scheduled-maintenance decides who gets which one (drips.ts).
 */
import { BIO_DRIP_DAY, bioDripEmail, isBioDripSequenceNumber } from './bio-drip-emails.ts';
import type { DripSchedule } from './drip-schedule.ts';
import { SUPPORT_EMAIL, type EmailOptions } from './email.ts';
import { LISTING_DRIP_DAY, LISTING_UNSUBSCRIBE_REASON } from './listing-drip.ts';
import { listingDripEmail, listingEmailText } from './listing-drip-emails.ts';
import {
  unsubscribeFooterHtml,
  unsubscribeFooterText,
  unsubscribeHeaders,
  unsubscribeLinks,
} from './marketing-unsubscribe.ts';
import { safeHtmlText } from './public-email.ts';

/** The two series, named as in the unsubscribe links. */
export type DripList = 'bio' | 'listing';

export const DRIPS: Record<
  DripList,
  {
    schedule: DripSchedule;
    captures: 'instagram_bio_email_captures' | 'listing_email_captures';
    sequences: 'instagram_bio_email_sequences' | 'listing_email_sequences';
    /**
     * The number the email sent on the spot is recorded under. A visitor can
     * write a capture but not a sequence row, so this row is the proof that the
     * tool really was used and that its rate limits were passed.
     */
    firstEmail: number;
  }
> = {
  bio: {
    schedule: BIO_DRIP_DAY,
    captures: 'instagram_bio_email_captures',
    sequences: 'instagram_bio_email_sequences',
    firstEmail: 1,
  },
  listing: {
    schedule: LISTING_DRIP_DAY,
    captures: 'listing_email_captures',
    sequences: 'listing_email_sequences',
    firstEmail: 0,
  },
};

export interface DripRecipient {
  captureId: string;
  email: string;
  firstName: string | null;
  /** The bio analyzer's. */
  market?: string | null;
  score?: number | null;
}

export interface DripConfig {
  siteUrl: string;
  functionsUrl: string;
  secret: string;
  address: string;
}

const BIO_REASON = "You received this email because you used AgentBio's Instagram Bio Analyzer.";

export async function buildDripEmail(
  list: DripList,
  number: number,
  to: DripRecipient,
  config: DripConfig
): Promise<EmailOptions> {
  const unsubscribe = await unsubscribeLinks(list, to.captureId, config.secret, config);
  const firstName = safeHtmlText(to.firstName, 100); // visitor-written (US-219)
  const common = { to: to.email, replyTo: SUPPORT_EMAIL, fromName: 'AgentBio', headers: unsubscribeHeaders(unsubscribe) };

  if (list === 'bio') {
    if (!isBioDripSequenceNumber(number)) throw new Error(`There is no bio email ${number}`);
    const email = bioDripEmail(number, {
      firstName,
      market: safeHtmlText(to.market, 100),
      score: to.score ?? 0,
      siteUrl: config.siteUrl,
    });
    return {
      ...common,
      subject: email.subject,
      body: `${email.body}\n\n${unsubscribeFooterText(unsubscribe, BIO_REASON, config.address)}`,
      html: `${email.html}\n${unsubscribeFooterHtml(unsubscribe, BIO_REASON, config.address)}`,
    };
  }

  const email = listingDripEmail(number, { firstName, siteUrl: config.siteUrl });
  if (!email) throw new Error(`There is no listing email ${number}`);
  const footer = unsubscribeFooterHtml(unsubscribe, LISTING_UNSUBSCRIBE_REASON, config.address);
  return {
    ...common,
    subject: email.subject,
    body: `${listingEmailText(email.html)}\n\n${unsubscribeFooterText(unsubscribe, LISTING_UNSUBSCRIBE_REASON, config.address)}`,
    html: `${email.html}<div style="max-width: 600px; margin: 0 auto; padding: 0 20px 20px;">${footer}</div>`,
  };
}
