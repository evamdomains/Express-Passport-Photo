import type { FaceAxes } from './face-axes';
import { average, linearAt, luminance, tint, type Pixels, type RGB } from './pixels';

/**
 * The white of the eye is the one part of a face that is nearly white on everybody,
 * so it tells how much light there was whatever the skin.
 */

/** Its brightness in a normally exposed photo, in linear light. */
export const NORMAL_EYE_WHITE = 0.3;

/**
 * The brightest, least coloured spots inside the eye on the picture's left and the one
 * on its right. Null when the eyes are outside the picture. On a closed eye this finds
 * skin instead, so check with `eyesOpen` or compare the tint with the skin's.
 */
export function eyeWhites(photo: Pixels, face: FaceAxes): [RGB, RGB] | null {
  const cos = Math.cos(face.tilt), sin = Math.sin(face.tilt);
  const apart = 2 * face.halfWidth * 0.46; // pupils, for a given width of face
  const whites: RGB[] = [];
  for (const eye of [-0.5, 0.5]) {
    const spots: { colour: RGB; light: number; tinted: number }[] = [];
    for (let v = -0.09; v <= 0.09; v += 0.0075) {
      for (let u = eye - 0.26; u <= eye + 0.26; u += 0.01) {
        const x = Math.round(face.eyeX + (u * cos - v * sin) * apart);
        const y = Math.round(face.eyeY + (u * sin + v * cos) * apart);
        if (x < 0 || y < 0 || x >= photo.width || y >= photo.height) return null;
        const colour = linearAt(photo, x, y);
        spots.push({ colour, light: luminance(colour), tinted: tint(colour) });
      }
    }
    const bright = spots.sort((a, b) => b.light - a.light).slice(0, Math.round(spots.length * 0.45));
    const white = bright.sort((a, b) => a.tinted - b.tinted).slice(0, Math.round(bright.length * 0.22));
    whites.push(average(white.map((s) => s.colour)));
  }
  return whites as [RGB, RGB];
}
