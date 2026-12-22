/** The QR code for the agent's own public page, from the dashboard header (US-720). */
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { QrCodePanel } from './QrCodePanel';

interface PageQrDialogProps {
  username: string;
  isPublished: boolean;
  onClose(): void;
}

export default function PageQrDialog({ username, isPublished, onClose }: PageQrDialogProps) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>QR code for your page</DialogTitle>
          <DialogDescription>
            Put it on business cards, signs and flyers. Scanning it opens your AgentBio page.
          </DialogDescription>
        </DialogHeader>
        {!isPublished && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">
            Your page isn’t published yet, so visitors who scan this won’t see it. Publish your page
            before you print.
          </p>
        )}
        <QrCodePanel
          url={`${window.location.origin}/${username}`}
          label={`QR code that opens your page, ${username}`}
          fileName={`${username}-qr-code`}
        />
        <p className="text-sm text-muted-foreground">
          The code holds your username. If you change your username, codes you have already printed
          stop working.
        </p>
      </DialogContent>
    </Dialog>
  );
}
