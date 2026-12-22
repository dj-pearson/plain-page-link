import { lazy, useState } from 'react';
import {
  Plus,
  Star,
  Edit,
  Trash2,
  Quote,
  Share2,
  AlertCircle,
  RefreshCw,
  Eye,
  EyeOff,
} from 'lucide-react';
import type { EditTestimonialFormData } from '@/components/modals/EditTestimonialModal';
import type { TestimonialFormData } from '@/components/modals/AddTestimonialModal';
import { useToast } from '@/hooks/use-toast';
import { useTestimonials, type Testimonial } from '@/hooks/useTestimonials';
import { useSubscriptionLimits } from '@/hooks/useSubscriptionLimits';
import { PlanLimitNotice } from '@/components/PlanLimitNotice';
import { LazyModal } from '@/components/profile/LazyModal';
import { useMountOnFirstOpen } from '@/hooks/useMountOnFirstOpen';
import { useProfile } from '@/hooks/useProfile';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useAuthStore } from '@/stores/useAuthStore';
import { logger } from '@/lib/logger';
import { todayCalendarDate } from '@/lib/localDate';
import { Card, CardContent } from '@/components/ui/card';

/*
 * The add, edit, request and upgrade dialogs load when they are first opened,
 * not with the page (US-431, the US-412 pattern). The add form put
 * react-hook-form and zod (form-vendor, 23 KB gzip) on the route of an agent
 * who came to read or publish reviews. Hovering or focusing Add Testimonial
 * warms its chunk.
 */
const loadAddTestimonialModal = () => import('@/components/modals/AddTestimonialModal');
const AddTestimonialModal = lazy(() =>
  loadAddTestimonialModal().then((m) => ({ default: m.AddTestimonialModal }))
);
const EditTestimonialModal = lazy(() =>
  import('@/components/modals/EditTestimonialModal').then((m) => ({
    default: m.EditTestimonialModal,
  }))
);
const RequestTestimonialModal = lazy(() =>
  import('@/components/testimonials/RequestTestimonialModal').then((m) => ({
    default: m.RequestTestimonialModal,
  }))
);
const UpgradeModal = lazy(() =>
  import('@/components/UpgradeModal').then((m) => ({ default: m.UpgradeModal }))
);

/** Photo checks and shrinking come with the forms, not with the page. */
const loadPhotoTools = () => import('@/lib/testimonialPhoto');

/** A failed prefetch is retried by the click that needs the chunk. */
const preloadAddTestimonial = () => void loadAddTestimonialModal().catch(() => undefined);

export default function Testimonials() {
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingTestimonial, setEditingTestimonial] = useState<Testimonial | null>(null);
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const [showRequestModal, setShowRequestModal] = useState(false);
  const addModal = useMountOnFirstOpen(isAddModalOpen);
  const upgradeModal = useMountOnFirstOpen(showUpgradeModal);
  const requestModal = useMountOnFirstOpen(showRequestModal);
  const [savingEdit, setSavingEdit] = useState(false);
  const userId = useAuthStore((s) => s.user?.id);
  const { toast } = useToast();
  const {
    testimonials,
    isError,
    error,
    refetch,
    addTestimonial,
    updateTestimonial,
    deleteTestimonial,
    setTestimonialPublished,
  } = useTestimonials();
  const { subscription, canAdd } = useSubscriptionLimits();
  const { profile } = useProfile();

  const handleAddClick = () => {
    if (!canAdd('testimonials')) {
      setShowUpgradeModal(true);
      return;
    }
    setIsAddModalOpen(true);
  };

  // A failure is thrown on to the form, which stays open with what was typed.
  const handleAddTestimonial = async (data: TestimonialFormData) => {
    const photo = await storePhoto(data.clientPhoto);
    try {
      // The form is camelCase (clientName/propertyType/featured); the table is
      // not. Passing the form object straight through sent PostgREST columns
      // that do not exist and omitted client_name, which is NOT NULL — so
      // adding a testimonial from the dashboard always failed.
      await addTestimonial.mutateAsync({
        client_name: data.clientName,
        review: data.review,
        rating: data.rating,
        property_type: data.propertyType,
        is_featured: data.featured,
        client_title: null,
        client_photo: photo,
        listing_id: null,
        transaction_type: null,
        sort_order: null,
        date: todayCalendarDate(),
        is_published: true,
      });
    } catch (error) {
      await dropPhoto(photo);
      throw error;
    }
    toast({
      title: 'Testimonial added!',
      description: 'Client review has been added successfully.',
    });
    setIsAddModalOpen(false);
  };

  /** The address of the photo to save: a new file is stored first (US-721). */
  const storePhoto = async (photo: File | string | null | undefined): Promise<string | null> => {
    if (!(photo instanceof File)) return photo ?? null;
    try {
      if (!userId) throw new Error('User not authenticated');
      return await (await loadPhotoTools()).uploadTestimonialPhoto(userId, photo);
    } catch (error) {
      logger.error('Failed to store a testimonial photo', error as Error);
      toast({
        title: 'The photo could not be uploaded',
        description: 'Nothing was saved. Try again, or remove the photo and save without it.',
        variant: 'destructive',
      });
      throw error;
    }
  };

  const dropPhoto = async (url: string | null) => {
    if (!userId || !url) return;
    try {
      await (await loadPhotoTools()).removeTestimonialPhoto(userId, url);
    } catch (error) {
      logger.warn('Could not load the photo tools', { error });
    }
  };

  const handleDeleteTestimonial = async (testimonial: Testimonial) => {
    if (!confirm('Are you sure you want to delete this testimonial?')) return;

    try {
      await deleteTestimonial.mutateAsync(testimonial.id);
      toast({
        title: 'Testimonial deleted',
        description: 'Client review has been removed.',
      });
      await dropPhoto(testimonial.client_photo);
    } catch (error) {
      toast({
        title: 'Error',
        description: 'Failed to delete testimonial.',
        variant: 'destructive',
      });
    }
  };

  const handleEditTestimonial = async (data: EditTestimonialFormData) => {
    if (!editingTestimonial) return;
    const before = editingTestimonial.client_photo;

    setSavingEdit(true);
    let photo = before;
    try {
      photo = await storePhoto(data.client_photo);
      await updateTestimonial.mutateAsync({
        id: editingTestimonial.id,
        client_name: data.client_name,
        client_title: data.client_title,
        client_photo: photo,
        rating: data.rating,
        review: data.review,
        property_type: data.property_type,
        transaction_type: data.transaction_type,
        is_featured: data.is_featured,
        updated_at: new Date().toISOString(),
      });

      setEditingTestimonial(null);
      if (photo !== before) await dropPhoto(before);
    } catch (error) {
      // The upload and the mutation each tell the agent themselves.
      logger.error('Failed to update testimonial', error as Error);
      if (photo !== before) await dropPhoto(photo);
    } finally {
      setSavingEdit(false);
    }
  };

  const averageRating =
    testimonials.length > 0
      ? (testimonials.reduce((sum, t) => sum + t.rating, 0) / testimonials.length).toFixed(1)
      : '0.0';

  const renderStars = (rating: number) => {
    return (
      <div className="flex gap-1">
        {[...Array(5)].map((_, i) => (
          <Star
            key={i}
            className={`h-4 w-4 ${
              i < rating ? 'fill-yellow-400 text-yellow-400' : 'text-gray-300'
            }`}
          />
        ))}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-foreground">Testimonials</h1>
          <p className="text-muted-foreground mt-1">Showcase client reviews and success stories</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setShowRequestModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 bg-secondary text-secondary-foreground rounded-lg hover:bg-secondary/80 transition-colors font-medium border border-border"
          >
            <Share2 className="h-4 w-4" />
            Request Testimonial
          </button>
          <button
            onClick={handleAddClick}
            onPointerEnter={preloadAddTestimonial}
            onFocus={preloadAddTestimonial}
            className="inline-flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors font-medium"
          >
            <Plus className="h-4 w-4" />
            Add Testimonial
          </button>
        </div>
      </div>

      {/* Limit Banner */}
      <PlanLimitNotice limitKey="testimonials" />

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-card border border-border rounded-lg p-4">
          <div className="text-2xl font-bold text-foreground">{testimonials.length}</div>
          <div className="text-sm text-muted-foreground">Total Reviews</div>
        </div>
        <div className="bg-card border border-border rounded-lg p-4">
          <div className="flex items-center gap-2">
            <div className="text-2xl font-bold text-foreground">{averageRating}</div>
            <div className="flex">{renderStars(Math.round(parseFloat(averageRating)))}</div>
          </div>
          <div className="text-sm text-muted-foreground">Average Rating</div>
        </div>
      </div>

      {/* Error State */}
      {isError && (
        <Card>
          <CardContent className="p-6 sm:p-8 text-center">
            <div className="inline-flex items-center justify-center w-14 h-14 sm:w-16 sm:h-16 bg-red-100 rounded-full mb-3 sm:mb-4">
              <AlertCircle className="h-7 w-7 sm:h-8 sm:w-8 text-red-600" />
            </div>
            <h3 className="text-base sm:text-lg font-semibold text-foreground mb-1 sm:mb-2">
              Failed to load testimonials
            </h3>
            <p className="text-sm sm:text-base text-muted-foreground mb-4 max-w-sm mx-auto">
              {error instanceof Error
                ? error.message
                : 'An unexpected error occurred. Please try again.'}
            </p>
            <Button onClick={() => refetch()} variant="outline" className="gap-2">
              <RefreshCw className="h-4 w-4" />
              Try Again
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Testimonials Grid */}
      {!isError && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {testimonials.map((testimonial) => (
            <div
              key={testimonial.id}
              className="bg-card border border-border rounded-lg p-6 hover:shadow-lg transition-shadow relative"
            >
              {/* Quote Icon + pending marker */}
              <div className="mb-4 flex items-start justify-between gap-3">
                <Quote className="h-8 w-8 text-primary opacity-20" />
                {!testimonial.is_published && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                    <EyeOff className="h-3 w-3" />
                    Pending review
                  </span>
                )}
              </div>

              {/* Review */}
              <p className="text-foreground mb-6 leading-relaxed">
                &quot;{testimonial.review}&quot;
              </p>

              {/* Rating */}
              <div className="mb-4">{renderStars(testimonial.rating)}</div>

              {/* Client Info */}
              <div className="flex items-center justify-between pt-4 border-t border-border">
                <div className="flex items-center gap-3">
                  <Avatar className="w-12 h-12">
                    <AvatarImage src={testimonial.client_photo ?? undefined} alt="" />
                    <AvatarFallback className="bg-primary/10 text-primary font-semibold">
                      {testimonial.client_name
                        .split(' ')
                        .map((n) => n[0])
                        .join('')}
                    </AvatarFallback>
                  </Avatar>
                  <div>
                    <div className="font-medium text-foreground">{testimonial.client_name}</div>
                    <div className="text-sm text-muted-foreground">
                      {testimonial.property_type || 'Client'}
                    </div>
                  </div>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-1">
                  <button
                    onClick={() =>
                      setTestimonialPublished.mutate({
                        id: testimonial.id,
                        isPublished: !testimonial.is_published,
                      })
                    }
                    disabled={setTestimonialPublished.isPending}
                    title={
                      testimonial.is_published
                        ? 'Hide from your public profile'
                        : 'Publish to your public profile'
                    }
                    aria-label={
                      testimonial.is_published ? 'Hide testimonial' : 'Publish testimonial'
                    }
                    className="p-2 hover:bg-accent rounded-lg transition-colors disabled:opacity-50"
                  >
                    {testimonial.is_published ? (
                      <Eye className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <EyeOff className="h-4 w-4 text-amber-600" />
                    )}
                  </button>
                  <button
                    onClick={() => setEditingTestimonial(testimonial)}
                    aria-label="Edit testimonial"
                    className="p-2 hover:bg-accent rounded-lg transition-colors"
                  >
                    <Edit className="h-4 w-4 text-muted-foreground" />
                  </button>
                  <button
                    onClick={() => handleDeleteTestimonial(testimonial)}
                    aria-label="Delete testimonial"
                    className="p-2 hover:bg-red-50 rounded-lg transition-colors"
                  >
                    <Trash2 className="h-4 w-4 text-red-500" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Empty State */}
      {!isError && testimonials.length === 0 && (
        <div className="text-center py-12">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-accent rounded-full mb-4">
            <Star className="h-8 w-8 text-muted-foreground" />
          </div>
          <h3 className="text-lg font-semibold text-foreground mb-2">No testimonials yet</h3>
          <p className="text-muted-foreground mb-6">
            Start building social proof by adding client reviews
          </p>
          <button
            type="button"
            onClick={handleAddClick}
            onPointerEnter={preloadAddTestimonial}
            onFocus={preloadAddTestimonial}
            className="inline-flex items-center gap-2 px-6 py-3 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors font-medium"
          >
            <Plus className="h-5 w-5" />
            Add Your First Testimonial
          </button>
        </div>
      )}

      {/* Help Text */}
      <div className="bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-900 rounded-lg p-4">
        <p className="text-sm text-blue-800 dark:text-blue-200">
          <span role="img" aria-label="Tip">
            💡
          </span>{' '}
          <strong>Tip:</strong> Featured testimonials will be prominently displayed on your public
          profile. Ask satisfied clients for reviews after successful transactions!
        </p>
      </div>

      {addModal.mounted && (
        <LazyModal
          onClose={() => {
            setIsAddModalOpen(false);
            addModal.unmount();
          }}
        >
          <AddTestimonialModal
            open={isAddModalOpen}
            onOpenChange={setIsAddModalOpen}
            onSave={handleAddTestimonial}
          />
        </LazyModal>
      )}

      {editingTestimonial && (
        <LazyModal onClose={() => setEditingTestimonial(null)}>
          <EditTestimonialModal
            // Keyed so a different testimonial mounts a fresh form; the modal no
            // longer resets its state from initialData (US-257).
            key={editingTestimonial.id}
            isOpen={!!editingTestimonial}
            onClose={() => setEditingTestimonial(null)}
            onSubmit={handleEditTestimonial}
            saving={savingEdit}
            initialData={{
              client_name: editingTestimonial.client_name,
              review: editingTestimonial.review,
              rating: editingTestimonial.rating,
              client_title: editingTestimonial.client_title ?? undefined,
              property_type: editingTestimonial.property_type ?? undefined,
              transaction_type: editingTestimonial.transaction_type ?? undefined,
              is_featured: editingTestimonial.is_featured ?? false,
              client_photo: editingTestimonial.client_photo,
            }}
          />
        </LazyModal>
      )}

      {upgradeModal.mounted && (
        <LazyModal
          onClose={() => {
            setShowUpgradeModal(false);
            upgradeModal.unmount();
          }}
        >
          <UpgradeModal
            open={showUpgradeModal}
            onOpenChange={setShowUpgradeModal}
            feature="testimonials"
            currentPlan={subscription?.plan_name || 'Free'}
            requiredPlan="Starter"
          />
        </LazyModal>
      )}

      {profile && requestModal.mounted && (
        <LazyModal
          onClose={() => {
            setShowRequestModal(false);
            requestModal.unmount();
          }}
        >
          <RequestTestimonialModal
            open={showRequestModal}
            onOpenChange={setShowRequestModal}
            username={profile.username || ''}
            agentName={profile.full_name || ''}
          />
        </LazyModal>
      )}
    </div>
  );
}
