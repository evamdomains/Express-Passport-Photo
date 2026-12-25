import type { DocumentTypeId } from '@/types/document';

/**
 * Limits shared by the browser gate and the server finisher. Keep this file free
 * of sharp/Node imports: it ends up in the browser bundle.
 */

/** Stay this far inside the official head size and eye line, since offices measure by hand. */
export const HEAD_SIZE_MARGIN = 0.02;
export const EYE_LINE_MARGIN = 0.01;
/** The face may sit this far off centre, as a share of the photo width. Nobody sees it. */
export const MAX_SHIFT = 0.02;

/** A tilted head up to this many degrees is levelled by rotating the photo. */
export const MAX_LEVEL_DEG = 15;

/**
 * Even out mild side light, under-exposure and colour casts. Set to false to
 * leave the light alone, so face pixels are only rotated, cropped and resized.
 *
 * Why it can be switched off: the US passport manual does not accept digital
 * manipulation or retouching of the face, and Canada counts brightness, contrast,
 * colour and sharpness corrections as alterations.
 */
export const CORRECT_LIGHT: boolean = true;

const CANADA = { widthPx: 1181, heightPx: 1654, dpi: 600 };
/**
 * Documents that get a larger finished photo than document-specs.ts says, because the
 * paid flow and its print sheet need the sizes there. Canada's online PR card form
 * only takes photos from 715 × 1000 to 2000 × 2800 pixels, JPEG, up to 4 MB. Printed,
 * these still measure exactly 50 × 70 mm.
 */
export const LARGER_OUTPUT: Partial<Record<DocumentTypeId, typeof CANADA>> = {
  canadian_passport: CANADA,
  canadian_pr_card: CANADA,
};
