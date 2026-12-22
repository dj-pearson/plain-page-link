/**
 * Replace a headshot stored at full size with a shrunk copy (US-603, the
 * backfill US-591 and US-604 left open).
 *
 * Uploads are downscaled in the browser since US-591, but a photo stored
 * before that is still the original, often 3-5 MB, drawn in a 128px circle on
 * every visit to the agent's page. Most agents never change their photo, so
 * the agent's own browser does it when they open the dashboard: download,
 * shrink, store under a fresh name with its companion and home-screen icons,
 * point the profile at it, and only then remove the old files.
 *
 * - Only the signed-in agent's own photo, in this project's avatars bucket and
 *   in their own folder. A small photo costs one HEAD request, and one named
 *   `-full` (stored by the current uploader) costs none.
 * - The profile moves only from the photo that was shrunk. If the agent
 *   changed or removed it meanwhile, nothing matches and the copy is dropped.
 * - The old files stay whenever a step failed, or when the agent's own pages
 *   or share image still point at the photo.
 * - Silent: any failure leaves the page as it was, and a later visit tries
 *   again, except for a photo this browser cannot make smaller.
 *
 * The brokerage logo is not touched: the bucket caps it at 2 MB.
 */
import { supabase, supabaseConfig } from '@/integrations/supabase/client';
import { APP_ICON_SIZES, appIconObjectName, avatarAppIconUrls } from '@/lib/avatarAppIcon';
import { avatarObjectName, avatarVariantUrl } from '@/lib/avatarVariant';
import { logger } from '@/lib/logger';
import {
  AVATAR_SHRINK,
  PROFILE_IMAGE_CACHE_CONTROL,
  shrinkProfileImage,
} from '@/lib/shrinkProfileImage';
import { storeAvatarAppIcons } from '@/lib/storeAvatarAppIcons';
import { storeAvatarVariant } from '@/lib/storeAvatarVariant';

/** Above this a photo is worth replacing; a shrunk 800px JPEG is well below. */
export const LARGE_AVATAR_BYTES = 300 * 1024;

/** The photo this browser could not make smaller, so it is not fetched again. */
const GAVE_UP_KEY = 'agentbio-avatar-not-shrinkable';

const attempted = new Set<string>();

/** Test hook: forget which photos this page load has already tried. */
export function resetShrinkMemo(): void {
  attempted.clear();
}

/** The object name of `avatarUrl` when it is this agent's own photo, else null. */
function ownPhotoName(userId: string, avatarUrl: string): string | null {
  // Checks the origin, the bucket and the shape of the path.
  if (!avatarAppIconUrls(avatarUrl, supabaseConfig.url)) return null;
  const [folder, name] = new URL(avatarUrl).pathname.split('/').slice(-2).map(decodeURIComponent);
  return folder === userId && name ? name : null;
}

function gaveUpOn(avatarUrl: string): boolean {
  try {
    return localStorage.getItem(GAVE_UP_KEY) === avatarUrl;
  } catch {
    return false;
  }
}

function giveUpOn(avatarUrl: string): void {
  try {
    localStorage.setItem(GAVE_UP_KEY, avatarUrl);
  } catch {
    // Private mode: it is tried again next visit.
  }
}

/**
 * Whether anything of the agent's besides avatar_url uses the photo. The page
 * builder copies the photo's URL into a bio block, so deleting the object
 * would break that block. Throws when it cannot tell.
 */
async function isUsedElsewhere(userId: string, avatarUrl: string): Promise<boolean> {
  const [pages, profile] = await Promise.all([
    supabase.from('custom_pages').select('blocks, seo').eq('user_id', userId),
    supabase.from('profiles').select('og_image').eq('id', userId).single(),
  ]);
  if (pages.error) throw pages.error;
  if (profile.error) throw profile.error;
  return (
    profile.data.og_image === avatarUrl || JSON.stringify(pages.data ?? []).includes(avatarUrl)
  );
}

async function removeQuietly(userId: string, names: string[]): Promise<void> {
  try {
    await supabase.storage.from('avatars').remove(names.map((name) => `${userId}/${name}`));
  } catch (error) {
    logger.warn('Could not remove an unused photo', { error });
  }
}

/** The new avatar_url when the photo was replaced, else null. Never throws. */
export async function shrinkStoredAvatar(
  userId: string,
  avatarUrl: string
): Promise<string | null> {
  const oldName = ownPhotoName(userId, avatarUrl);
  if (!oldName || avatarVariantUrl(avatarUrl) || attempted.has(avatarUrl) || gaveUpOn(avatarUrl)) {
    return null;
  }
  attempted.add(avatarUrl);

  const added: string[] = [];
  try {
    const head = await fetch(avatarUrl, { method: 'HEAD', cache: 'no-store' });
    if (!head.ok || !(Number(head.headers.get('Content-Length')) > LARGE_AVATAR_BYTES)) return null;

    const response = await fetch(avatarUrl, { cache: 'no-store' });
    if (!response.ok) return null;
    const blob = await response.blob();
    const photo = new File([blob], oldName, { type: blob.type });
    const small = await shrinkProfileImage(photo, AVATAR_SHRINK);
    if (small === photo) {
      giveUpOn(avatarUrl);
      return null;
    }

    const stem = `avatar-${Date.now()}`;
    const variantName = await storeAvatarVariant(userId, stem, small);
    if (variantName) added.push(variantName);
    const ext = small.name.split('.').pop() ?? 'jpg';
    const newName = avatarObjectName(stem, ext, variantName !== null);

    const bucket = supabase.storage.from('avatars');
    const { error: uploadError } = await bucket.upload(`${userId}/${newName}`, small, {
      cacheControl: PROFILE_IMAGE_CACHE_CONTROL,
      contentType: small.type,
    });
    if (uploadError) throw uploadError;
    added.push(newName);

    // Without its icons the new photo would cost an agent the home-screen icon
    // the old one had.
    const icons = await storeAvatarAppIcons('avatars', userId, newName, photo);
    added.push(...icons);
    if (icons.length < APP_ICON_SIZES.length) {
      await removeQuietly(userId, added);
      return null;
    }

    // From here the profile may point at the copy, so an error leaves it be.
    const copy = added.splice(0);
    const newUrl = bucket.getPublicUrl(`${userId}/${newName}`).data.publicUrl;
    const { data: moved, error: updateError } = await supabase
      .from('profiles')
      .update({ avatar_url: newUrl })
      .eq('id', userId)
      .eq('avatar_url', avatarUrl)
      .select('id')
      .maybeSingle();
    if (updateError) {
      // It may have gone through all the same, so neither photo is removed.
      logger.warn('Could not switch to the smaller photo', { error: updateError });
      return null;
    }
    if (!moved) {
      await removeQuietly(userId, copy);
      return null;
    }

    try {
      if (!(await isUsedElsewhere(userId, avatarUrl))) {
        await removeQuietly(userId, [
          oldName,
          ...APP_ICON_SIZES.map((size) => appIconObjectName(oldName, size)),
        ]);
      }
    } catch (error) {
      logger.warn('Kept the replaced photo: could not tell whether it is still used', { error });
    }
    return newUrl;
  } catch (error) {
    logger.warn('Could not shrink the stored photo', { error });
    // Nothing points at what was stored; the profile was not touched.
    if (added.length > 0) await removeQuietly(userId, added);
    return null;
  }
}
