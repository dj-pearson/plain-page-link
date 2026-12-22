/**
 * The pictures shown when one of our pages is posted, and the size each
 * actually is (US-174, US-175).
 *
 * Four components each hardcoded `og:image:width 1200` and
 * `og:image:height 630` next to the URL. Cover.png was then 1536x1024 — a 1.5 aspect
 * ratio where the tags claim 1.905. Facebook, LinkedIn, Slack and X read those
 * numbers to reserve layout before the bytes arrive, so every unfurl of every
 * page on the site reserved a shape the image does not have.
 *
 * Worse, ArticleSEO asserted the same 1200x630 for an article's own
 * featured_image_url — an arbitrary upload the code has never seen — including
 * inside the BlogPosting JSON-LD as ImageObject.width / .height. Google reads
 * those to decide large-image rich-result eligibility, which needs 1200px or
 * more. Claiming 1200 for an image that might be 600 is not a rounding error;
 * it is a false eligibility claim about a file the crawler is about to fetch
 * and measure for itself.
 *
 * So the rule this file exists to hold: state a dimension only for an image
 * whose dimensions are known here. For anything supplied by a caller, emit the
 * URL and no size. The Open Graph spec makes width and height optional, and an
 * absent number costs a placeholder; a wrong one costs a broken card.
 *
 * The numbers below are verified against the bytes on disk by
 * src/config/og-image.test.ts, which reads the PNG header. Editing them without
 * changing the file fails that test, and so does replacing the file without
 * editing them.
 */

export interface SocialImage {
  /** Path under public/, served from the site root. */
  path: string;
  /** Intrinsic width in pixels, as the file has it. */
  width: number;
  /** Intrinsic height in pixels, as the file has it. */
  height: number;
  /** Fallback alt text, used when a page does not describe its own image. */
  alt: string;
}

/**
 * What a page without a picture of its own shows, and the homepage's (US-175).
 *
 * Still called Cover.png because links already posted, and index.html, name it.
 */
export const DEFAULT_SOCIAL_IMAGE: SocialImage = {
  path: '/Cover.png',
  width: 1200,
  height: 630,
  alt: 'A green sign that says: Link in Bio for Real Estate Agents. AgentBio, agentbio.net',
};

/**
 * The marketing pages that have their own picture: their title on the sign,
 * drawn by scripts/generate-social-images.mjs. City pages (/for/...) all do.
 * To add one, put it here and in social-images.json, build, and run
 * `npm run social-images`. The tests and verify:seo say when one is missing or
 * its title has moved on. They live under /icons/ because a new folder in public/
 * would be a web address an agent could already have as a username.
 */
export const SOCIAL_IMAGE_PAGES: readonly string[] = [
  '/pricing',
  '/press',
  '/for-real-estate-agents',
  '/instagram-bio-for-realtors',
  '/features/property-listings',
  '/features/lead-capture',
  '/features/calendar-booking',
  '/features/testimonials',
  '/features/analytics',
  '/vs/linktree',
  '/vs/beacons',
  '/vs/later',
  '/tools',
  '/tools/instagram-bio-analyzer',
  '/tools/listing-description-generator',
  '/tools/real-estate-agent-bio-generator',
  '/privacy',
  '/terms',
  '/dmca',
  '/acceptable-use',
  '/cookies',
  '/privacy-choices',
  '/accessibility',
  '/blog',
];

function pathOf(url: string): string {
  try {
    return new URL(url, 'https://agentbio.net').pathname.replace(/(.)\/$/, '$1');
  } catch {
    return url;
  }
}

/** The picture for one of our own pages, by its address or its path. */
export function socialImageFor(page: string | null | undefined, title?: string): SocialImage {
  const path = page ? pathOf(page) : '/';
  if (!SOCIAL_IMAGE_PAGES.includes(path) && !/^\/for\/[a-z-]+$/.test(path)) {
    return DEFAULT_SOCIAL_IMAGE;
  }
  const { width, height } = DEFAULT_SOCIAL_IMAGE;
  const says = (title ?? '').split(' | ')[0].replace(/\s*[–—-]\s*AgentBio.*$/, '');
  return {
    path: `/icons/share/${path.slice(1).replace(/\//g, '-')}.png`,
    width,
    height,
    alt: says
      ? `A green sign that says: ${says}. AgentBio, agentbio.net`
      : DEFAULT_SOCIAL_IMAGE.alt,
  };
}

/**
 * Whether a social image is one of ours, and so one whose size is known. By
 * path, because the same file is served from whichever origin getBaseUrl() says.
 */
export function isOwnSocialImage(url: string | null | undefined): boolean {
  if (!url) return false;
  const path = pathOf(url);
  return path === DEFAULT_SOCIAL_IMAGE.path || /^\/icons\/share\/[a-z-]+\.png$/.test(path);
}

/**
 * The organisation logo, and the size it actually is (US-178).
 *
 * SEO_CONFIG.organization declared logoWidth 512 and logoHeight 512, and two
 * Organization schemas shipped `logo: { '@type': 'ImageObject', width: '512',
 * height: '512' }` on every page. public/logo.png is 946x436. Google reads
 * Organization.logo for the knowledge panel and fetches the file, so this was
 * the US-174 defect again, in the node that says who the company is.
 *
 * Verified against the bytes on disk by src/config/og-image.test.ts, the same
 * way DEFAULT_SOCIAL_IMAGE is.
 */
export const ORGANIZATION_LOGO: SocialImage = {
  path: '/logo.png',
  width: 946,
  height: 436,
  alt: 'AgentBio',
};
