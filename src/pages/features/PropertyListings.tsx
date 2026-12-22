import * as React from 'react';
import { getCanonicalUrl } from '@/config/seo.config';
import { Link } from 'react-router-dom';
import { Home, Image, DollarSign, MapPin, Check } from 'lucide-react';
import { SEOHead } from '@/components/SEOHead';
import { PublicHeader } from '@/components/layout/PublicHeader';
import { PublicFooter } from '@/components/layout/PublicFooter';
import { HeroSection } from '@/components/hero/HeroSection';
import { PRICING_PLANS, listingAllowanceSummary } from '@/config/pricing-plans';

/*
 * Every claim here must be something the public page shows (US-355, the last
 * /features slice of US-295). The page used to promise"unlimited" listings
 * (Professional allows 25; the allowance now comes from PRICING_PLANS),
 *"MLS compliance built-in" with"MLS attribution" and a Fair Housing
 * disclaimer on every page,"GDPR standards met", an estimated monthly
 * payment, price-reduction and"Just Listed" badges, year built and HOA fees,
 * neighbourhood information, close dates and before/after photos. What the
 * public page shows: photos, price, price per square foot, beds, baths,
 * square feet, lot size, property type, days on market, the agent's
 * highlights, a virtual tour link, the MLS number, the status badge, upcoming
 * open houses, and the Equal Housing Opportunity logo and statement with the
 * agent's license number and state (FullProfilePage, ListingDetailModal,
 * ProfileHeader, UpcomingOpenHouses).
 */
const ALLOWANCE = listingAllowanceSummary();
const FREE_LISTINGS = PRICING_PLANS.find((plan) => plan.price_monthly === 0)?.limits.listings;
const DESCRIPTION =
  'Show active and sold listings on your bio page with photo galleries, price, beds/baths, square footage and the MLS number on each one.';

export default function PropertyListings() {
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: 'Property Listing Galleries - AgentBio Feature',
    description: DESCRIPTION,
    mainEntity: {
      '@type': 'SoftwareApplication',
      name: 'AgentBio Property Listings',
      applicationCategory: 'BusinessApplication',
      featureList: [
        `Property listings with photo galleries (${ALLOWANCE})`,
        'Property details: price, beds/baths, square footage, MLS#',
        'Status badges: Active, Pending, Sold',
        'Virtual tour links',
        'Equal Housing Opportunity logo and statement, license number and MLS number shown',
        'Mobile-optimized property browsing',
      ],
    },
  };

  return (
    <>
      <SEOHead
        title="Property Listing Galleries | Showcase Real Estate on Your Bio Page"
        description={DESCRIPTION}
        keywords={[
          'property listing gallery',
          'showcase real estate listings',
          'link in bio with property listings',
          'real estate portfolio page',
          'real estate listings on instagram bio',
        ]}
        canonicalUrl={getCanonicalUrl('/features/property-listings')}
        schema={schema}
      />
      <main id="main-content" className="min-h-screen bg-background" tabIndex={-1}>
        <PublicHeader />

        {/* Direct Answer */}
        <section className="py-8 bg-background/95 border-b border-gray-200">
          <div className="container mx-auto px-4">
            <div className="max-w-4xl mx-auto">
              <p className="text-base md:text-lg leading-relaxed">
                <strong>
                  AgentBio&apos;s property listing galleries let real estate agents show their
                  active and sold properties
                </strong>{' '}
                with full photo galleries, pricing, beds/baths, square footage, MLS numbers, and
                property descriptions directly on their bio page. Unlike generic link-in-bio tools,
                each listing carries a status badge (active, pending, sold) and an optional virtual
                tour link, and your page shows the Equal Housing Opportunity logo and your license
                number, all laid out for phones arriving from Instagram. Plans allow {ALLOWANCE}.
              </p>
            </div>
          </div>
        </section>

        {/* Hero */}
        <HeroSection
          title="Property Listing Galleries"
          subtitle="Showcase Your Real Estate Portfolio Like Never Before"
          description="Display your properties with full photo galleries, pricing, and details. Turn your Instagram bio into a mobile-optimized real estate showroom."
          primaryCta={{
            text: 'Start Showcasing Properties Free',
            href: '/auth/register',
          }}
          secondaryCta={{
            text: 'See Example Portfolios',
            href: '/#demo-profiles',
          }}
        />

        {/* What You Can Display */}
        <section className="py-20 bg-background/50">
          <div className="container mx-auto px-4">
            <header className="mx-auto max-w-5xl mb-10">
              <h2 className="text-4xl md:text-5xl font-black mb-4">
                Everything Buyers Want to See
              </h2>
              <p className="text-xl max-w-3xl">
                Display all the property information buyers need to make a decision
              </p>
            </header>

            <div className="max-w-5xl mx-auto grid md:grid-cols-2 gap-8">
              <FeatureCard
                icon={<Image />}
                title="Full Photo Galleries"
                description="Upload as many photos as each listing needs and put them in order. Buyers swipe through every image without leaving your bio page."
              />

              <FeatureCard
                icon={<DollarSign />}
                title="Pricing Information"
                description="Asking price on every card, and price per square foot worked out for you in the listing detail."
              />

              <FeatureCard
                icon={<Home />}
                title="Property Details"
                description="Beds, baths, square footage, lot size, property type and days on market. Add your own highlights, such as a pool, a new roof or the school district."
              />

              <FeatureCard
                icon={<MapPin />}
                title="Location & MLS Info"
                description="Street address and city on each listing, with the MLS number shown in the listing detail."
              />
            </div>
          </div>
        </section>

        {/* Active vs Sold Properties */}
        <section className="py-20 bg-background">
          <div className="container mx-auto px-4">
            <header className="mx-auto max-w-4xl mb-10">
              <h2 className="text-4xl md:text-5xl font-black mb-4">
                Active Listings + Sold Properties = Complete Portfolio
              </h2>
            </header>

            <div className="max-w-4xl mx-auto grid md:grid-cols-2 gap-8">
              <div className="p-8 rounded-xl bg-gray-50">
                <div className="mb-4">
                  <div className="inline-flex items-center gap-2 px-4 py-2 bg-green-500/10 border border-green-500/20 rounded-full text-sm mb-4">
                    <span className="text-green-700">Active Listings</span>
                  </div>
                </div>
                <h3 className="text-2xl font-bold text-foreground mb-4">
                  Showcase What&apos;s Available
                </h3>
                <ul className="space-y-3">
                  <li className="flex items-start gap-3">
                    <Check className="h-5 w-5 text-green-700 flex-shrink-0 mt-0.5" />
                    Highlight your best listings first
                  </li>
                  <li className="flex items-start gap-3">
                    <Check className="h-5 w-5 text-green-700 flex-shrink-0 mt-0.5" />
                    Feature a listing so it leads your page
                  </li>
                  <li className="flex items-start gap-3">
                    <Check className="h-5 w-5 text-green-700 flex-shrink-0 mt-0.5" />
                    Add virtual tour links
                  </li>
                  <li className="flex items-start gap-3">
                    <Check className="h-5 w-5 text-green-700 flex-shrink-0 mt-0.5" />
                    Include open house dates
                  </li>
                </ul>
              </div>

              <div className="p-8 rounded-xl bg-gray-50">
                <div className="mb-4">
                  <div className="inline-flex items-center gap-2 px-4 py-2 bg-brand-500/10 border border-brand-500/20 rounded-full text-sm mb-4">
                    <span className="text-brand-700">Sold Properties</span>
                  </div>
                </div>
                <h3 className="text-2xl font-bold text-foreground mb-4">Prove Your Track Record</h3>
                <ul className="space-y-3">
                  <li className="flex items-start gap-3">
                    <Check className="h-5 w-5 text-brand-700 flex-shrink-0 mt-0.5" />
                    Keep the sold price on each sold listing
                  </li>
                  <li className="flex items-start gap-3">
                    <Check className="h-5 w-5 text-brand-700 flex-shrink-0 mt-0.5" />
                    Keep the full photo gallery after the sale
                  </li>
                  <li className="flex items-start gap-3">
                    <Check className="h-5 w-5 text-brand-700 flex-shrink-0 mt-0.5" />
                    Pair them with reviews from your clients
                  </li>
                  <li className="flex items-start gap-3">
                    <Check className="h-5 w-5 text-brand-700 flex-shrink-0 mt-0.5" />
                    Build credibility with volume
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* What the public page shows for compliance */}
        <section className="py-20 bg-background/50">
          <div className="container mx-auto px-4">
            <header className="mx-auto max-w-4xl mb-10">
              <h2 className="text-4xl md:text-5xl font-black mb-4">
                The Disclosures Your Page Shows
              </h2>
              <p className="text-xl max-w-3xl">
                The basics most MLS and state advertising rules ask for. Your broker and MLS have
                the final word on what else your advertising needs.
              </p>
            </header>

            <div className="max-w-4xl mx-auto">
              <div className="grid md:grid-cols-3 gap-6">
                {[
                  {
                    title: 'Equal Housing Opportunity',
                    description: 'The logo and statement appear at the foot of your public page',
                  },
                  {
                    title: 'License Number',
                    description: 'Your license number and state appear on your profile',
                  },
                  {
                    title: 'MLS Number',
                    description: 'Shown on each listing that has one',
                  },
                ].map((item, i) => (
                  <div key={i} className="p-6 rounded-xl bg-gray-50">
                    <h3 className="text-lg text-foreground mb-2">{item.title}</h3>
                    <p className="text-sm text-muted-foreground">{item.description}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* How It Works */}
        <section className="py-20 bg-background">
          <div className="container mx-auto px-4">
            <header className="mx-auto max-w-3xl mb-10">
              <h2 className="text-4xl md:text-5xl font-black mb-4">Add Listings in 3 Easy Steps</h2>
            </header>

            <div className="max-w-3xl mx-auto space-y-6">
              <StepCard
                number={1}
                title="Upload Property Photos"
                description="Drag and drop photos or upload from your device, as many as the listing needs."
              />

              <StepCard
                number={2}
                title="Fill in Property Details"
                description="Add price, beds/baths, square footage, address, MLS number, and description. Takes 2 minutes per listing."
              />

              <StepCard
                number={3}
                title="Publish & Share"
                description="Your listing appears instantly on your bio page. Share the link in Instagram Stories, posts, and DMs."
              />
            </div>
          </div>
        </section>

        {/* CTA */}
        <section className="py-20 bg-background/50">
          <div className="container mx-auto px-4 text-center">
            <h2 className="text-4xl md:text-5xl font-black mb-4">
              Ready to Showcase Your Listings?
            </h2>
            <p className="text-xl mb-8 max-w-2xl mx-auto">
              Create your professional real estate portfolio: {ALLOWANCE}
            </p>
            <Link
              to="/auth/register"
              className="inline-flex items-center gap-2 px-8 py-4 bg-brand-600 text-white font-bold rounded-lg hover:bg-brand-700 transition-colors"
            >
              Start Free
            </Link>
            <p className="text-sm text-muted-foreground mt-4">
              No credit card required • {FREE_LISTINGS} free listings • Upgrade anytime
            </p>
          </div>
        </section>

        <PublicFooter />
      </main>
    </>
  );
}

function FeatureCard({
  icon,
  title,
  description,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="flex items-start gap-6 p-6 rounded-xl bg-gray-50 hover:border-brand-600 transition-all">
      <div className="flex-shrink-0 p-3 rounded-lg bg-brand-50 text-brand-600">
        {React.cloneElement(icon as React.ReactElement, { className: 'h-6 w-6' })}
      </div>
      <div>
        <h3 className="text-xl mb-2">{title}</h3>
        <p className="leading-relaxed">{description}</p>
      </div>
    </div>
  );
}

function StepCard({
  number,
  title,
  description,
}: {
  number: number;
  title: string;
  description: string;
}) {
  return (
    <div className="flex items-start gap-6 p-6 rounded-xl bg-gray-50">
      <div className="flex-shrink-0 w-12 h-12 rounded-full bg-brand-600 flex items-center justify-center text-white text-xl">
        {number}
      </div>
      <div>
        <h3 className="text-xl mb-2">{title}</h3>
        <p className="leading-relaxed">{description}</p>
      </div>
    </div>
  );
}
