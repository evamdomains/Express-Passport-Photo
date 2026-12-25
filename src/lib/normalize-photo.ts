/**
 * Turns the photo a visitor picked into one upright JPEG of a sensible size. The
 * free flow measures this file AND uploads it, so the face measurements always
 * belong to the exact pixels the server works on.
 *
 * Sending the original would not work: Vercel refuses request bodies over 4.5 MB
 * while the page accepts 10 MB, and phones save photos sideways with a note to
 * rotate them (EXIF), or as HEIC.
 */

/** Longest side of the file we measure and upload. The finished photo is at most 1654 px tall. */
const MAX_SIDE_PX = 2400;

/** Leaves room under Vercel's 4.5 MB for the measurements sent with the photo. */
const MAX_UPLOAD_BYTES = 4_000_000;

/** Tried in this order. The first is enough for all but the noisiest photos. */
const JPEG_QUALITIES = [0.92, 0.85, 0.75, 0.6];

/** Scale a size down so its long side fits. Never enlarges. */
export function fitWithin(width: number, height: number, maxSide = MAX_SIDE_PX): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Encode at the best quality that still fits in one upload. */
export async function encodeForUpload(encode: (quality: number) => Promise<Blob>): Promise<Blob> {
  let blob = await encode(JPEG_QUALITIES[0]);
  for (const quality of JPEG_QUALITIES.slice(1)) {
    if (blob.size <= MAX_UPLOAD_BYTES) break;
    blob = await encode(quality);
  }
  return blob;
}

/** What to tell the visitor when this browser can't decode their file. */
export function cannotOpenMessage(file: Pick<File, 'name' | 'type'>): string {
  const isHeic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
  return `Your browser can't open ${isHeic ? 'HEIC photos' : 'this photo'}. Please choose a JPEG or PNG photo, or take one with the live camera.`;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('The browser could not decode the photo'));
    img.src = url;
  });
}

/** Browser only. Throws when the browser can't decode the file (see cannotOpenMessage). */
export async function normalizePhoto(file: File): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    // An <img>, not createImageBitmap(): every current browser applies the EXIF
    // rotation to an <img>, but not all of them do it for a bitmap made from a file.
    const img = await loadImage(url);
    const { width, height } = fitWithin(img.naturalWidth, img.naturalHeight);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No canvas available');
    // JPEG has no transparency; without this, see-through areas would turn black.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);

    const jpeg = await encodeForUpload(
      (quality) =>
        new Promise((resolve, reject) => {
          canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not encode the photo'))), 'image/jpeg', quality);
        }),
    );
    return new File([jpeg], `${file.name.replace(/\.[^.]*$/, '')}.jpg`, { type: 'image/jpeg' });
  } finally {
    URL.revokeObjectURL(url);
  }
}
