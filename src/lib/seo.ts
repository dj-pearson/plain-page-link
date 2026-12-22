/**
 * The JSON-LD that describes AgentBio itself: its Organization, the service it
 * sells, and breadcrumbs.
 *
 * Twelve more helpers were here (page-builder schemas, robots.txt, meta tags,
 * title trimming, a pricing schema) that no page called; US-585 removed them.
 * dead-claim-exports.test.ts keeps an uncalled one from coming back.
 */

import { PRICING_PLANS } from '@/config/pricing-plans';
import { SAME_AS } from '@/config/social-profiles';
import { organizationId, organizationLogo, publisherOrganization } from '@/config/site-entities';
import { getBaseUrl, offerPriceValidUntil } from '@/config/seo.config';

/**
 * Breadcrumb item interface
 */
export interface BreadcrumbItem {
  name: string;
  url: string;
}

/**
 * Generate BreadcrumbList Schema
 * Helps Google understand site hierarchy and displays breadcrumbs in search results
 */
export const generateBreadcrumbSchema = (items: BreadcrumbItem[]): Record<string, any> => {
  const itemListElements = items.map((item, index) => ({
    '@type': 'ListItem',
    position: index + 1,
    name: item.name,
    item: item.url,
  }));

  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: itemListElements,
  };
};

/**
 * Generate enhanced Organization Schema with social signals
 * Includes social media profiles, contact info, and ratings for Knowledge Graph optimization
 */
/** Lowest paid monthly plan, from the enforced matrix rather than a literal. */
const STARTING_PRICE = String(
  PRICING_PLANS.filter((plan) => plan.price_monthly > 0)[0]?.price_monthly ?? 0
);

export const generateEnhancedOrganizationSchema = (): Record<string, any> => {
  // getBaseUrl(), not getSafeOrigin(): this describes AgentBio itself, not a
  // tenant's page, so it must not read the host the visitor is on (US-172).
  const baseUrl = getBaseUrl();

  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': organizationId(baseUrl),
    name: 'AgentBio',
    legalName: 'AgentBio Intelligence',
    url: baseUrl,
    // Was width '512', height '512' for a 946x436 file (US-178).
    logo: organizationLogo(baseUrl),
    image: `${baseUrl}/Cover.png`,
    description:
      'AI-powered real estate agent bio page builder. Purpose-built platform for real estate professionals to showcase properties, capture leads, and convert Instagram followers into clients.',
    foundingDate: '2024',
    slogan: 'Transform Instagram followers into qualified leads',
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'Customer Service',
      email: 'support@agentbio.net',
      // No `url`. It pointed at /contact, which has never been a route here —
      // seven pages named it, and since US-176 it does not even answer 200.
      // The email is the contact method; a ContactPoint does not need a page
      // to be valid, and one naming a URL that 404s is worse than one that
      // does not (US-179).
      availableLanguage: ['English'],
    },
    // sameAs claims identity, not links. It listed six accounts under a handle
    // this company does not use, plus a YouTube channel and a GitHub org that
    // appear nowhere else (US-178). One list now, in @/config/social-profiles.
    sameAs: [...SAME_AS],
    // aggregateRating removed (US-157). It claimed ratingValue 4.8 over 523
    // reviews, the same invented pair US-111 took off the landing page and
    // missed here — it was still reaching 31 built pages. Google renders stars
    // in search results from this field, so a fabricated value is a false
    // claim published to everyone who searches, and a structured-data policy
    // violation. Reinstate only from real review data, the way
    // FullProfilePage and ReviewSchema do.
    areaServed: {
      '@type': 'Country',
      name: 'United States',
    },
  };
};

/**
 * Generate enhanced LocalBusiness Schema for homepage/landing page
 * Optimized for local SEO with comprehensive business information
 */
export const generateEnhancedLocalBusinessSchema = (): Record<string, any> => {
  // getBaseUrl(), not getSafeOrigin(): this describes AgentBio itself, not a
  // tenant's page, so it must not read the host the visitor is on (US-172).
  const baseUrl = getBaseUrl();

  return {
    '@context': 'https://schema.org',
    '@type': 'ProfessionalService',
    name: 'AgentBio',
    description:
      'AI-powered real estate agent bio page builder. Purpose-built platform for real estate professionals to showcase properties, capture leads, and convert Instagram followers into clients.',
    url: baseUrl,
    logo: organizationLogo(baseUrl),
    image: `${baseUrl}/Cover.png`,
    priceRange: '$$$',
    // aggregateRating removed (US-157). It claimed ratingValue 4.8 over 523
    // reviews, the same invented pair US-111 took off the landing page and
    // missed here — it was still reaching 31 built pages. Google renders stars
    // in search results from this field, so a fabricated value is a false
    // claim published to everyone who searches, and a structured-data policy
    // violation. Reinstate only from real review data, the way
    // FullProfilePage and ReviewSchema do.
    areaServed: {
      '@type': 'Country',
      name: 'United States',
    },
    serviceType: 'Real Estate Marketing Software',
    // The site Organization by @id, not an anonymous one (US-502).
    provider: publisherOrganization(baseUrl),
    offers: {
      '@type': 'Offer',
      // Was '39', not a plan (US-157).
      price: STARTING_PRICE,
      priceCurrency: 'USD',
      priceValidUntil: offerPriceValidUntil(),
      availability: 'https://schema.org/InStock',
      url: `${baseUrl}/pricing`,
    },
  };
};
