/**
 * Listings, reviews and links for the Theme page's Live Preview (US-544).
 *
 * These are the public page's own components with made-up content, in the same
 * order and under the same section ids as FullProfilePage, so a selector that
 * works here works on /:username and one that stops matching there stops
 * matching here. The preview used to have one hand-written card, and an agent
 * styling their links or reviews found out only after saving.
 *
 * Loaded on demand: ThemeLivePreview shows its header first.
 */
import { useEffect, type RefObject } from 'react';
import CustomLinks from '@/components/profile/CustomLinks';
import ListingGallery from '@/components/profile/ListingGallery';
import { TestimonialSection } from '@/components/profile/TestimonialSection';
import type { PublicProfileListing } from '@/types';
import type { PublicTestimonial } from '@/types/testimonial';

const listing = (
  id: string,
  address: string,
  price: string,
  facts: Pick<PublicProfileListing, 'bedrooms' | 'bathrooms' | 'square_feet' | 'status'>
): PublicProfileListing => ({
  id: `preview-${id}`,
  address,
  price,
  city: 'Your City',
  state: null,
  zip_code: null,
  image: '/placeholder-property.svg',
  photos: null,
  sort_order: null,
  is_featured: false,
  days_on_market: null,
  description: null,
  property_type: 'single_family',
  mls_number: null,
  lot_size_acres: null,
  virtual_tour_url: null,
  highlights: null,
  created_at: null,
  ...facts,
});

const LISTINGS = [
  listing('listing-1', '12 Sample Street', '525000', {
    bedrooms: 4,
    bathrooms: 3,
    square_feet: 2400,
    status: 'active',
  }),
  listing('listing-2', '48 Example Avenue', '389000', {
    bedrooms: 3,
    bathrooms: 2,
    square_feet: 1650,
    status: 'pending',
  }),
];

const testimonial = (
  id: string,
  client_name: string,
  client_title: string,
  review: string
): PublicTestimonial => ({
  id: `preview-${id}`,
  client_name,
  client_title,
  review,
  client_photo: null,
  rating: 5,
  sort_order: null,
  date: null,
  is_featured: false,
  transaction_type: null,
  property_type: null,
  created_at: null,
  is_published: true,
});

const TESTIMONIALS = [
  testimonial('review-1', 'Sample Client', 'Home buyer', 'This is how a client review looks.'),
  testimonial(
    'review-2',
    'Another Client',
    'Home seller',
    'Reviews sit side by side on a computer.'
  ),
  testimonial('review-3', 'Third Client', 'Home buyer', 'Your page shows three at a time.'),
];

const LINKS = [
  {
    id: 'preview-link-1',
    title: 'Book a call',
    url: 'https://example.com/book',
    icon: 'calendar',
    position: 0,
    is_active: true,
  },
  {
    id: 'preview-link-2',
    title: 'Search homes',
    url: 'https://example.com/search',
    icon: 'search',
    position: 1,
    is_active: true,
  },
];

interface ThemePreviewSectionsProps {
  /** The preview these are drawn in. */
  sample: RefObject<HTMLElement>;
}

export default function ThemePreviewSections({ sample }: ThemePreviewSectionsProps) {
  // A picture of the page, inside aria-hidden: its controls must not take
  // keyboard focus.
  useEffect(() => {
    sample.current
      ?.querySelectorAll<HTMLElement>('a, button, input')
      .forEach((control) => (control.tabIndex = -1));
  }, [sample]);

  return (
    <>
      <section id="listings" className="pt-4 sm:pt-6">
        <ListingGallery
          listings={LISTINGS}
          title="All Properties"
          listingHref={(l) => `/preview/listing/${l.id}`}
        />
      </section>
      <section id="testimonials" className="pt-4 sm:pt-8">
        <TestimonialSection testimonials={TESTIMONIALS} />
      </section>
      <CustomLinks links={LINKS} />
    </>
  );
}
