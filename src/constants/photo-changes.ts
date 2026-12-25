import { CORRECT_LIGHT } from '@/lib/photo-finish/limits';

/**
 * What the free flow changes about a photo besides its size, for sentences like
 * "This tool …". Passport offices ask for unedited photos, so visitors have to be told.
 */
export const PHOTO_CHANGES = CORRECT_LIGHT
  ? 'replaces the background and gently corrects the light'
  : 'replaces the background';
