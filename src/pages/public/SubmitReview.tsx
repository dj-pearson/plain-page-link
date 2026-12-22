import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Star, Send, CheckCircle, Home } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import LoadingSpinner from '@/components/LoadingSpinner';
import { logger } from '@/lib/logger';
import { useProfileLook } from '@/hooks/useProfileLook';
import { profileLook } from '@/lib/profileLook';
import { normalizeUsername } from '@/lib/username';
import { SEOHead } from '@/components/SEOHead';
import { callEdgeFunction, EdgeFunctionError } from '@/lib/edgeFunctions';
import { AvatarImage } from '@/components/profile/AvatarImage';

/**
 * The limits submit-review enforces (validateReviewData in
 * supabase/functions/_shared/validation.ts). Held here so the form stops the
 * visitor at the limit instead of letting them write 2,500 characters and then
 * refusing the lot.
 */
export const REVIEW_LIMITS = {
  name: 100,
  title: 100,
  propertyType: 100,
  review: 2000,
} as const;

interface ReviewProfile {
  id: string;
  full_name: string | null;
  avatar_url: string | null;
  bio: string | null;
  theme: string | null;
}

interface SubmitReviewResult {
  id: string;
  pendingApproval: boolean;
  notified: boolean;
}

/**
 * What to tell the visitor when the submission fails.
 *
 * A 4xx from submit-review is a sentence written for them: the field that is
 * too long, "Too many review submissions", "This agent is not accepting
 * reviews". Retrying cannot fix any of those, so the generic "please try
 * again" sent them round in a loop. A 5xx or a network failure is the case
 * where trying again is the right advice.
 */
export function reviewFailureMessage(error: unknown): string {
  if (error instanceof EdgeFunctionError && error.status >= 400 && error.status < 500) {
    return error.message;
  }
  return 'There was an error submitting your review. Please try again.';
}

export default function SubmitReview() {
  const { username } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [profile, setProfile] = useState<ReviewProfile | null>(null);
  const [loading, setLoading] = useState(true);
  // US-161: the agent's page, so it has the look their page has.
  useProfileLook(loading || profile ? profileLook(profile?.theme) : null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [rating, setRating] = useState(0);
  const [hoveredRating, setHoveredRating] = useState(0);
  const [formData, setFormData] = useState({
    client_name: '',
    client_title: '',
    review: '',
    property_type: '',
    transaction_type: 'buyer',
  });

  useEffect(() => {
    const fetchProfile = async () => {
      if (!username) return;

      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('id, full_name, avatar_url, bio, theme')
          .eq('username', normalizeUsername(username))
          .single();

        if (error) throw error;
        setProfile(data);
      } catch (error) {
        logger.error('Error fetching profile', error as Error);
        toast({
          title: 'Agent not found',
          description: 'The agent profile could not be found.',
          variant: 'destructive',
        });
      } finally {
        setLoading(false);
      }
    };

    if (username) {
      fetchProfile();
    }
  }, [username, toast]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;

    if (rating === 0) {
      toast({
        title: 'Rating required',
        description: 'Please select a star rating.',
        variant: 'destructive',
      });
      return;
    }

    setSubmitting(true);

    try {
      // Through the edge function, not a direct insert: it is what actually
      // notifies the agent (US-113), and since the anon INSERT policy was
      // dropped it is the only way in.
      //
      // callEdgeFunction, not supabase.functions.invoke (US-611). invoke()
      // posts to ${VITE_SUPABASE_URL}/functions/v1, which Kong sends to the
      // self-hosted edge runtime that has no functions deployed and answers
      // every name with a 500 (docs/deploy/edge-functions.md). The functions
      // are served at VITE_FUNCTIONS_URL, so every review sent the old way
      // failed — and the error said "please try again".
      await callEdgeFunction<SubmitReviewResult>('submit-review', {
        body: {
          user_id: profile.id,
          client_name: formData.client_name,
          client_title: formData.client_title || null,
          rating,
          review: formData.review,
          property_type: formData.property_type || null,
          transaction_type: formData.transaction_type,
        },
        auth: false,
      });

      setSubmitted(true);
      toast({
        title: 'Review submitted!',
        description: `Thank you for sharing your experience with ${profile.full_name}!`,
      });
    } catch (error) {
      logger.error('Error submitting review', error as Error);
      toast({
        title: 'Submission failed',
        description: reviewFailureMessage(error),
        variant: 'destructive',
      });
    } finally {
      setSubmitting(false);
    }
  };

  // The page had no head of its own, so it kept index.html's — which is the
  // prerendered homepage: the homepage's title, description and canonical,
  // under /<agent>/review (US-262). It is a form, not a page anyone searches
  // for, so it is noindex; "follow" keeps the link back to the agent's profile
  // worth something. public/_headers sends the same as X-Robots-Tag, which is
  // what a crawler that never runs this bundle actually sees.
  const agentName: string | undefined = profile?.full_name || undefined;
  const seo = (
    <SEOHead
      title={agentName ? `Leave a review for ${agentName} | AgentBio` : 'Leave a review | AgentBio'}
      description={
        agentName
          ? `Worked with ${agentName}? Share your experience in a short review.`
          : 'Share your experience working with this agent in a short review.'
      }
      noindex
    />
  );

  if (loading) {
    return (
      <div className="min-h-screen page-wash flex items-center justify-center">
        {seo}
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="min-h-screen page-wash flex items-center justify-center p-4">
        {seo}
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <CardTitle className="text-2xl">Agent Not Found</CardTitle>
            <CardDescription>
              The agent profile you&apos;re looking for doesn&apos;t exist.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={() => navigate('/')} className="w-full">
              <Home className="mr-2 h-4 w-4" />
              Go to Homepage
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (submitted) {
    return (
      <div className="min-h-screen page-wash flex items-center justify-center p-4">
        {seo}
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="flex justify-center mb-4">
              <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center">
                <CheckCircle className="w-10 h-10 text-green-600" />
              </div>
            </div>
            <CardTitle className="text-2xl">Thank You!</CardTitle>
            <CardDescription className="text-base mt-2">
              Your review has been sent to {profile.full_name}. They review each one before it
              appears on their profile, so it may not show up right away.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={() => navigate(`/${username}`)} className="w-full" variant="outline">
              View {profile.full_name}&apos;s Profile
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen page-wash py-12 px-4">
      {seo}
      <div className="max-w-2xl mx-auto">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-4 mb-4">
              {profile.avatar_url && (
                <AvatarImage
                  url={profile.avatar_url}
                  alt={profile.full_name ?? ''}
                  className="w-16 h-16 rounded-full object-cover"
                />
              )}
              <div>
                <CardTitle className="text-2xl">Share Your Experience</CardTitle>
                <CardDescription className="text-base">
                  Leave a review for {profile.full_name}
                </CardDescription>
              </div>
            </div>
            {profile.bio && (
              <p className="text-sm text-muted-foreground italic">&quot;{profile.bio}&quot;</p>
            )}
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-6">
              {/* Rating */}
              <div>
                <Label className="text-base font-semibold mb-3 block">
                  How would you rate your experience? *
                </Label>
                <div className="flex gap-2">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setRating(star)}
                      onMouseEnter={() => setHoveredRating(star)}
                      onMouseLeave={() => setHoveredRating(0)}
                      className="transition-transform hover:scale-110"
                      aria-label={`${star} ${star === 1 ? 'star' : 'stars'}`}
                      aria-pressed={rating === star}
                    >
                      <Star
                        className={`w-10 h-10 ${
                          star <= (hoveredRating || rating)
                            ? 'fill-yellow-400 text-yellow-400'
                            : 'text-gray-300'
                        }`}
                      />
                    </button>
                  ))}
                </div>
                <p className="text-sm text-muted-foreground mt-2">
                  {rating > 0 && (
                    <span className="text-blue-600 font-medium">
                      {rating === 5
                        ? 'Excellent!'
                        : rating === 4
                          ? 'Great!'
                          : rating === 3
                            ? 'Good'
                            : rating === 2
                              ? 'Fair'
                              : 'Poor'}
                    </span>
                  )}
                </p>
              </div>

              {/* Name */}
              <div>
                <Label htmlFor="client_name">Your Name *</Label>
                <Input
                  id="client_name"
                  value={formData.client_name}
                  onChange={(e) => setFormData({ ...formData, client_name: e.target.value })}
                  placeholder="John Doe"
                  maxLength={REVIEW_LIMITS.name}
                  required
                />
              </div>

              {/* Title/Occupation (optional) */}
              <div>
                <Label htmlFor="client_title">Title/Occupation (Optional)</Label>
                <Input
                  id="client_title"
                  value={formData.client_title}
                  onChange={(e) => setFormData({ ...formData, client_title: e.target.value })}
                  placeholder="e.g., First-time Homebuyer, Real Estate Investor"
                  maxLength={REVIEW_LIMITS.title}
                />
              </div>

              {/* Transaction Type */}
              <div>
                <Label htmlFor="transaction_type">Transaction Type</Label>
                <select
                  id="transaction_type"
                  value={formData.transaction_type}
                  onChange={(e) => setFormData({ ...formData, transaction_type: e.target.value })}
                  className="w-full px-3 py-2 border border-input bg-background rounded-md focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="buyer">Buyer</option>
                  <option value="seller">Seller</option>
                  <option value="both">Both (Buyer & Seller)</option>
                </select>
              </div>

              {/* Property Type (optional) */}
              <div>
                <Label htmlFor="property_type">Property Type (Optional)</Label>
                <Input
                  id="property_type"
                  value={formData.property_type}
                  onChange={(e) => setFormData({ ...formData, property_type: e.target.value })}
                  placeholder="e.g., Single Family Home, Condo, Townhouse"
                  maxLength={REVIEW_LIMITS.propertyType}
                />
              </div>

              {/* Review */}
              <div>
                <Label htmlFor="review">Your Review *</Label>
                <Textarea
                  id="review"
                  value={formData.review}
                  onChange={(e) => setFormData({ ...formData, review: e.target.value })}
                  placeholder="Share your experience working with this agent..."
                  rows={6}
                  maxLength={REVIEW_LIMITS.review}
                  aria-describedby="review-help review-count"
                  required
                  className="resize-none"
                />
                <div className="mt-1 flex justify-between gap-4 text-xs text-muted-foreground">
                  <p id="review-help">
                    Please be specific about what made your experience positive.
                  </p>
                  <p id="review-count" className="shrink-0 tabular-nums">
                    {formData.review.length.toLocaleString()} /{' '}
                    {REVIEW_LIMITS.review.toLocaleString()}
                  </p>
                </div>
              </div>

              {/* Submit Button */}
              <Button
                type="submit"
                disabled={submitting || rating === 0}
                className="w-full"
                size="lg"
              >
                {submitting ? (
                  <>
                    <LoadingSpinner size="sm" className="mr-2" />
                    Submitting...
                  </>
                ) : (
                  <>
                    <Send className="mr-2 h-4 w-4" />
                    Submit Review
                  </>
                )}
              </Button>

              <p className="text-xs text-center text-muted-foreground">
                By submitting this review, you agree that it may be displayed publicly on{' '}
                {profile.full_name}&apos;s profile page.
              </p>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
