import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  Heart,
  Bed,
  Bath,
  CalendarDays,
  Maximize,
  MapPin,
  Share2,
} from 'lucide-react';
import { listingPriceText } from '@/lib/listingPrice';
import {
  fallBackToOriginal,
  FEATURED_LISTING_IMAGE_SIZES,
  HIGH_FETCH_PRIORITY,
  responsiveImage,
} from '@/lib/images';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import type { PublicProfileListing } from '@/types';
import type { OpenHouseBadges } from '@/hooks/useOpenHouseBadges';
import { currentListingShareUrl } from '@/lib/listingShare';

import { listingStatusBadgeClass } from '@/lib/listingStatus';
interface FeaturedListingsCarouselProps {
  listings: PublicProfileListing[];
  /**
   * The listing's own page (US-408). "View Details" is a real link to it, so
   * the featured homes are discoverable by a crawler and can be opened in a new
   * tab. It was a <button> that navigated in an onClick handler.
   */
  listingHref?: (listing: PublicProfileListing) => string;
  openHouses?: OpenHouseBadges;
  autoRotate?: boolean;
  interval?: number;
}

const statusLabels: Record<string, string> = {
  active: 'Active',
  pending: 'Pending',
  under_contract: 'Under Contract',
  sold: 'Sold',
  draft: 'Draft',
};

// Storage key for saved listings
const SAVED_LISTINGS_KEY = 'agentbio_saved_listings';

// Helper to get saved listings from localStorage
const getSavedListings = (): string[] => {
  try {
    const saved = localStorage.getItem(SAVED_LISTINGS_KEY);
    return saved ? JSON.parse(saved) : [];
  } catch {
    return [];
  }
};

// Helper to save listings to localStorage
const saveListing = (listingId: string): void => {
  const saved = getSavedListings();
  if (!saved.includes(listingId)) {
    saved.push(listingId);
    localStorage.setItem(SAVED_LISTINGS_KEY, JSON.stringify(saved));
  }
};

// Helper to remove listing from saved
const unsaveListing = (listingId: string): void => {
  const saved = getSavedListings().filter((id) => id !== listingId);
  localStorage.setItem(SAVED_LISTINGS_KEY, JSON.stringify(saved));
};

export function FeaturedListingsCarousel({
  listings,
  listingHref,
  openHouses,
  autoRotate = true,
  interval = 4000,
}: FeaturedListingsCarouselProps) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [savedListings, setSavedListings] = useState<string[]>([]);
  // Under prefers-reduced-motion the slide changes by cross-fade only, and the
  // price/address/stats do not slide up (US-260). Per component rather than a
  // MotionConfig in App, so the entry chunk does not import framer-motion.
  const reduceMotion = useReducedMotion() ?? false;

  // Load saved listings on mount
  useEffect(() => {
    setSavedListings(getSavedListings());
  }, []);

  // Filter for featured listings
  const featuredListings = listings.filter((l) => l.is_featured);

  // Auto-advance carousel. Declared before the early return so this hook is
  // always called in the same order (rules of hooks).
  useEffect(() => {
    // prefers-reduced-motion is a request not to be shown unrequested motion,
    // and a panel that replaces itself every four seconds is exactly that. It
    // was ignored entirely; a visitor who had asked their OS for stillness got
    // an auto-rotating carousel anyway (US-113). Honouring it here leaves the
    // arrows and dots, so nothing becomes unreachable — it only stops moving
    // on its own.
    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (!autoRotate || isPaused || reduceMotion || featuredListings.length <= 1) return;

    const timer = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % featuredListings.length);
    }, interval);

    return () => clearInterval(timer);
  }, [autoRotate, isPaused, featuredListings.length, interval]);

  // If no featured listings, don't render
  if (featuredListings.length === 0) {
    return null;
  }

  const currentListing = featuredListings[currentIndex];
  const currentPrice = listingPriceText(currentListing?.price);
  const isCurrentSaved = savedListings.includes(currentListing.id);

  // Handle save/unsave listing
  const handleSaveClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isCurrentSaved) {
      unsaveListing(currentListing.id);
      setSavedListings((prev) => prev.filter((id) => id !== currentListing.id));
      toast.success('Removed from saved listings');
    } else {
      saveListing(currentListing.id);
      setSavedListings((prev) => [...prev, currentListing.id]);
      toast.success('Saved to your favorites');
    }
  };

  // Handle share listing
  const handleShareClick = async () => {
    const address = currentListing.address || 'Property';
    const city = currentListing.city || '';

    const shareTitle = `Check out this property: ${address}`;
    const shareText = `${address}${city ? `, ${city}` : ''}${currentPrice && ` - ${currentPrice}`}`;
    // The listing, not the profile it is featured on (US-114).
    const shareUrl = currentListingShareUrl(currentListing.id) ?? window.location.href;

    // Try native share API first (mobile)
    if (navigator.share) {
      try {
        await navigator.share({
          title: shareTitle,
          text: shareText,
          url: shareUrl,
        });
        toast.success('Shared successfully!');
      } catch (err) {
        // User cancelled or share failed - fallback to copy
        if ((err as Error).name !== 'AbortError') {
          await copyToClipboard(shareUrl);
        }
      }
    } else {
      // Fallback to copy to clipboard
      await copyToClipboard(shareUrl);
    }
  };

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Link copied to clipboard!');
    } catch {
      toast.error('Failed to copy link');
    }
  };

  const goToNext = () => {
    setCurrentIndex((prev) => (prev + 1) % featuredListings.length);
  };

  const goToPrev = () => {
    setCurrentIndex((prev) => (prev - 1 + featuredListings.length) % featuredListings.length);
  };

  const goToSlide = (index: number) => {
    setCurrentIndex(index);
  };

  // Variants up to 800px, never the original (US-243).
  const primaryPhoto = responsiveImage(currentListing.image || currentListing.photos?.[0]);

  return (
    <div
      className="relative w-full h-[400px] md:h-[500px] lg:h-[600px] overflow-hidden rounded-xl shadow-2xl bg-gray-900"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      // Touch and focus pause it too. Hover-only meant a phone user — who has
      // no hover — could not stop the panel changing under their thumb, and a
      // keyboard user tabbing through the controls kept losing the slide they
      // were on (US-113).
      onTouchStart={() => setIsPaused(true)}
      onFocusCapture={() => setIsPaused(true)}
      onBlurCapture={() => setIsPaused(false)}
    >
      <AnimatePresence mode="wait">
        <motion.div
          key={currentIndex}
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, x: 100 }}
          animate={reduceMotion ? { opacity: 1 } : { opacity: 1, x: 0 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: -100 }}
          transition={{ duration: reduceMotion ? 0.2 : 0.5, ease: 'easeInOut' }}
          className="absolute inset-0"
        >
          {/* Background Image */}
          <img
            src={primaryPhoto.src}
            srcSet={primaryPhoto.srcSet}
            sizes={primaryPhoto.srcSet ? FEATURED_LISTING_IMAGE_SIZES : undefined}
            width={1024}
            height={600}
            alt={currentListing.address || 'Featured Property'}
            className="w-full h-full object-cover"
            // The first slide is the page's largest above-the-fold image, and
            // the one FullProfilePage preloads. Later slides only appear after
            // the visitor has been on the page a while.
            loading={currentIndex === 0 ? 'eager' : 'lazy'}
            decoding="async"
            {...(currentIndex === 0 ? HIGH_FETCH_PRIORITY : {})}
            onError={(e) => fallBackToOriginal(e.currentTarget, primaryPhoto.original)}
          />

          {/* Gradient Overlay */}
          <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent" />

          {/* Property Info Overlay */}
          <div className="absolute inset-0 flex flex-col justify-between p-6 md:p-8 lg:p-10">
            {/* Top Row - Status Badge */}
            <div className="flex items-start justify-between">
              <div className="flex gap-2">
                <span
                  className={cn(
                    'px-3 py-1.5 rounded-full text-xs md:text-sm font-semibold shadow-lg backdrop-blur-sm',
                    listingStatusBadgeClass(currentListing.status)
                  )}
                >
                  {statusLabels[currentListing.status ?? 'active']}
                </span>
                <span className="px-3 py-1.5 bg-purple-600 text-white rounded-full text-xs md:text-sm font-semibold shadow-lg">
                  Featured
                </span>
              </div>

              {/* Save Button */}
              <button
                onClick={handleSaveClick}
                className={cn(
                  'p-2 md:p-3 backdrop-blur-md rounded-full transition-all group',
                  isCurrentSaved ? 'bg-red-500 hover:bg-red-600' : 'bg-white/20 hover:bg-white/30'
                )}
                aria-label={isCurrentSaved ? 'Remove from saved' : 'Save property'}
              >
                <Heart
                  className={cn(
                    'h-5 w-5 md:h-6 md:w-6 transition-all',
                    isCurrentSaved ? 'text-white fill-white' : 'text-white group-hover:fill-white'
                  )}
                />
              </button>
            </div>

            {/* Bottom Row - Property Details */}
            <div className="space-y-4">
              {openHouses?.[currentListing.id] && (
                <p className="mb-0 inline-flex items-center gap-2 rounded-md bg-amber-100 px-3 py-1.5 text-sm font-semibold text-amber-950">
                  <CalendarDays className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Open house {openHouses[currentListing.id]}
                </p>
              )}

              {/* Price */}
              {currentPrice && (
                <motion.h2
                  initial={reduceMotion ? false : { y: 20, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  transition={{ delay: 0.2 }}
                  className="text-3xl md:text-4xl lg:text-5xl font-bold text-white mb-2 break-words"
                >
                  {currentPrice}
                </motion.h2>
              )}

              {/* Address */}
              <motion.div
                initial={reduceMotion ? false : { y: 20, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ delay: 0.3 }}
                className="flex items-start gap-2"
              >
                <MapPin className="h-5 w-5 md:h-6 md:w-6 text-white flex-shrink-0 mt-1" />
                <p className="text-base md:text-lg lg:text-xl text-white font-medium">
                  {currentListing.address || ''}
                  {currentListing.city && `, ${currentListing.city}`}
                  {currentListing.state && `, ${currentListing.state}`}
                </p>
              </motion.div>

              {/* Property Stats */}
              <motion.div
                initial={reduceMotion ? false : { y: 20, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ delay: 0.4 }}
                className="flex flex-wrap gap-4 md:gap-6 text-white"
              >
                {/* Same falsy-guard bug as ProfileHeader: 0 beds renders a
                    literal "0" rather than nothing (US-112). */}
                {(currentListing.bedrooms ?? 0) > 0 && (
                  <div className="flex items-center gap-2">
                    <Bed className="h-5 w-5 md:h-6 md:w-6" />
                    <span className="text-base md:text-lg font-medium">
                      {currentListing.bedrooms} Beds
                    </span>
                  </div>
                )}
                {(currentListing.bathrooms ?? 0) > 0 && (
                  <div className="flex items-center gap-2">
                    <Bath className="h-5 w-5 md:h-6 md:w-6" />
                    <span className="text-base md:text-lg font-medium">
                      {currentListing.bathrooms} Baths
                    </span>
                  </div>
                )}
                {(currentListing.square_feet ?? 0) > 0 && (
                  <div className="flex items-center gap-2">
                    <Maximize className="h-5 w-5 md:h-6 md:w-6" />
                    <span className="text-base md:text-lg font-medium">
                      {currentListing.square_feet?.toLocaleString()} sqft
                    </span>
                  </div>
                )}
              </motion.div>

              {/* Action Buttons */}
              <motion.div
                initial={reduceMotion ? false : { y: 20, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ delay: 0.5 }}
                className="flex flex-wrap gap-3"
              >
                {listingHref && (
                  <Link
                    to={listingHref(currentListing)}
                    className="bg-white text-gray-900 px-6 py-3 md:px-8 md:py-4 rounded-lg font-semibold text-sm md:text-base hover:bg-gray-100 transition-all flex items-center gap-2 shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black"
                  >
                    <Eye className="h-4 w-4 md:h-5 md:w-5" aria-hidden="true" />
                    View Details
                    <span className="sr-only">: {currentListing.address || 'this property'}</span>
                  </Link>
                )}
                <button
                  onClick={handleShareClick}
                  className="bg-white/10 backdrop-blur-md text-white px-6 py-3 md:px-8 md:py-4 rounded-lg font-semibold text-sm md:text-base hover:bg-white/20 transition-all border border-white/20 flex items-center gap-2"
                >
                  <Share2 className="h-4 w-4 md:h-5 md:w-5" />
                  Share
                </button>
              </motion.div>
            </div>
          </div>
        </motion.div>
      </AnimatePresence>

      {/* Navigation Arrows */}
      {featuredListings.length > 1 && (
        <>
          <button
            onClick={goToPrev}
            className="absolute left-4 top-1/2 -translate-y-1/2 p-2 md:p-3 bg-white/20 hover:bg-white/30 backdrop-blur-md rounded-full transition-all z-10 group"
            aria-label="Previous property"
          >
            <ChevronLeft className="h-6 w-6 md:h-8 md:w-8 text-white" />
          </button>
          <button
            onClick={goToNext}
            className="absolute right-4 top-1/2 -translate-y-1/2 p-2 md:p-3 bg-white/20 hover:bg-white/30 backdrop-blur-md rounded-full transition-all z-10 group"
            aria-label="Next property"
          >
            <ChevronRight className="h-6 w-6 md:h-8 md:w-8 text-white" />
          </button>
        </>
      )}

      {/* Carousel Indicators */}
      {featuredListings.length > 1 && (
        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 flex gap-2 z-10">
          {featuredListings.map((_, idx) => (
            <button
              key={idx}
              onClick={() => goToSlide(idx)}
              className={cn(
                'h-2 rounded-full transition-all',
                idx === currentIndex ? 'w-8 bg-white' : 'w-2 bg-white/50 hover:bg-white/75'
              )}
              aria-label={`Go to property ${idx + 1}`}
            />
          ))}
        </div>
      )}

      {/* Property Counter */}
      {featuredListings.length > 1 && (
        <div className="absolute top-6 right-6 px-3 py-1.5 bg-black/50 backdrop-blur-md rounded-full text-white text-sm font-medium">
          {currentIndex + 1} / {featuredListings.length}
        </div>
      )}
    </div>
  );
}
