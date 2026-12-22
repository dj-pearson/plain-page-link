/** Copies the agent's review link, on the follow-up that asks for one (US-707). */
import { toast } from 'sonner';
import { Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useProfile } from '@/hooks/useProfile';
import { reviewUrl } from '@/lib/reviewLink';

export function CopyReviewLink() {
  const { profile } = useProfile();
  if (!profile?.username) return null;
  const url = reviewUrl(profile.username);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Review link copied. Paste it in a message to your client.');
    } catch {
      // Selectable in the message, since it could not be copied for them.
      toast.error('The link could not be copied.', { description: url });
    }
  };

  return (
    <div className="mt-1">
      <p className="break-all text-xs text-muted-foreground">{url}</p>
      <Button
        variant="ghost"
        className="-ml-3 min-h-[44px] px-3 text-xs sm:text-xs"
        onClick={() => void copy()}
      >
        <Copy className="mr-1 h-3 w-3" aria-hidden="true" />
        Copy review link
      </Button>
    </div>
  );
}
