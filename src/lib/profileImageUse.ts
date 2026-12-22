/**
 * What else of the agent's still shows an uploaded headshot or logo (US-603,
 * US-737). The page builder copies the photo's URL into a bio block, and the
 * share image can be the photo too, so deleting a replaced file could leave a
 * broken picture on a page the agent never touched.
 */
import { supabase } from '@/integrations/supabase/client';

/**
 * Everything of the agent's, besides the profile column being replaced, that
 * can hold an image URL, as one text to search. Throws when it cannot tell;
 * the caller then keeps the files.
 */
export async function loadImageUse(userId: string): Promise<string> {
  const [pages, profile] = await Promise.all([
    supabase.from('custom_pages').select('blocks, seo').eq('user_id', userId),
    supabase.from('profiles').select('og_image').eq('id', userId).single(),
  ]);
  if (pages.error) throw pages.error;
  if (profile.error) throw profile.error;
  return JSON.stringify([profile.data.og_image, pages.data]);
}

/** Whether any of the agent's pages, or their share image, uses this URL. */
export async function isUsedElsewhere(userId: string, imageUrl: string): Promise<boolean> {
  return (await loadImageUse(userId)).includes(imageUrl);
}

/** `avatar-1-full.jpg`, `avatar-1-256.webp` and its icons are one upload: `avatar-1`. */
const uploadOf = (name: string) => /^[a-z]+-\d+/.exec(name)?.[0] ?? name;

/**
 * The names out of `names` (objects in `<bucket>/<userId>/`) that nothing in
 * `use` shows. An upload in use keeps its companion and icons, because the
 * page draws the companion in the photo's place.
 */
export function unusedImages(
  bucket: string,
  userId: string,
  names: string[],
  use: string
): string[] {
  const kept = new Set(
    names
      .filter((name) => use.includes(`/${bucket}/${userId}/${encodeURIComponent(name)}`))
      .map(uploadOf)
  );
  return names.filter((name) => !kept.has(uploadOf(name)));
}
