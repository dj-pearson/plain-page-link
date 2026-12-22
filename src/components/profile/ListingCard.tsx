import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Bed, Bath, CalendarDays, Maximize, MapPin, Heart, Eye, Share2, Star } from 'lucide-react';
import { formatNumber } from '@/lib/format';
import { exactListingPrice, listingPriceText } from '@/lib/listingPrice';
import { fallBackToOriginal, LISTING_CARD_IMAGE_SIZES, responsiveImage } from '@/lib/images';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import type { PublicProfileListing } from '@/types';
import { currentListingShareUrl } from '@/lib/listingShare';

import { listingStatusBadgeClass } from '@/lib/listingStatus';
interface ListingCardProps {
  listing: PublicProfileListing;
  /**
   * The listing's own page (`listingPagePath`). The card's control is a real
   * link to it, so a crawler can follow it from the profile and a visitor can
   * middle-click or open it in a new tab (US-408). It was a <button> that
   * navigated in an onClick handler, which offered neither. Without an href the
   * card renders as a non-interactive summary.
   */
  href?: string;
  /** When its next public open house is (useOpenHouseBadges). */
  openHouse?: string;
}

const statusLabels: Record<string, string> = {
  active: 'Active',
  pending: 'Pending',
  under_contract: 'Under Contract',
  sold: 'Sold',
  draft: 'Draft',
};

const SAVED_LISTINGS_KEY = 'agentbio_saved_listings';

export default function ListingCard({ listing, href, openHouse }: ListingCardProps) {
  const [isSaved, setIsSaved] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);

  const address = listing.address || 'Property';
  const city = listing.city || '';
  const state = listing.state || '';
  const priceText = listingPriceText(listing.price);
  const exactPrice = exactListingPrice(listing.price);
  // Canonical columns only — beds/baths/sqft are derived and no longer read
  // (US-106).
  const beds = listing.bedrooms ?? 0;
  const baths = listing.bathrooms ?? 0;
  const sqft = listing.square_feet ?? 0;
  const isFeatured = listing.is_featured;
  const photoCount = listing.photos?.length || 1;

  // The 200/400/800px WebP variants rather than the original, which can be a
  // multi-megabyte phone photo shown in a 330px card (US-243).
  const primaryImage = responsiveImage(listing.image || listing.photos?.[0]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVED_LISTINGS_KEY) || '[]') as string[];
      setIsSaved(saved.includes(listing.id));
    } catch {
      /* ignore */
    }
  }, [listing.id]);

  const handleSave = (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const saved = JSON.parse(localStorage.getItem(SAVED_LISTINGS_KEY) || '[]') as string[];
      if (isSaved) {
        const updated = saved.filter((id) => id !== listing.id);
        localStorage.setItem(SAVED_LISTINGS_KEY, JSON.stringify(updated));
        setIsSaved(false);
        toast.success('Removed from saved');
      } else {
        saved.push(listing.id);
        localStorage.setItem(SAVED_LISTINGS_KEY, JSON.stringify(saved));
        setIsSaved(true);
        toast.success('Saved to favorites!');
      }
    } catch {
      /* ignore */
    }
  };

  const handleShare = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const shareText = `${address}${city ? `, ${city}` : ''}${priceText && ` - ${priceText}`}`;
    // The listing, not the profile it sits on (US-114).
    const shareUrl = currentListingShareUrl(listing.id) ?? window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: shareText, url: shareUrl });
        return;
      } catch {
        /* ignore */
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast.success('Link copied!');
    } catch {
      /* ignore */
    }
  };

  return (
    // A plain container, NOT role="button" (US-113): nesting the save and share
    // buttons inside a control was invalid. The card's one control is the
    // address link below. Its ::after is stretched over the whole card
    // (`relative` here, `after:absolute after:inset-0` on the link), so the
    // large pointer target survives without a click handler on the div — and a
    // middle-click or long-press anywhere on the card acts on a real link. The
    // save/share buttons sit above it (z-10) and stay siblings, not children.
    <div
      className={cn(
        'group relative bg-white rounded-xl overflow-hidden border border-gray-100 shadow-sm transition-all duration-300',
        href && 'hover:shadow-xl'
      )}
    >
      {/* Image Container */}
      <div className="relative h-52 sm:h-56 overflow-hidden">
        {/* Skeleton while loading */}
        {!imageLoaded && <div className="absolute inset-0 bg-gray-200 animate-pulse" />}
        <img
          src={primaryImage.src}
          srcSet={primaryImage.srcSet}
          sizes={primaryImage.srcSet ? LISTING_CARD_IMAGE_SIZES : undefined}
          width={800}
          height={600}
          alt={address}
          className={cn(
            'w-full h-full object-cover transition-transform duration-700 group-hover:scale-110',
            imageLoaded ? 'opacity-100' : 'opacity-0'
          )}
          loading="lazy"
          decoding="async"
          onLoad={() => setImageLoaded(true)}
          onError={(e) => {
            // A missing variant (older upload) retries the original; only a
            // missing original shows the placeholder.
            fallBackToOriginal(e.currentTarget, primaryImage.original);
            setImageLoaded(true);
          }}
        />

        {/* Gradient overlay */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/10 to-transparent" />

        {/* Top badges */}
        <div className="absolute top-3 left-3 flex items-center gap-2">
          <span
            className={cn(
              'px-2.5 py-1 text-white text-xs font-semibold rounded-full shadow-sm backdrop-blur-sm',
              listingStatusBadgeClass(listing.status)
            )}
          >
            {statusLabels[listing.status ?? 'active'] || listing.status}
          </span>
          {isFeatured && (
            <span className="px-2.5 py-1 bg-purple-600/90 backdrop-blur-sm text-white text-xs font-semibold rounded-full flex items-center gap-1">
              <Star className="h-3 w-3 fill-current" /> Featured
            </span>
          )}
        </div>

        {/* Photo count badge */}
        {photoCount > 1 && (
          <div className="absolute top-3 right-3 px-2 py-1 bg-black/50 backdrop-blur-sm rounded-full text-white text-xs font-medium">
            {photoCount} photos
          </div>
        )}

        {/* Always visible below md, hover-revealed above it.
            opacity-0 group-hover alone meant save and share simply did not
            exist on a touch device — there is no hover to trigger them — and a
            keyboard user could focus an invisible control. focus-within keeps
            them visible while either is focused (US-113). */}
        <div className="absolute bottom-3 right-3 z-10 flex gap-2 transition-all duration-300 md:translate-y-2 md:opacity-0 md:group-hover:translate-y-0 md:group-hover:opacity-100 md:focus-within:translate-y-0 md:focus-within:opacity-100">
          <button
            onClick={handleSave}
            className={cn(
              'p-2.5 rounded-full shadow-lg transition-all min-h-[40px] min-w-[40px] flex items-center justify-center',
              isSaved
                ? 'bg-red-500 text-white'
                : 'bg-white/90 backdrop-blur-sm text-gray-700 hover:bg-white'
            )}
            aria-label={isSaved ? 'Remove from saved' : 'Save property'}
          >
            <Heart className={cn('h-4 w-4', isSaved && 'fill-current')} />
          </button>
          <button
            onClick={handleShare}
            className="p-2.5 bg-white/90 backdrop-blur-sm rounded-full shadow-lg text-gray-700 hover:bg-white transition-all min-h-[40px] min-w-[40px] flex items-center justify-center"
            aria-label="Share property"
          >
            <Share2 className="h-4 w-4" />
          </button>
        </div>

        {/* Price overlay */}
        <div className="absolute bottom-3 left-3">
          <div className="text-2xl font-bold text-white drop-shadow-lg break-words">
            {priceText}
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="p-4">
        {openHouse && (
          <p className="mb-3 flex items-start gap-1.5 rounded-md bg-amber-100 px-2.5 py-1.5 text-xs font-semibold text-amber-950">
            <CalendarDays className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Open house {openHouse}
          </p>
        )}

        {/* Address */}
        <div className="flex items-start gap-1.5 mb-3">
          <MapPin className="h-4 w-4 text-gray-400 mt-0.5 flex-shrink-0" />
          <div className="min-w-0">
            {/* The card's real control: one link, nothing nested inside it.
                Its ::after covers the card, so it is the click target
                everywhere except the save and share buttons. */}
            <h3 className="address-plate font-semibold text-gray-900 text-sm leading-tight truncate group-hover:text-blue-600 transition-colors">
              {href ? (
                <Link
                  to={href}
                  className="block w-full truncate rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 after:absolute after:inset-0 after:content-['']"
                >
                  <span className="sr-only">View listing: </span>
                  {address}
                </Link>
              ) : (
                address
              )}
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              {city}
              {state && `, ${state}`}
            </p>
          </div>
        </div>

        {/* Stats */}
        <div className="flex items-center gap-4 text-gray-600">
          {beds > 0 && (
            <div className="flex items-center gap-1.5">
              <Bed className="h-4 w-4 text-gray-400" />
              <span className="text-sm font-medium">{beds}</span>
              <span className="text-xs text-gray-600">bd</span>
            </div>
          )}
          {baths > 0 && (
            <div className="flex items-center gap-1.5">
              <Bath className="h-4 w-4 text-gray-400" />
              <span className="text-sm font-medium">{baths}</span>
              <span className="text-xs text-gray-600">ba</span>
            </div>
          )}
          {sqft > 0 && (
            <div className="flex items-center gap-1.5">
              <Maximize className="h-4 w-4 text-gray-400" />
              <span className="text-sm font-medium">{formatNumber(sqft)}</span>
              <span className="text-xs text-gray-600">sqft</span>
            </div>
          )}
        </div>

        {/* View Details prompt */}
        <div className="mt-3 pt-3 border-t border-gray-100 flex items-center justify-between">
          {/* A cue only: the stretched link above is what the click lands on.
              aria-hidden, or a screen reader reads "View Details" as text that
              looks like a second control. */}
          {href ? (
            <span
              aria-hidden="true"
              className="text-xs text-gray-600 group-hover:text-blue-600 transition-colors flex items-center gap-1"
            >
              <Eye className="h-3.5 w-3.5" /> View Details
            </span>
          ) : (
            <span />
          )}
          {sqft > 0 && exactPrice && (
            <span className="text-xs text-gray-600">${Math.round(exactPrice / sqft)}/sqft</span>
          )}
        </div>
      </div>
    </div>
  );
}
