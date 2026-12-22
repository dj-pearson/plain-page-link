import type { ImgHTMLAttributes } from 'react';
import {
  avatarImage,
  fallBackToAvatarOriginal,
  type AvatarImage as ImageWithOriginal,
} from '@/lib/avatarVariant';
import { logoImage } from '@/lib/logoVariant';

interface ProfileImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'onError'> {
  /** profiles.avatar_url or profiles.brokerage_logo. */
  url: string;
}

/**
 * The agent's headshot on a public page, drawn from its 256px companion when
 * the upload stored one (US-604) and from the photo otherwise. If the
 * companion fails to load, the photo is loaded instead.
 */
export function AvatarImage({ url, ...rest }: ProfileImageProps) {
  return drawWithFallback(avatarImage(url), rest);
}

/** The brokerage logo, drawn from its 64px-tall companion in the same way (US-686). */
export function LogoImage({ url, ...rest }: ProfileImageProps) {
  return drawWithFallback(logoImage(url), rest);
}

function drawWithFallback(
  image: ImageWithOriginal,
  { alt, ...rest }: Omit<ProfileImageProps, 'url'>
) {
  return (
    <img
      {...rest}
      // A new image must not inherit the previous one's fallback state.
      key={image.original}
      src={image.src}
      alt={alt}
      onError={(e) => fallBackToAvatarOriginal(e.currentTarget, image.original)}
    />
  );
}
