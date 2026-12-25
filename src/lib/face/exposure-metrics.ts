import type { BiometricData, ImageQualityMetrics } from '@/types/biometric';
import { deepShadow, skinTint } from './bare-skin';
import { eyeWhites, NORMAL_EYE_WHITE } from './eye-white';
import { faceAxes, type FaceAxes } from './face-axes';
import { EXPOSURE } from './image-quality';
import { LINEAR, luminance, tint, type Pixels } from './pixels';

export { LINEAR, type Pixels } from './pixels';

/**
 * How the light falls on a face, from plain pixels. No DOM and no sharp, so the
 * browser gate, the live camera, the server check and the photo finisher all run
 * this same code and can't disagree. EXPOSURE and evaluateExposure() in
 * ./image-quality turn the numbers into a verdict.
 */

/** Shrink the box below to at most this width before measuring. The face is half as wide. */
export const EXPOSURE_BOX_WIDTH = 512;

/** Brightness of the highlights of a normally exposed scene, in linear light. */
export const NORMAL_HIGHLIGHT = 0.68;

/**
 * The part of the photo to measure: the face, and around it enough of the hair, the
 * clothes and the wall to tell a dark room from dark skin.
 */
export function exposureBox(bio: BiometricData): { left: number; top: number; width: number; height: number } | null {
  const { imageWidth: W, imageHeight: H } = bio;
  const face = faceAxes(bio, W, H);
  const tall = face.toForehead + face.toChin;
  const left = Math.max(0, Math.floor(face.eyeX - bio.faceWidth));
  const right = Math.min(W, Math.ceil(face.eyeX + bio.faceWidth));
  const top = Math.max(0, Math.floor(face.eyeY - face.toForehead - tall * 0.6));
  const bottom = Math.min(H, Math.ceil(face.eyeY + face.toChin + tall * 0.5));
  if (!bio.faceDetected || !(bio.faceWidth >= 8 && right - left >= 8 && bottom - top >= 8)) return null;
  return { left, top, width: right - left, height: bottom - top };
}

export type ExposureMetrics = Required<
  Pick<ImageQualityMetrics, 'meanBrightness' | 'underExposureScore' | 'overExposureScore' | 'shadowScore' | 'lightingBalanceScore'>
> &
  Pick<ImageQualityMetrics, 'eyeLight' | 'sceneLight'>;

/** @param px the exposureBox() part of the photo, at any size. */
export function measureExposure(px: Pixels, bio: BiometricData): ExposureMetrics | null {
  const box = exposureBox(bio);
  if (!box || !px.width || !px.height) return null;

  // The face axes in pixels of this box.
  const scale = px.width / box.width;
  const whole = faceAxes(bio, bio.imageWidth * scale, bio.imageHeight * scale);
  const face = { ...whole, eyeX: whole.eyeX - box.left * scale, eyeY: whole.eyeY - box.top * scale };

  const brightness = insideOutline(px, face);
  if (!brightness.length) return null;
  const share = (isIt: (v: number) => boolean) => brightness.filter(isIt).length / brightness.length;
  const mean = brightness.reduce((sum, v) => sum + v, 0) / brightness.length;

  return {
    meanBrightness: round(mean, 1),
    underExposureScore: round(share((v) => v < EXPOSURE.darkPx), 3),
    overExposureScore: round(share((v) => v > EXPOSURE.brightPx), 3),
    shadowScore: round(deepShadow(px, face), 3),
    lightingBalanceScore: round(mean * relativeDifference(sideLight(px, face)), 1),
    eyeLight: bio.eyesOpen ? eyeLight(px, face) : undefined,
    sceneLight: round(Math.log2((highlight(px) + 1e-4) / NORMAL_HIGHLIGHT), 2),
  };
}

/**
 * Brightness (0..255) of evenly spread spots inside the outline of the face. Whatever is
 * next to it doesn't count: the white wall in the corners of a box around the face
 * would pass for burnt-out skin.
 */
function insideOutline({ data, width, height, channels }: Pixels, face: FaceAxes): number[] {
  const cos = Math.cos(face.tilt), sin = Math.sin(face.tilt);
  const middle = (face.toChin - face.toForehead) / 2;
  const half = (face.toChin + face.toForehead) / 2;
  const found: number[] = [];
  for (let v = -1; v <= 1; v += 0.05) {
    for (let u = -1; u <= 1; u += 0.05) {
      if (u * u + v * v > 1) continue;
      const across = u * 0.85 * face.halfWidth, down = middle + v * 0.9 * half;
      const x = Math.round(face.eyeX + across * cos - down * sin), y = Math.round(face.eyeY + across * sin + down * cos);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const i = (y * width + x) * channels;
      found.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    }
  }
  return found;
}

/**
 * Light on the whites of the eyes against a normal photo, in stops. The brighter eye
 * counts, since the other may be behind hair. Undefined when no white shows: eyes nearly
 * closed in a laugh or in the sun give skin, which would make dark skin look like a dark
 * photo. The white is always less coloured than the person's skin.
 */
function eyeLight(px: Pixels, face: FaceAxes): number | undefined {
  const whites = eyeWhites(px, face);
  const skin = skinTint(px, face);
  if (!whites || skin == null) return undefined;
  const white = luminance(whites[0]) > luminance(whites[1]) ? whites[0] : whites[1];
  if (skin - tint(white) < 0.1) return undefined;
  return round(Math.log2((luminance(white) + 1e-4) / NORMAL_EYE_WHITE), 2);
}

/** How bright the brightest things are, leaving out the top 2% for lamps and glints. */
function highlight({ data, width, height, channels }: Pixels): number {
  const LEVELS = 1000;
  const counts = new Uint32Array(LEVELS + 1);
  const step = 3 * channels; // every third pixel is plenty
  let seen = 0;
  for (let i = 0; i < width * height * channels; i += step) {
    counts[Math.round(LEVELS * luminance([LINEAR[data[i]], LINEAR[data[i + 1]], LINEAR[data[i + 2]]]))]++;
    seen++;
  }
  let level = 0;
  for (let below = counts[0]; below < seen * 0.98; below += counts[level]) level++;
  return level / LEVELS;
}

/**
 * Patches compared left against right: from/to down the face (-1 forehead, 0 eyes,
 * 1 chin) and inner/outer distance from the midline (1 = edge of the cheek). They
 * skip the eyes, the brows, the nose, the mouth and the outline of the face.
 */
const BANDS = [
  { from: -0.95, to: -0.55, inner: 0.1, outer: 0.55 },
  { from: 0.15, to: 0.3, inner: 0.35, outer: 0.75 },
  { from: 0.3, to: 0.45, inner: 0.35, outer: 0.75 },
  { from: 0.45, to: 0.62, inner: 0.42, outer: 0.7 },
  { from: 0.68, to: 0.85, inner: 0.15, outer: 0.45 },
];
const ROWS = 8;
const COLUMNS = 10;

/**
 * How much more light the right side of the picture gets than the left, in stops
 * (1 = twice as much, negative = the right side is the darker one).
 *
 * Each spot is compared with its mirror image in linear light, so skin tone cancels
 * out: the same lamp gives the same number on every face. The median of five bands
 * keeps a fringe, a parting, a beard or a birthmark on one of them from deciding.
 */
export function sideLight(px: Pixels, face: FaceAxes): number {
  const cos = Math.cos(face.tilt), sin = Math.sin(face.tilt);
  const radius = Math.max(1, Math.round(face.halfWidth / 40));
  const lightAt = (across: number, down: number): number | null => {
    const x = Math.round(face.eyeX + across * cos - down * sin);
    const y = Math.round(face.eyeY + across * sin + down * cos);
    if (x < radius || y < radius || x >= px.width - radius || y >= px.height - radius) return null;
    let light = 0;
    for (let yy = y - radius; yy <= y + radius; yy++) {
      for (let xx = x - radius; xx <= x + radius; xx++) light += lightOf(px, (yy * px.width + xx) * px.channels);
    }
    return light / (2 * radius + 1) ** 2;
  };

  const perBand: number[] = [];
  for (const band of BANDS) {
    const stops: number[] = [];
    for (let row = 0; row < ROWS; row++) {
      const v = band.from + ((band.to - band.from) * row) / (ROWS - 1);
      const down = v * (v < 0 ? face.toForehead : face.toChin);
      for (let column = 0; column < COLUMNS; column++) {
        const across = (band.inner + ((band.outer - band.inner) * column) / (COLUMNS - 1)) * face.halfWidth;
        const right = lightAt(across, down);
        const left = lightAt(-across, down);
        if (right != null && left != null) stops.push(Math.log2((right + 1e-4) / (left + 1e-4)));
      }
    }
    // A band that is mostly outside the picture says nothing about the light.
    if (stops.length >= (ROWS * COLUMNS) / 3) perBand.push(median(stops));
  }
  return perBand.length ? median(perBand) : 0;
}

/** How far apart two brightnesses look, relative to their average, when their light differs by `stops`. */
function relativeDifference(stops: number): number {
  const ratio = 2 ** (-Math.abs(stops) / 2.2);
  return (2 * (1 - ratio)) / (1 + ratio);
}

const lightOf = ({ data }: Pixels, i: number) =>
  0.2126 * LINEAR[data[i]] + 0.7152 * LINEAR[data[i + 1]] + 0.0722 * LINEAR[data[i + 2]];

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
