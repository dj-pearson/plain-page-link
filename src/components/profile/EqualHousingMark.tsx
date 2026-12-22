/**
 * HUD's Equal Housing Opportunity logo: the mark that closes every public page
 * and anything an agent prints (US-746).
 *
 * The file is HUD's own artwork, fheo400.tif ("400%", 300 dpi) from
 * https://www.hud.gov/contactus/hudgraphics, saved as PNG because browsers do
 * not show TIFF. Do not recolor, crop or redraw it. It is black on white, so it
 * stands on a white plate, which only shows on a dark background.
 *
 * It loads when it is scrolled to. A sheet made to be printed asks for `eager`,
 * since a picture that has not loaded is missing from the paper.
 */
import logo from '@/assets/equal-housing-opportunity.png';
import { cn } from '@/lib/utils';

interface EqualHousingMarkProps {
  className?: string;
  label?: string;
  loading?: 'lazy' | 'eager';
}

export function EqualHousingMark({
  className,
  label = 'Equal Housing Opportunity',
  loading = 'lazy',
}: EqualHousingMarkProps) {
  return (
    <img
      src={logo}
      alt={label}
      width={1130}
      height={1209}
      loading={loading}
      decoding="async"
      className={cn('shrink-0 rounded-sm bg-white object-contain p-1', className)}
    />
  );
}
