/**
 * A QR code for one link, and the image of it to put on something printed
 * (US-720). Used for the agent's page and for an open house's sign-in.
 *
 * Drawn once at print size and shown small, so what is downloaded is what is on
 * screen. The white border is part of the image: a code set tight against a
 * photo or a coloured card does not scan.
 */
import { useRef } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { Copy, Download } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

/** Sharp at four inches on a 300 dpi printer. */
const IMAGE_PX = 1200;

interface QrCodePanelProps {
  url: string;
  /** Read out for the code: what it opens. */
  label: string;
  /** Without the extension. */
  fileName: string;
}

export function QrCodePanel({ url, label, fileName }: QrCodePanelProps) {
  const holder = useRef<HTMLDivElement>(null);

  const download = () => {
    const failed = () => toast.error('Couldn’t save the image. Please try again.');
    const canvas = holder.current?.querySelector('canvas');
    if (!canvas) return failed();
    canvas.toBlob((blob) => {
      if (!blob) return failed();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `${fileName}.png`;
      link.click();
      URL.revokeObjectURL(link.href);
    }, 'image/png');
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Link copied');
    } catch {
      toast.error('Couldn’t copy the link. Select it and copy it instead.');
    }
  };

  return (
    <div className="flex flex-col items-center gap-4">
      <div ref={holder} className="rounded-lg border border-border bg-white">
        <QRCodeCanvas
          value={url}
          size={IMAGE_PX}
          level="M"
          includeMargin
          style={{ width: 256, height: 256 }}
          role="img"
          aria-label={label}
        />
      </div>
      <Button type="button" className="min-h-[44px] w-full gap-2" onClick={download}>
        <Download className="h-4 w-4" aria-hidden="true" />
        Download image
      </Button>
      <div className="flex w-full flex-col gap-2 sm:flex-row">
        <input
          readOnly
          value={url}
          aria-label="Link in the QR code"
          onFocus={(e) => e.currentTarget.select()}
          className="min-h-[44px] w-full min-w-0 rounded-md border border-gray-300 bg-gray-50 px-3 text-sm text-gray-900"
        />
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px] shrink-0 gap-2"
          onClick={() => void copy()}
        >
          <Copy className="h-4 w-4" aria-hidden="true" />
          Copy link
        </Button>
      </div>
    </div>
  );
}
