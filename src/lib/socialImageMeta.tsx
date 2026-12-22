import { getOgImageUrl } from '@/config/seo.config';
import { socialImageFor } from '@/config/og-image';

/**
 * The share-image tags for a page that writes its own <Helmet> (US-175). An
 * array, not a component: Helmet reads the tags it is given and does not render
 * components. SEOHead does this for every page that uses it.
 */
export function socialImageMeta(page: string, title: string) {
  const image = socialImageFor(page, title);
  const url = getOgImageUrl(image.path);
  return [
    <meta key="og:image" property="og:image" content={url} />,
    <meta key="og:image:width" property="og:image:width" content={String(image.width)} />,
    <meta key="og:image:height" property="og:image:height" content={String(image.height)} />,
    <meta key="og:image:alt" property="og:image:alt" content={image.alt} />,
    <meta key="twitter:image" name="twitter:image" content={url} />,
    <meta key="twitter:image:alt" name="twitter:image:alt" content={image.alt} />,
  ];
}
