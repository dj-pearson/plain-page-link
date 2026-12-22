import { useState } from 'react';
import { ChevronLeft, ChevronRight, Star, MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TestimonialCard } from './TestimonialCard';
import { useSwipeGesture } from '@/hooks/useSwipeGesture';
import { hapticFeedback } from '@/lib/haptics';
import { cn } from '@/lib/utils';
import type { PublicTestimonial } from '@/types/testimonial';

interface TestimonialSectionProps {
  testimonials: PublicTestimonial[];
}

export function TestimonialSection({ testimonials }: TestimonialSectionProps) {
  const [currentIndex, setCurrentIndex] = useState(0);

  const safeTestimonials = testimonials ?? [];

  const sortedTestimonials = [...safeTestimonials].sort((a, b) => {
    // Featured first, then by sort_order, then by date
    if (a.is_featured && !b.is_featured) return -1;
    if (!a.is_featured && b.is_featured) return 1;
    // sort_order and date are nullable in the schema; treat a missing
    // sort_order as last and a missing date as epoch rather than producing NaN.
    const ao = a.sort_order ?? Number.MAX_SAFE_INTEGER;
    const bo = b.sort_order ?? Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    return new Date(b.date ?? 0).getTime() - new Date(a.date ?? 0).getTime();
  });

  const averageRating =
    safeTestimonials.length > 0
      ? safeTestimonials.reduce((sum, t) => sum + t.rating, 0) / safeTestimonials.length
      : 0;

  const goToPrevious = () => {
    hapticFeedback.selection();
    setCurrentIndex((prev) => (prev === 0 ? sortedTestimonials.length - 1 : prev - 1));
  };

  const goToNext = () => {
    hapticFeedback.selection();
    setCurrentIndex((prev) => (prev === sortedTestimonials.length - 1 ? 0 : prev + 1));
  };

  // Swipe gestures for mobile carousel
  const { containerRef: swipeRef } = useSwipeGesture({
    onSwipeLeft: goToNext,
    onSwipeRight: goToPrevious,
    threshold: 50,
  });

  // Nothing to render with no testimonials. Guard placed after all hooks so
  // they are always called in the same order (rules of hooks).
  if (sortedTestimonials.length === 0) {
    return null;
  }

  // Up to three at a time on desktop, never the same review twice (US-735).
  const visibleTestimonials = sortedTestimonials
    .slice(0, 3)
    .map((_, offset) => sortedTestimonials[(currentIndex + offset) % sortedTestimonials.length]);

  return (
    <section className="w-full max-w-6xl mx-auto px-4 py-12">
      {/* Header */}
      <div className="text-center mb-10">
        <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-primary/10 mb-4">
          <MessageCircle className="w-8 h-8 text-primary" />
        </div>
        <h2 className="text-3xl font-bold mb-3">What My Clients Say</h2>
        <div className="flex items-center justify-center gap-3 text-muted-foreground">
          <div className="flex items-center gap-1">
            <Star className="w-5 h-5 text-yellow-400 fill-yellow-400" />
            <span className="text-lg font-semibold text-foreground">
              {averageRating.toFixed(1)}
            </span>
          </div>
          <span>•</span>
          <span>
            {testimonials.length} {testimonials.length === 1 ? 'review' : 'reviews'}
          </span>
        </div>
      </div>

      {/* Desktop: Multiple cards with navigation */}
      <div className="hidden md:block">
        <div className="relative">
          {/* Navigation Buttons */}
          {sortedTestimonials.length > 3 && (
            <>
              <Button
                variant="outline"
                size="icon"
                className="absolute left-0 top-1/2 -translate-y-1/2 -translate-x-4 z-10 rounded-full bg-white shadow-lg"
                onClick={goToPrevious}
                aria-label="Previous testimonials"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                variant="outline"
                size="icon"
                className="absolute right-0 top-1/2 -translate-y-1/2 translate-x-4 z-10 rounded-full bg-white shadow-lg"
                onClick={goToNext}
                aria-label="Next testimonials"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </>
          )}

          {/* Cards Grid */}
          <div
            className={cn(
              'grid gap-6 mx-auto',
              visibleTestimonials.length === 1 && 'max-w-2xl',
              visibleTestimonials.length === 2 && 'max-w-4xl grid-cols-2',
              visibleTestimonials.length === 3 && 'grid-cols-3'
            )}
          >
            {visibleTestimonials.map((testimonial) => (
              <TestimonialCard
                key={testimonial.id}
                testimonial={testimonial}
                // A review on its own has room to be read in full.
                variant={visibleTestimonials.length === 1 ? 'default' : 'compact'}
              />
            ))}
          </div>
        </div>

        {/* Dots Indicator */}
        {sortedTestimonials.length > 3 && (
          <div className="flex justify-center gap-2 mt-6">
            {sortedTestimonials.map((_, index) => (
              <button
                key={index}
                onClick={() => setCurrentIndex(index)}
                className={`h-2 rounded-full transition-all ${
                  index === currentIndex ? 'w-8 bg-primary' : 'w-2 bg-gray-300 hover:bg-gray-400'
                }`}
                aria-label={`Go to testimonial ${index + 1}`}
              />
            ))}
          </div>
        )}
      </div>

      {/* Mobile: Single card with navigation and swipe support */}
      <div className="md:hidden">
        <div ref={swipeRef} className="relative select-none">
          <TestimonialCard testimonial={sortedTestimonials[currentIndex]} variant="default" />

          {/* Navigation Buttons */}
          {sortedTestimonials.length > 1 && (
            <div className="flex justify-center gap-4 mt-6">
              <Button
                variant="outline"
                size="icon"
                onClick={goToPrevious}
                aria-label="Previous testimonial"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                variant="outline"
                size="icon"
                onClick={goToNext}
                aria-label="Next testimonial"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          )}

          {/* Dots Indicator */}
          {sortedTestimonials.length > 1 && (
            <div className="flex justify-center gap-2 mt-4">
              {sortedTestimonials.map((_, index) => (
                <button
                  key={index}
                  onClick={() => setCurrentIndex(index)}
                  className={`h-2 rounded-full transition-all ${
                    index === currentIndex ? 'w-8 bg-primary' : 'w-2 bg-gray-300'
                  }`}
                  aria-label={`Go to testimonial ${index + 1}`}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
