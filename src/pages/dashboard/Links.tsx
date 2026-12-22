import React, { lazy, useState, useMemo, useCallback } from 'react';
import {
  Plus,
  Edit,
  Trash2,
  ExternalLink,
  Instagram,
  Facebook,
  Home,
  Calendar,
  Link as LinkIcon,
  Linkedin,
  Music,
  Youtube,
  MapPin,
  Globe,
  Mail,
  Phone,
  MessageCircle,
  FileText,
  Star,
  Video,
  Calculator,
  Map,
  BarChart3,
  Search,
  DoorOpen,
  Newspaper,
  Eye,
  ArrowUp,
  ArrowDown,
  MousePointerClick,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import type { LinkFormData } from '@/components/modals/AddLinkModal';
import { LazyModal } from '@/components/profile/LazyModal';
import { useMountOnFirstOpen } from '@/hooks/useMountOnFirstOpen';
import { useToast } from '@/hooks/use-toast';
import { useLinks, type Link } from '@/hooks/useLinks';
import { useSoftDelete } from '@/hooks/useSoftDelete';
import { useSubscriptionLimits } from '@/hooks/useSubscriptionLimits';
import { PlanLimitNotice } from '@/components/PlanLimitNotice';
import { byPosition, moveAndRenumber } from '@/lib/linkOrder';
import { sanitizeUrl } from '@/utils/sanitizeUrl';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

/*
 * The add, edit and upgrade dialogs load when they are first opened, not with
 * the page (US-431, the US-412 pattern). The add and edit forms put
 * react-hook-form and zod (form-vendor, 23 KB gzip) on the route of an agent
 * who came to reorder or toggle links. Hovering or focusing Add Link warms the
 * add form; hovering or focusing a row's edit button warms the edit form.
 */
const loadAddLinkModal = () => import('@/components/modals/AddLinkModal');
const loadEditLinkModal = () => import('@/components/modals/EditLinkModal');
const AddLinkModal = lazy(() => loadAddLinkModal().then((m) => ({ default: m.AddLinkModal })));
const EditLinkModal = lazy(() => loadEditLinkModal().then((m) => ({ default: m.EditLinkModal })));
const UpgradeModal = lazy(() =>
  import('@/components/UpgradeModal').then((m) => ({ default: m.UpgradeModal }))
);

/** A failed prefetch is retried by the click that needs the chunk. */
const preloadAddLink = () => void loadAddLinkModal().catch(() => undefined);
const preloadEditLink = () => void loadEditLinkModal().catch(() => undefined);

const getIconComponent = (iconName: string) => {
  const iconMap: Record<string, React.ComponentType<{ className?: string }>> = {
    calendar: Calendar,
    instagram: Instagram,
    facebook: Facebook,
    zillow: Home,
    link: LinkIcon,
    linkedin: Linkedin,
    tiktok: Music,
    youtube: Youtube,
    realtor: MapPin,
    website: Globe,
    email: Mail,
    phone: Phone,
    whatsapp: MessageCircle,
    document: FileText,
    star: Star,
    video: Video,
    calculator: Calculator,
    map: Map,
    chart: BarChart3,
    search: Search,
    openhouse: DoorOpen,
    newsletter: Newspaper,
  };
  return iconMap[iconName] || LinkIcon;
};

export default function Links() {
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingLink, setEditingLink] = useState<Link | null>(null);
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const addModal = useMountOnFirstOpen(isAddModalOpen);
  const editModal = useMountOnFirstOpen(isEditModalOpen);
  const upgradeModal = useMountOnFirstOpen(showUpgradeModal);
  const { toast } = useToast();
  const {
    links,
    isLoading,
    isError,
    error,
    refetch,
    addLink,
    updateLink,
    deleteLink,
    toggleActive,
  } = useLinks();
  const { subscription, canAdd } = useSubscriptionLimits();

  // Set up soft delete with undo
  const { softDelete, isPendingDeletion } = useSoftDelete<Link>({
    onDelete: async (id: string) => {
      await deleteLink.mutateAsync(id);
    },
    deleteDelay: 10000,
    resourceName: 'link',
    undoMessage: (link) => `"${link.title}" will be deleted in 10 seconds. Click Undo to cancel.`,
  });

  // Filter out pending deletions from display, and list by position whatever
  // order the cached array is in (US-252: Overview once sorted it in place).
  const visibleLinks = useMemo(
    () => byPosition(links.filter((link) => !isPendingDeletion(link.id))),
    [links, isPendingDeletion]
  );

  const activeCount = useMemo(() => visibleLinks.filter((l) => l.is_active).length, [visibleLinks]);

  const totalClicks = useMemo(
    () => visibleLinks.reduce((sum, l) => sum + l.click_count, 0),
    [visibleLinks]
  );

  const handleAddClick = () => {
    if (!canAdd('links')) {
      setShowUpgradeModal(true);
      return;
    }
    setIsAddModalOpen(true);
  };

  const handleAddLink = async (data: LinkFormData) => {
    try {
      await addLink.mutateAsync(data);
      toast({
        title: 'Link added!',
        description: 'Your custom link has been created successfully.',
      });
    } catch (error) {
      toast({
        title: 'Error',
        description: 'Failed to add link. Please try again.',
        variant: 'destructive',
      });
    }
  };

  const handleEditLink = (link: Link) => {
    setEditingLink(link);
    setIsEditModalOpen(true);
  };

  const handleUpdateLink = async (id: string, data: Partial<Link>) => {
    try {
      await updateLink.mutateAsync({ id, ...data });
      toast({
        title: 'Link updated!',
        description: 'Your link has been updated successfully.',
      });
    } catch (error) {
      toast({
        title: 'Error',
        description: 'Failed to update link. Please try again.',
        variant: 'destructive',
      });
    }
  };

  const handleToggleActive = useCallback(
    async (link: Link) => {
      try {
        await toggleActive.mutateAsync({ id: link.id, is_active: !link.is_active });
        toast({
          title: link.is_active ? 'Link hidden' : 'Link visible',
          description: link.is_active
            ? `"${link.title}" is now hidden from your profile.`
            : `"${link.title}" is now visible on your profile.`,
        });
      } catch (error) {
        toast({
          title: 'Error',
          description: 'Failed to update link visibility.',
          variant: 'destructive',
        });
      }
    },
    [toggleActive, toast]
  );

  const handleMoveLink = useCallback(
    async (link: Link, direction: 'up' | 'down') => {
      const currentIndex = visibleLinks.findIndex((l) => l.id === link.id);
      const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;

      if (targetIndex < 0 || targetIndex >= visibleLinks.length) return;

      const targetLink = visibleLinks[targetIndex];

      try {
        // Renumber the whole list densely rather than swap two stored
        // positions: a swap of equal positions did nothing, and one failed
        // half left a duplicate (US-247). All links, not only the visible
        // ones, so a link awaiting undo-able deletion keeps a slot of its own.
        await Promise.all(
          moveAndRenumber(links, link.id, targetLink.id).map((write) =>
            updateLink.mutateAsync(write)
          )
        );
      } catch (error) {
        toast({
          title: 'Error',
          description: 'Failed to reorder links.',
          variant: 'destructive',
        });
      }
    },
    [visibleLinks, links, updateLink, toast]
  );

  const handleDeleteClick = (link: Link) => {
    softDelete(link);
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground">Custom Links</h1>
          <p className="text-sm sm:text-base text-muted-foreground mt-0.5 sm:mt-1">
            Add links to your profile for visitors to find you everywhere
          </p>
        </div>
        <button
          onClick={handleAddClick}
          onPointerEnter={preloadAddLink}
          onFocus={preloadAddLink}
          className="inline-flex items-center gap-2 px-4 py-2.5 sm:py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 active:scale-95 transition-all font-medium min-h-[44px] w-full sm:w-auto justify-center shadow-sm"
        >
          <Plus className="h-4 w-4 sm:h-5 sm:w-5" />
          <span className="text-sm sm:text-base">Add Link</span>
        </button>
      </div>

      {/* Limit Banner */}
      <PlanLimitNotice limitKey="links" />

      {/* Stats */}
      <div className="grid grid-cols-3 gap-2 sm:gap-4">
        <div className="bg-card border border-border rounded-lg p-3 sm:p-4 hover:shadow-md transition-shadow">
          <div className="flex items-center gap-2 mb-1">
            <LinkIcon className="h-4 w-4 text-muted-foreground hidden sm:block" />
            <div className="text-xl sm:text-2xl font-bold text-foreground">
              {visibleLinks.length}
            </div>
          </div>
          <div className="text-xs sm:text-sm text-muted-foreground">Total Links</div>
        </div>
        <div className="bg-card border border-border rounded-lg p-3 sm:p-4 hover:shadow-md transition-shadow">
          <div className="flex items-center gap-2 mb-1">
            <Eye className="h-4 w-4 text-green-600 hidden sm:block" />
            <div className="text-xl sm:text-2xl font-bold text-green-600">{activeCount}</div>
          </div>
          <div className="text-xs sm:text-sm text-muted-foreground">Active</div>
        </div>
        <div className="bg-card border border-border rounded-lg p-3 sm:p-4 hover:shadow-md transition-shadow">
          <div className="flex items-center gap-2 mb-1">
            <MousePointerClick className="h-4 w-4 text-primary hidden sm:block" />
            <div className="text-xl sm:text-2xl font-bold text-primary">{totalClicks}</div>
          </div>
          <div className="text-xs sm:text-sm text-muted-foreground">Total Clicks</div>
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
              Failed to load links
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

      {/* Links List */}
      {!isError && (
        <div className="bg-card border border-border rounded-lg divide-y divide-border">
          {isLoading ? (
            <div className="p-6 sm:p-8 text-center text-muted-foreground text-sm sm:text-base">
              Loading links...
            </div>
          ) : visibleLinks.length === 0 ? (
            <div className="p-8 sm:p-12 text-center">
              <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-primary/10 flex items-center justify-center">
                <LinkIcon className="h-8 w-8 text-primary/60" />
              </div>
              <h3 className="text-lg font-semibold text-foreground mb-1">No links yet</h3>
              <p className="text-sm text-muted-foreground mb-4 max-w-sm mx-auto">
                Add links to your social profiles, Zillow page, scheduling tool, and more so
                visitors can find you everywhere.
              </p>
              <button
                onClick={handleAddClick}
                onPointerEnter={preloadAddLink}
                onFocus={preloadAddLink}
                className="inline-flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 active:scale-95 transition-all font-medium text-sm"
              >
                <Plus className="h-4 w-4" />
                Add Your First Link
              </button>
            </div>
          ) : (
            visibleLinks.map((link, index) => {
              const IconComponent = getIconComponent(link.icon);
              return (
                <div
                  key={link.id}
                  className={`p-3 sm:p-4 flex items-center gap-2 sm:gap-3 hover:bg-accent/50 transition-colors ${
                    !link.is_active ? 'opacity-60' : ''
                  }`}
                >
                  {/* Reorder buttons */}
                  <div className="flex flex-col gap-0.5 flex-shrink-0">
                    <button
                      onClick={() => handleMoveLink(link, 'up')}
                      disabled={index === 0}
                      className="p-1 hover:bg-accent rounded disabled:opacity-20 disabled:cursor-not-allowed transition-opacity"
                      aria-label="Move up"
                    >
                      <ArrowUp className="h-3.5 w-3.5 text-muted-foreground" />
                    </button>
                    <button
                      onClick={() => handleMoveLink(link, 'down')}
                      disabled={index === visibleLinks.length - 1}
                      className="p-1 hover:bg-accent rounded disabled:opacity-20 disabled:cursor-not-allowed transition-opacity"
                      aria-label="Move down"
                    >
                      <ArrowDown className="h-3.5 w-3.5 text-muted-foreground" />
                    </button>
                  </div>

                  {/* Icon */}
                  <div className="w-10 h-10 sm:w-11 sm:h-11 flex items-center justify-center bg-accent rounded-lg flex-shrink-0">
                    <IconComponent className="h-5 w-5 sm:h-5 sm:w-5 text-foreground" />
                  </div>

                  {/* Content */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 sm:gap-2 mb-0.5 flex-wrap">
                      <h3 className="font-medium text-sm sm:text-base text-foreground truncate">
                        {link.title}
                      </h3>
                    </div>
                    <a
                      href={sanitizeUrl(link.url) || undefined}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs sm:text-sm text-muted-foreground hover:text-primary flex items-center gap-1 truncate"
                    >
                      <span className="truncate">{link.url}</span>
                      <ExternalLink className="h-3 w-3 flex-shrink-0" />
                    </a>
                    {/* Stats on mobile */}
                    <div className="sm:hidden mt-1 text-xs text-muted-foreground">
                      <span className="font-semibold text-foreground">{link.click_count}</span>{' '}
                      clicks
                    </div>
                  </div>

                  {/* Stats - Desktop */}
                  <div className="text-right hidden sm:block flex-shrink-0 min-w-[60px]">
                    <div className="text-lg font-semibold text-foreground">{link.click_count}</div>
                    <div className="text-xs text-muted-foreground">clicks</div>
                  </div>

                  {/* Active Toggle */}
                  <div
                    className="flex-shrink-0"
                    title={link.is_active ? 'Visible on profile' : 'Hidden from profile'}
                  >
                    <Switch
                      checked={link.is_active}
                      onCheckedChange={() => handleToggleActive(link)}
                      aria-label={link.is_active ? 'Hide link' : 'Show link'}
                    />
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-0.5 flex-shrink-0">
                    <button
                      onClick={() => handleEditLink(link)}
                      onPointerEnter={preloadEditLink}
                      onFocus={preloadEditLink}
                      className="p-2 hover:bg-accent rounded-lg transition-all min-w-[44px] min-h-[44px] flex items-center justify-center"
                      aria-label="Edit link"
                    >
                      <Edit className="h-4 w-4 text-muted-foreground" />
                    </button>
                    <button
                      onClick={() => handleDeleteClick(link)}
                      className="p-2 hover:bg-red-50 rounded-lg transition-all min-w-[44px] min-h-[44px] flex items-center justify-center"
                      aria-label="Delete link"
                    >
                      <Trash2 className="h-4 w-4 text-red-500" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Help Text */}
      {!isError && visibleLinks.length > 0 && (
        <div className="bg-brand-50 dark:bg-brand-950/20 border border-brand-200 dark:border-brand-900 rounded-lg p-3 sm:p-4">
          <p className="text-xs sm:text-sm text-brand-800 dark:text-brand-200 leading-relaxed">
            <strong>Tips:</strong> Use the arrow buttons to reorder links. Toggle the switch to
            show/hide links on your profile. The order here matches what visitors see.
          </p>
        </div>
      )}

      {addModal.mounted && (
        <LazyModal
          onClose={() => {
            setIsAddModalOpen(false);
            addModal.unmount();
          }}
        >
          <AddLinkModal
            open={isAddModalOpen}
            onOpenChange={setIsAddModalOpen}
            onSave={handleAddLink}
          />
        </LazyModal>
      )}

      {editModal.mounted && (
        <LazyModal
          onClose={() => {
            setIsEditModalOpen(false);
            editModal.unmount();
          }}
        >
          <EditLinkModal
            open={isEditModalOpen}
            onOpenChange={setIsEditModalOpen}
            link={editingLink}
            onSave={handleUpdateLink}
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
            feature="links"
            currentPlan={subscription?.plan_name || 'Free'}
            requiredPlan="Starter"
          />
        </LazyModal>
      )}
    </div>
  );
}
