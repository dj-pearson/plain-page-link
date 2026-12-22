/**
 * The brokerage logo's small companion image (US-686), named and found the way
 * the avatar's is (src/lib/avatarVariant.ts):
 *
 *   brokerage-logos/<uid>/logo-1700000000000.webp       no companion
 *   brokerage-logos/<uid>/logo-1700000000000-full.webp  has one:
 *   brokerage-logos/<uid>/logo-1700000000000-64.webp
 *
 * Pure and dependency-free.
 */
import { companionUrl, type AvatarImage } from '@/lib/avatarVariant';

/** Height of the companion, in pixels: drawn 20px tall, so 3x and a little. */
export const LOGO_VARIANT_HEIGHT = 64;

const PUBLIC_LOGOS = '/storage/v1/object/public/brokerage-logos/';

/** `logo-<stamp>` -> `logo-<stamp>-64.webp`. */
export function logoVariantObjectName(stem: string): string {
  return `${stem}-${LOGO_VARIANT_HEIGHT}.webp`;
}

/** The image to draw for a brokerage_logo, and the logo to fall back to. */
export function logoImage(logoUrl: string): AvatarImage {
  return {
    src: companionUrl(logoUrl, PUBLIC_LOGOS, logoVariantObjectName) ?? logoUrl,
    original: logoUrl,
  };
}
