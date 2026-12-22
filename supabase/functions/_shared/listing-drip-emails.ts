/**
 * What the listing description generator's emails say: the one sent at capture
 * and emails 1-7 of the drip. The senders add the unsubscribe footer.
 *
 * US-415: the copy below used to include "73% of real estate agents make the
 * same listing description mistake", "We analyzed 47,000 real estate listings"
 * with "23% fewer showings", "31% more inquiries" and "2.4x more responses", a
 * named testimonial ("AgentBio saves me 8-10 hours per week" over "Jennifer M.,
 * Top 1% Agent, Austin"), "4,200+ agents trust AgentBio", a "$97 value"
 * templates pack that does not exist, "Unlimited AI listing descriptions"
 * (plans meter them monthly) and "20% off ... expires tonight" / "in 12 hours"
 * with coupon LISTING20, which exists in no Stripe account and which the
 * register page never reads. None of it was measured or real. Every CTA also
 * pointed at /register, which is a reserved username: it rendered the 404 page.
 * src/marketing-claims.test.ts now scans this file.
 *
 * Every name and description passed in is visitor-written and must already be
 * escaped (safeHtmlText).
 */
import { htmlToText } from './html-to-text.ts';
import { LISTING_DRIP } from './listing-drip.ts';

/** The plain-text part, written from the HTML so the two cannot say different things. */
export { htmlToText as listingEmailText };

export interface ListingDescriptionForEmail {
  style: string;
  wordCount: number;
  mlsDescription: string;
  instagramCaption: string;
  facebookPost: string;
}

export interface ListingWelcomeInput {
  /** For the HTML: escaped and link-free. */
  firstName: string;
  /** For the subject, which is not HTML: link-free, not escaped. */
  subjectName: string;
  siteUrl: string;
  /** Ready-made footer (unsubscribeFooterHtml), or '' for the text part. */
  footerHtml: string;
  propertyDetails: {
    city: string;
    state: string;
    price: number;
    bedrooms: number;
    bathrooms: number;
    squareFeet: number;
  };
  descriptions: ListingDescriptionForEmail[];
}

/** The email sent at capture, with the three descriptions the visitor generated. */
export function listingWelcomeEmail(data: ListingWelcomeInput): { subject: string; html: string } {
  const { propertyDetails, descriptions } = data;

  const luxuryDesc = descriptions.find((d) => d.style === 'luxury');
  const familyDesc = descriptions.find((d) => d.style === 'family-friendly');
  const investmentDesc = descriptions.find((d) => d.style === 'investment');

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Your Listing Descriptions</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">

  <!-- Header -->
  <div style="padding: 8px 0 20px; border-bottom: 1px solid #e5e7eb; margin-bottom: 30px;">
    <p style="margin: 0 0 6px; font-size: 14px; font-weight: 600; color: #6d28d9;">AgentBio</p>
    <h1 style="color: #1f2937; margin: 0; font-size: 28px; line-height: 1.25;">Your listing descriptions are ready</h1>
  </div>

  <!-- Greeting -->
  <p style="font-size: 16px; margin-bottom: 20px;">Hi ${data.firstName},</p>

  <p style="font-size: 16px; margin-bottom: 20px;">
    Thank you for using the AgentBio AI Listing Description Generator! Below are your <strong>3 professionally written listing descriptions</strong>, each optimized for a different buyer persona.
  </p>

  <!-- Property Summary -->
  <div style="background: #f5f3ff; border: 1px solid #ddd6fe; padding: 20px; margin: 30px 0; border-radius: 12px;">
    <h3 style="margin-top: 0; color: #4c1d95;">Property Summary</h3>
    <p style="margin: 5px 0;"><strong>Location:</strong> ${propertyDetails.city}, ${propertyDetails.state}</p>
    <p style="margin: 5px 0;"><strong>Price:</strong> $${propertyDetails.price.toLocaleString()}</p>
    <p style="margin: 5px 0;"><strong>Bedrooms:</strong> ${propertyDetails.bedrooms} | <strong>Bathrooms:</strong> ${propertyDetails.bathrooms}</p>
    <p style="margin: 5px 0;"><strong>Square Feet:</strong> ${propertyDetails.squareFeet.toLocaleString()}</p>
  </div>

  <!-- Style 1: Luxury -->
  ${luxuryDesc ? `
  <div style="margin: 40px 0;">
    <h2 style="color: #9333ea; border-bottom: 2px solid #9333ea; padding-bottom: 10px;">
      ✨ Style 1: Luxury & Prestige
    </h2>

    <h3 style="margin-top: 25px; font-size: 18px;">MLS Description (${luxuryDesc.wordCount} words)</h3>
    <div style="background: #faf5ff; padding: 20px; border-radius: 8px; margin: 15px 0;">
      <p style="margin: 0; white-space: pre-line;">${luxuryDesc.mlsDescription}</p>
    </div>

    <h3 style="margin-top: 25px; font-size: 18px;">Social Media Posts</h3>
    <div style="background: #fef3f9; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Instagram:</strong> ${luxuryDesc.instagramCaption}
    </div>
    <div style="background: #fef3f9; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Facebook:</strong> ${luxuryDesc.facebookPost}
    </div>
  </div>
  ` : ''}

  <!-- Style 2: Family-Friendly -->
  ${familyDesc ? `
  <div style="margin: 40px 0;">
    <h2 style="color: #ec4899; border-bottom: 2px solid #ec4899; padding-bottom: 10px;">
      🏡 Style 2: Warm & Welcoming
    </h2>

    <h3 style="margin-top: 25px; font-size: 18px;">MLS Description (${familyDesc.wordCount} words)</h3>
    <div style="background: #fef3f9; padding: 20px; border-radius: 8px; margin: 15px 0;">
      <p style="margin: 0; white-space: pre-line;">${familyDesc.mlsDescription}</p>
    </div>

    <h3 style="margin-top: 25px; font-size: 18px;">Social Media Posts</h3>
    <div style="background: #faf5ff; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Instagram:</strong> ${familyDesc.instagramCaption}
    </div>
    <div style="background: #faf5ff; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Facebook:</strong> ${familyDesc.facebookPost}
    </div>
  </div>
  ` : ''}

  <!-- Style 3: Investment -->
  ${investmentDesc ? `
  <div style="margin: 40px 0;">
    <h2 style="color: #7c3aed; border-bottom: 2px solid #7c3aed; padding-bottom: 10px;">
      📈 Style 3: Smart Investment
    </h2>

    <h3 style="margin-top: 25px; font-size: 18px;">MLS Description (${investmentDesc.wordCount} words)</h3>
    <div style="background: #f5f3ff; padding: 20px; border-radius: 8px; margin: 15px 0;">
      <p style="margin: 0; white-space: pre-line;">${investmentDesc.mlsDescription}</p>
    </div>

    <h3 style="margin-top: 25px; font-size: 18px;">Social Media Posts</h3>
    <div style="background: #ede9fe; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Instagram:</strong> ${investmentDesc.instagramCaption}
    </div>
    <div style="background: #ede9fe; padding: 15px; border-radius: 8px; margin: 10px 0;">
      <strong>Facebook:</strong> ${investmentDesc.facebookPost}
    </div>
  </div>
  ` : ''}

  <!-- Implementation Tips -->
  <div style="background: #ecfdf5; border: 2px solid #10b981; border-radius: 8px; padding: 20px; margin: 30px 0;">
    <h3 style="margin-top: 0; color: #059669;">📝 Quick Implementation Checklist</h3>
    <ul style="margin: 10px 0; padding-left: 20px;">
      <li>Copy your preferred style to your MLS listing</li>
      <li>Post Instagram caption to your feed</li>
      <li>Share Facebook post to your business page</li>
      <li>Send to your buyer leads via email</li>
      <li>Test different styles for different channels</li>
    </ul>
  </div>

  <!-- CTA -->
  <div style="text-align: center; padding: 32px 20px; background: #f5f3ff; border-radius: 12px; margin: 30px 0;">
    <h2 style="color: #1f2937; margin-top: 0;">Put every listing where buyers can act on it</h2>
    <p style="color: #4c1d95; margin-bottom: 25px;">
      AgentBio gives you a link-in-bio page with your listings, a lead form beside each one, and analytics on what visitors click.
    </p>
    <a href="${data.siteUrl}/auth/register?utm_source=listing-generator&amp;utm_medium=email&amp;utm_campaign=welcome"
       style="display: inline-block; background: #6d28d9; color: #ffffff; padding: 14px 32px; text-decoration: none; border-radius: 12px; font-weight: 600; font-size: 16px;">
      Create Your Free Page
    </a>
    <p style="color: #4c1d95; font-size: 12px; margin-top: 15px; margin-bottom: 0;">
      Free plan, no credit card required
    </p>
  </div>

  <!-- Footer -->
  <div style="padding: 20px 0 0; margin-top: 40px;">
    <p style="font-size: 14px; color: #52606d; margin: 5px 0;">
      Over the next 7 days, we'll send you advanced listing marketing strategies to help you sell faster.
    </p>
    ${data.footerHtml}
  </div>

</body>
</html>`;
  return {
    subject: `${data.subjectName}, Your 3 Professional Listing Descriptions Are Ready! 🏡`,
    html,
  };
}

/** Email `sequenceNumber` of the drip, or undefined when there is no such email. */
export function listingDripEmail(
  sequenceNumber: number,
  opts: { firstName: string; siteUrl: string }
): { subject: string; html: string } | undefined {
  const scheduled = LISTING_DRIP[sequenceNumber];
  const html = dripHtml(sequenceNumber, opts.firstName, opts.siteUrl);
  return scheduled && html ? { subject: scheduled.subject, html } : undefined;
}

function ctaButton(siteUrl: string, label: string): string {
  return `<p style="text-align: center; margin-top: 40px;">
        <a href="${siteUrl}/auth/register" style="background: #6d28d9; color: #ffffff; padding: 12px 30px; text-decoration: none; border-radius: 12px; display: inline-block; font-weight: 600;">
          ${label}
        </a>
      </p>`;
}

function dripHtml(sequenceNumber: number, firstName: string, siteUrl: string): string | undefined {
  const baseStyles = `font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;`;

  const emails: Record<number, string> = {
    1: `<!-- Email 1: Common Mistake -->
    <div style="${baseStyles}">
      <h2 style="color: #9333ea;">Hey ${firstName},</h2>

      <p>Yesterday you generated 3 listing descriptions with our AI tool. I wanted to share something important...</p>

      <p><strong>The most common listing description mistake:</strong></p>

      <p style="background: #f5f3ff; border: 1px solid #ddd6fe; border-radius: 12px; color: #4c1d95; padding: 20px; margin: 20px 0;">
        They list <em>features</em> instead of painting <em>experiences</em>.
      </p>

      <p>Example:</p>
      <p style="color: #dc2626;">❌ "3 bedroom, 2 bath home with updated kitchen"</p>
      <p style="color: #16a34a;">✅ "Imagine Sunday mornings in your chef's kitchen, sunlight streaming through new windows as your family gathers around the granite island"</p>

      <p>The second version triggers emotion. And emotion drives offers.</p>

      <p><strong>Here's your action item:</strong> Go back to your 3 generated descriptions. Notice how each one creates a <em>feeling</em> before listing features. That's intentional.</p>

      <p>Tomorrow, I'll share the power words that make buyers stop scrolling and start calling.</p>

      <p>Talk soon,<br>The AgentBio Team</p>

      ${ctaButton(siteUrl, 'Create Your Free Page')}
    </div>`,

    2: `<!-- Email 2: Power Words -->
    <div style="${baseStyles}">
      <h2 style="color: #9333ea;">${firstName}, 7 words worth using in your next listing</h2>

      <p>Quick question: What's the difference between these two descriptions?</p>

      <div style="background: #f3f4f6; padding: 15px; margin: 20px 0; border-radius: 8px;">
        <p style="margin: 0;"><strong>Version A:</strong> "Nice home in good neighborhood"</p>
      </div>

      <div style="background: #ecfdf5; padding: 15px; margin: 20px 0; border-radius: 8px; border: 2px solid #10b981;">
        <p style="margin: 0;"><strong>Version B:</strong> "Stunning home in coveted neighborhood"</p>
      </div>

      <p>Same meaning. But Version B triggers <strong>FOMO</strong> (Fear of Missing Out).</p>

      <p><strong>The 7 power words every listing needs:</strong></p>

      <ol style="line-height: 2;">
        <li><strong>Stunning</strong> - Creates instant visual appeal</li>
        <li><strong>Coveted</strong> - Implies scarcity and desirability</li>
        <li><strong>Thoughtfully</strong> - Suggests care and quality</li>
        <li><strong>Seamlessly</strong> - Indicates perfect flow and function</li>
        <li><strong>Meticulously</strong> - Communicates attention to detail</li>
        <li><strong>Bespoke</strong> - For luxury listings (unique, custom)</li>
        <li><strong>Opportunity</strong> - For investment properties</li>
      </ol>

      <p>Look back at your AI-generated descriptions and count how many of these appear. That's deliberate.</p>

      <p>Tomorrow: How to choose which style to use for YOUR specific listing.</p>

      <p>- The AgentBio Team</p>

      ${ctaButton(siteUrl, 'Create Your Free Page')}
    </div>`,

    3: `<!-- Email 3: Choosing Style -->
    <div style="${baseStyles}">
      <h2 style="color: #9333ea;">${firstName}, here's how to pick the right style</h2>

      <p>You generated 3 description styles: Luxury, Family-Friendly, and Investment.</p>

      <p>But which one should you actually use?</p>

      <p><strong>Here's my simple decision tree:</strong></p>

      <div style="background: #faf5ff; padding: 20px; margin: 20px 0; border-radius: 12px; border: 1px solid #e9d5ff;">
        <h3 style="margin-top: 0; color: #6b21a8;">Use LUXURY style when:</h3>
        <ul>
          <li>Price is above neighborhood average by 20%+</li>
          <li>High-end finishes (marble, custom cabinets, smart home)</li>
          <li>Targeting executives, professionals, affluent buyers</li>
          <li>Gated community, golf course, or prestige location</li>
        </ul>
      </div>

      <div style="background: #fdf2f8; padding: 20px; margin: 20px 0; border-radius: 12px; border: 1px solid #fbcfe8;">
        <h3 style="margin-top: 0; color: #9d174d;">Use FAMILY-FRIENDLY style when:</h3>
        <ul>
          <li>3+ bedrooms, yard, family-oriented neighborhood</li>
          <li>Near good schools, parks, family amenities</li>
          <li>Targeting young families, first-time buyers, parents</li>
          <li>Safe street, cul-de-sac, playground nearby</li>
        </ul>
      </div>

      <div style="background: #f0fdf4; padding: 20px; margin: 20px 0; border-radius: 12px; border: 1px solid #bbf7d0;">
        <h3 style="margin-top: 0; color: #059669;">Use INVESTMENT style when:</h3>
        <ul>
          <li>Multi-family, duplex, triplex, or rental property</li>
          <li>Fixer-upper with appreciation potential</li>
          <li>Targeting investors, flippers, landlords</li>
          <li>Strong rental market or cash flow opportunity</li>
        </ul>
      </div>

      <p><strong>Pro tip:</strong> Test different styles on different channels. Use Luxury for your email list, Family-Friendly on Facebook, Investment on LinkedIn.</p>

      <p>Tomorrow: four things to check before your listing goes live.</p>

      <p>- The AgentBio Team</p>

      ${ctaButton(siteUrl, 'Create Your Free Page')}
    </div>`,

    5: `<!-- Email 5: Pre-launch checks -->
    <div style="${baseStyles}">
      <h2 style="color: #9333ea;">${firstName}, four things to check before your listing goes live</h2>

      <p>Before you paste a description into the MLS, read it once more against this list:</p>

      <ol style="line-height: 1.8;">
        <li><strong>Length.</strong> Long enough to say what makes the home different, short enough that the first two sentences carry it. Many portals cut the preview off early.</li>
        <li><strong>A picture, not a spec sheet.</strong> Beds and baths are already in the listing fields. Use the description for what it feels like to live there.</li>
        <li><strong>Specific, checkable details.</strong> "Walk to the farmers market" beats "great location". Leave out anything you cannot stand behind, and anything fair-housing rules prohibit.</li>
        <li><strong>A clear next step.</strong> End with what you want the reader to do: "Schedule a private showing" or "Ask for the disclosure package".</li>
      </ol>

      <p>Your AI-generated descriptions were written with all four in mind, but you know the home. Edit freely.</p>

      <p>Tomorrow: your complete listing checklist, beyond the description.</p>

      <p>- The AgentBio Team</p>

      ${ctaButton(siteUrl, 'Create Your Free Page')}
    </div>`,

    6: `<!-- Email 6: Complete Checklist -->
    <div style="${baseStyles}">
      <h2 style="color: #9333ea;">${firstName}, your listing success checklist</h2>

      <p>A great description is just one piece of the puzzle.</p>

      <p>Here's the complete checklist for getting your listing in front of the right buyers:</p>

      <div style="background: #faf5ff; padding: 20px; margin: 20px 0; border-radius: 8px;">
        <h3 style="margin-top: 0;">✅ Before You List</h3>
        <ul>
          <li>✓ Professional photos (24-32 images minimum)</li>
          <li>✓ Virtual tour or video walkthrough</li>
          <li>✓ Compelling description (you already have this!)</li>
          <li>✓ Accurate pricing based on comps</li>
          <li>✓ Staging recommendations completed</li>
        </ul>
      </div>

      <div style="background: #fef3f9; padding: 20px; margin: 20px 0; border-radius: 8px;">
        <h3 style="margin-top: 0;">📱 Day 1 Marketing Blitz</h3>
        <ul>
          <li>✓ MLS listing with your AI description</li>
          <li>✓ Instagram post + Stories (use your AI caption)</li>
          <li>✓ Facebook post to your business page</li>
          <li>✓ Email to your buyer database</li>
          <li>✓ SMS to qualified leads (use your AI snippet)</li>
          <li>✓ LinkedIn post to professional network</li>
        </ul>
      </div>

      <div style="background: #ecfdf5; padding: 20px; margin: 20px 0; border-radius: 8px;">
        <h3 style="margin-top: 0;">🎯 Week 1 Follow-Up</h3>
        <ul>
          <li>✓ Schedule open house(s)</li>
          <li>✓ Retarget engaged leads with additional content</li>
          <li>✓ Post client testimonials about the property</li>
          <li>✓ Share neighborhood highlights and local amenities</li>
          <li>✓ Follow up with showing requests within 2 hours</li>
        </ul>
      </div>

      <p><strong>The hardest part?</strong> Staying consistent with content creation across all channels.</p>

      <p>That's what AgentBio is for: every listing gets a place on your link-in-bio page, with a lead form beside it, and paid plans include AI-written descriptions each month.</p>

      <p>Tomorrow: one last email, then this series ends.</p>

      <p>- The AgentBio Team</p>

      ${ctaButton(siteUrl, 'Put Your Listings on AgentBio')}
    </div>`,

    7: `<!-- Email 7: What AgentBio does -->
    <div style="${baseStyles}">
      <p>Hi ${firstName},</p>

      <p>Over the past week we've covered:</p>
      <ul>
        <li>Writing descriptions that describe an experience, not a spec sheet</li>
        <li>Seven words worth using</li>
        <li>Choosing the right style for the home</li>
        <li>Four checks before a listing goes live</li>
        <li>A listing checklist beyond the description</li>
      </ul>

      <p>A description does its job once a buyer reads it. AgentBio gives you somewhere to put the listing where they can act on it:</p>

      <ul>
        <li>A link-in-bio page with your active and sold listings</li>
        <li>A page for each listing, with a lead form beside it</li>
        <li>An email to you the moment a lead comes in</li>
        <li>Analytics on page views, link clicks and lead sources</li>
        <li>AI listing descriptions each month on paid plans</li>
      </ul>

      <p>You can set it up on the free plan and upgrade only if it earns its keep. The plans, and what each includes, are at <a href="${siteUrl}/pricing" style="color: #6d28d9;">agentbio.net/pricing</a>.</p>

      ${ctaButton(siteUrl, 'Create My Free Page')}

      <p style="margin-top: 40px;">This is the last email in this series.</p>

      <p>To your success,<br>The AgentBio Team</p>

      <p style="font-size: 12px; color: #6b7280; margin-top: 40px;">P.S. Questions? Hit reply.</p>
    </div>`,
  };

  return emails[sequenceNumber];
}
