/**
 * The photo of the client on a testimonial (US-721).
 *
 * Kept in the listing-photos bucket under the agent's own folder
 * (`<uid>/testimonials/`), so its owner-only write rules, public read and type
 * list already apply. Not the avatars bucket: a new headshot clears out what
 * else the agent has there. Stored small, since it is drawn in a 48px circle.
 */
import { supabase } from '@/integrations/supabase/client';
import { validateUpload } from '@/lib/fileValidation';
import { logger } from '@/lib/logger';
import { PROFILE_IMAGE_CACHE_CONTROL, shrinkProfileImage } from '@/lib/shrinkProfileImage';

const BUCKET = 'listing-photos';
const ACCEPT = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

export const TESTIMONIAL_PHOTO_ACCEPT = ACCEPT.join(',');

/** Null when the file can be used, or what to tell the agent. */
export const checkTestimonialPhoto = (file: File) =>
  validateUpload(file, { accept: ACCEPT, maxBytes: 5 * 1024 * 1024 });

const folder = (userId: string) => `${userId}/testimonials/`;

/** Stores the photo and returns its public address. Throws when it could not. */
export async function uploadTestimonialPhoto(userId: string, file: File): Promise<string> {
  const problem = await checkTestimonialPhoto(file);
  if (problem) throw new Error(problem);

  const stored = await shrinkProfileImage(file, { maxSide: 400, opaque: true });
  const extension = stored.type === 'image/jpg' ? 'jpeg' : stored.type.split('/')[1];
  const path = `${folder(userId)}${crypto.randomUUID()}.${extension}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, stored, {
    cacheControl: PROFILE_IMAGE_CACHE_CONTROL,
    contentType: stored.type,
  });
  if (error) throw error;
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

/** Deletes a photo no testimonial uses any more. Best effort, and only one of ours. */
export async function removeTestimonialPhoto(userId: string, url: string | null): Promise<void> {
  const [, name] = (url ?? '').split(`/${BUCKET}/${folder(userId)}`);
  if (!name || name.includes('/')) return;
  try {
    const { error } = await supabase.storage.from(BUCKET).remove([`${folder(userId)}${name}`]);
    if (error) throw error;
  } catch (error) {
    logger.warn('Could not remove a testimonial photo', { error });
  }
}
