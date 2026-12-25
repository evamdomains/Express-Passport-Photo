import { NORMAL_HIGHLIGHT, sideLight } from '@/lib/face/exposure-metrics';
import { eyeWhites, NORMAL_EYE_WHITE } from '@/lib/face/eye-white';
import type { FaceAxes } from '@/lib/face/face-axes';
import { average, LINEAR, linearAt, luminance, type Pixels, type RGB } from '@/lib/face/pixels';

/**
 * Tidies what is left of uneven or poor light, after the live camera coach and the
 * shadow check have done the real work. Only light is changed, the way a lamp or a
 * camera setting would: every pixel is multiplied in linear light, with factors
 * that vary slowly across the picture. Features, texture and skin tone stay as
 * they are, and nothing is ever steered towards a "right" face brightness.
 *
 * Each correction covers only the part beyond what a normal photo shows, and never
 * more than a small maximum. All amounts are in stops (1 = twice the light).
 */
export interface LightFix {
  /** Extra light on the darker cheek. Positive: the one on the right of the picture. */
  fill: number;
  /** Extra light on the whole photo. */
  brighten: number;
  /** Warm (positive) or cool tint to take out of the whole photo. */
  warmth: number;
}

/** A well lit face still has a brighter side, which gives it shape. `max` is about what the shadow check lets through. */
const SIDE_LIGHT = { from: 0.25, max: 0.45 };
/** Share of the rest that is filled in. All of it would make the face look flat. */
const FILL_SHARE = 0.75;
/** How far the whole scene must be off before it is corrected, and the most that is corrected. */
const DIM = { from: 0.35, max: 0.9 };
const TINT = { from: 0.4, max: 0.6 };
/** Red over blue in the white of the eye under neutral light, in stops: it is never quite white. */
const EYE_WHITE_WARMTH = 0.3;

/**
 * @param upload the uploaded photo, upright and in the size of the cut-out, to
 *   judge the scene by. Null leaves exposure and tint alone.
 */
export function planLight(photo: Pixels, face: FaceAxes, upload: Pixels | null, eyesOpen: boolean): LightFix {
  const side = sideLight(photo, face);
  const fill = -Math.sign(side) * beyond(Math.abs(side), SIDE_LIGHT) * FILL_SHARE;

  const scene = upload && measureScene(photo, upload);
  const whites = eyesOpen ? eyeWhites(photo, face) : null;
  const eye = whites && average(whites);
  if (!scene || !eye) return { fill, brighten: 0, warmth: 0 };

  // The scene and the eyes must both say so. Neither depends on skin tone, a dark or
  // coloured wall can't fool the eyes, and dark lashes can't fool the scene.
  const dim = Math.min(Math.log2(NORMAL_HIGHLIGHT / scene.highlight), Math.log2(NORMAL_EYE_WHITE / luminance(eye)));
  const eyeWarmth = warmthOf(eye) - EYE_WHITE_WARMTH;
  const agree = scene.warmth * eyeWarmth > 0;
  const tint = agree ? Math.min(Math.abs(scene.warmth), Math.abs(eyeWarmth)) : 0;
  return { fill, brighten: beyond(dim, DIM), warmth: Math.sign(eyeWarmth) * beyond(tint, TINT) };
}

export function applyLight(photo: Pixels, face: FaceAxes, { fill, brighten, warmth }: LightFix): void {
  if (!fill && !brighten && !warmth) return;
  // Lamps differ about twice as much in blue as in red. Green carries the brightness.
  const whole = [brighten - warmth / 3, brighten, brighten + (warmth * 2) / 3].map((stops) => 2 ** stops);
  const { data, width, height } = photo;
  const cos = Math.cos(face.tilt), sin = Math.sin(face.tilt);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!data[i + 3]) continue;
      const dx = x - face.eyeX, dy = y - face.eyeY;
      const across = ((dx * cos + dy * sin) / face.halfWidth) * Math.sign(fill); // 1 = darker cheek
      const down = (dy * cos - dx * sin) / face.toChin; // 1 = chin
      // Like a lamp beside the camera: nothing on the bright side, full strength from
      // the darker cheek outwards, and gone by the shoulders.
      const local = 2 ** (Math.abs(fill) * smooth(-0.15, 0.65, across) * (1 - smooth(1, 2, down)));

      const r = LINEAR[data[i]] * whole[0] * local;
      const g = LINEAR[data[i + 1]] * whole[1] * local;
      const b = LINEAR[data[i + 2]] * whole[2] * local;
      const fit = 1 / Math.max(1, r, g, b); // keep the hue where a channel would overflow
      data[i] = toByte(r * fit);
      data[i + 1] = toByte(g * fit);
      data[i + 2] = toByte(b * fit);
    }
  }
}

/** The part of `amount` past the point where it counts as a problem, up to a maximum. */
const beyond = (amount: number, limits: { from: number; max: number }) =>
  Math.min(limits.max, Math.max(0, amount - limits.from));

const warmthOf = ([r, , b]: RGB) => Math.log2((r + 1e-4) / (b + 1e-4));

/** How bright the brightest things in the photo are, and the tint of the lighter background. */
function measureScene(photo: Pixels, upload: Pixels): { highlight: number; warmth: number } | null {
  const all: number[] = [];
  const background: { light: number; colour: RGB }[] = [];
  const step = Math.max(1, Math.round(photo.width / 200));
  for (let y = 0; y < photo.height; y += step) {
    for (let x = 0; x < photo.width; x += step) {
      const colour = linearAt(upload, x, y);
      const light = luminance(colour);
      all.push(light);
      if (photo.data[(y * photo.width + x) * 4 + 3] <= 5) background.push({ light, colour });
    }
  }
  if (background.length < all.length * 0.05) return null; // the person fills the photo
  all.sort((a, b) => a - b);
  background.sort((a, b) => a.light - b.light);
  const lighter = background.slice(background.length >> 1, Math.ceil(background.length * 0.97));
  return { highlight: all[Math.floor(all.length * 0.98)] + 1e-4, warmth: warmthOf(average(lighter.map((p) => p.colour))) };
}

function smooth(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** sRGB byte for linear light, looked up in steps finer than one byte. */
const ENCODED = Uint8Array.from({ length: 65536 }, (_, i) => {
  const l = i / 65535;
  return 255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055) + 0.5;
});
const toByte = (light: number) => ENCODED[(light * 65535 + 0.5) | 0];
