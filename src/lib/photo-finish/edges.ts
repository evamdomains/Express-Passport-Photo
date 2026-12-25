import type { Pixels } from '@/lib/face/exposure-metrics';

/**
 * Removes the thin rim of old background colour around hair and shoulders.
 *
 * A pixel on the outline is part person, part background. If the cut-out still has
 * the uploaded photo's own pixel there, the background's share is in its colour and
 * shows on white as a grey, green or brown halo. We know what the background next
 * to it looks like, so that share can be taken out again.
 *
 * Pixels the background remover has already given another colour are left alone,
 * and opacity is never touched, so no hair is lost.
 */

const OPAQUE = 250;
const BACKGROUND = 5;
/** Colours closer than this in every channel count as the same. */
const SAME_COLOUR = 10;
/** How far to look for bare background, nearest first. The last step is for strands inside big, loose hair. */
const REACH = [4, 10, 24, 60, 150];
/** Below this opacity too little of the person is left to work out their colour. */
const LEAST_ALPHA = 0.15;

/** @param upload the uploaded photo, upright and in the size of the cut-out. */
export function removeHalo(cutout: Pixels, upload: Pixels): void {
  const { data, width, height } = cutout;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] <= BACKGROUND || data[i + 3] >= OPAQUE) continue;
      const background = backgroundNear(cutout, upload, x, y);
      if (!background) continue;
      const u = (y * width + x) * upload.channels;
      const alpha = Math.max(LEAST_ALPHA, data[i + 3] / 255);
      const person = background.map((behind, c) => {
        const mixed = upload.data[u + c];
        return Math.min(255, Math.max(0, mixed + ((mixed - behind) * (1 - alpha)) / alpha));
      });
      // Shrinking a large photo mixes the outline of the cut-out a little differently
      // from the upload, so a pixel with background in it has the uploaded colour or
      // one on the way from there to the clean colour.
      const hasBackground = person.every((clean, c) => {
        const mixed = upload.data[u + c];
        return data[i + c] >= Math.min(mixed, clean) - SAME_COLOUR && data[i + c] <= Math.max(mixed, clean) + SAME_COLOUR;
      });
      if (hasBackground) person.forEach((clean, c) => (data[i + c] = clean + 0.5));
    }
  }
}

/** Average colour of the nearest bare background in the upload. */
function backgroundNear(cutout: Pixels, upload: Pixels, x: number, y: number): [number, number, number] | null {
  const { data, width, height } = cutout;
  for (const reach of REACH) {
    const stride = Math.ceil(reach / 5);
    let r = 0, g = 0, b = 0, count = 0;
    for (let yy = Math.max(0, y - reach); yy <= Math.min(height - 1, y + reach); yy += stride) {
      for (let xx = Math.max(0, x - reach); xx <= Math.min(width - 1, x + reach); xx += stride) {
        const p = yy * width + xx;
        if (data[p * 4 + 3] > BACKGROUND) continue;
        const u = p * upload.channels;
        r += upload.data[u];
        g += upload.data[u + 1];
        b += upload.data[u + 2];
        count++;
      }
    }
    if (count >= 3) return [r / count, g / count, b / count];
  }
  return null;
}
