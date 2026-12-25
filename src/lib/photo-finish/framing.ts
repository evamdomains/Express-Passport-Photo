import type { BiometricConfig } from '@/types/biometric';
import type { DocumentSpec } from '@/types/document';
import type { FaceAxes } from '@/lib/face/face-axes';
import type { Pixels } from '@/lib/face/exposure-metrics';
import { EYE_LINE_MARGIN, HEAD_SIZE_MARGIN, MAX_SHIFT } from './limits';

/**
 * Decides which part of the photo becomes the passport photo.
 *
 * A selfie is often narrower than the passport crop. Wherever the edge of the
 * photo cuts through the person, the crop must not reach past it: on the white
 * background that edge would show as a hard, straight cut. So the crop starts from
 * the ideal head size and eye line and moves within the official ranges, as
 * little as possible, until no cut is left inside it.
 */

/** All positions are in photo pixels from the point between the eyes, with the head level. */
export interface Crop {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CutPoint {
  x: number;
  y: number;
  edge: 'top' | 'side' | 'bottom';
}

/** What the photo cut off, when no crop can hide it, or 'hair' when all of it can't fit at any official head size. */
export type CutOff = 'top' | 'hair' | 'head' | 'side' | 'bottom';

/** White above the hair, as a share of the photo height. */
const SPACE_ABOVE_HAIR = 0.03;
const STEP = 0.005;
/**
 * How far a cut may reach into the finished photo, in millimetres on paper. Ideally it
 * stays just outside; a single row of it already draws a line along a dark shirt. When
 * nothing hides it completely, a sliver of a quarter millimetre is let through.
 * A cut shorter than CUT_LENGTH_MM is just the end of a strand of hair.
 */
const HIDDEN_MM = -0.04;
const SLIVER_MM = 0.25;
const CUT_LENGTH_MM = 0.7;
/** Hair may touch the top of the photo over this share of the face width. Wider than that, it looks flat. */
const TOP_TOUCH = 0.2;

/** Every pixel where the edge of the photo cuts through the person. */
export function findCuts({ data, width, height, channels }: Pixels, face: FaceAxes): CutPoint[] {
  const cos = Math.cos(face.tilt), sin = Math.sin(face.tilt);
  const cuts: CutPoint[] = [];
  const look = (column: number, row: number, x: number, y: number, edge: CutPoint['edge']) => {
    if (data[(row * width + column) * channels + 3] <= 127) return;
    const dx = x - face.eyeX, dy = y - face.eyeY;
    cuts.push({ x: dx * cos + dy * sin, y: dy * cos - dx * sin, edge });
  };
  for (let x = 0; x < width; x++) {
    look(x, 0, x, 0, 'top');
    look(x, height - 1, x, height, 'bottom');
  }
  for (let y = 0; y < height; y++) {
    look(0, y, 0, y, 'side');
    look(width - 1, y, width, y, 'side');
  }
  return cuts;
}

export function chooseCrop(
  head: { toCrown: number; toChin: number; halfWidth: number },
  allCuts: CutPoint[],
  spec: DocumentSpec,
  cfg: BiometricConfig,
): { crop: Crop } | { cutOff: CutOff } {
  if (allCuts.filter((c) => c.edge === 'top').length > TOP_TOUCH * 2 * head.halfWidth) return { cutOff: 'top' };
  const cuts = allCuts.filter((c) => c.edge !== 'top');

  const headHeight = head.toCrown + head.toChin;
  const candidates = listCandidates(head.toCrown / headHeight, cfg).map(({ size, eyeLine, shift }) => {
    const height = headHeight / size;
    const width = (height * spec.widthPx) / spec.heightPx;
    return { left: (shift - 0.5) * width, top: -eyeLine * height, width, height };
  });
  if (!candidates.length) return { cutOff: 'hair' };

  /** Tells whether a cut shows inside the crop, deeper than `depth` millimetres. */
  const showsIn = (crop: Crop, depth: number) => {
    const inset = (depth * crop.height) / spec.heightMm;
    const left = crop.left + inset, right = crop.left + crop.width - inset;
    const top = crop.top + inset, bottom = crop.top + crop.height - inset;
    return ({ x, y }: CutPoint) => x > left && x < right && y > top && y < bottom;
  };
  const unnoticed = (crop: Crop, depth: number) => {
    const shows = showsIn(crop, depth);
    const allowed = (CUT_LENGTH_MM * crop.height) / spec.heightMm;
    let length = 0; // cuts are one photo pixel apart, so their number is their length
    return !cuts.some((cut) => shows(cut) && ++length > allowed);
  };

  const crop = candidates.find((c) => unnoticed(c, HIDDEN_MM)) ?? candidates.find((c) => unnoticed(c, SLIVER_MM));
  if (crop) return { crop };

  // Even the tightest crop shows a cut. Name the part of the body it goes through.
  const tightest = candidates.reduce((a, b) => (b.height < a.height ? b : a));
  const sides = cuts.filter(showsIn(tightest, SLIVER_MM)).filter((c) => c.edge === 'side');
  if (!sides.length) return { cutOff: 'bottom' };
  return { cutOff: sides.some((c) => c.y < head.toChin * 0.5) ? 'head' : 'side' };
}

/** Every allowed framing, closest to the ideal one first. */
function listCandidates(crownShare: number, cfg: BiometricConfig) {
  const idealEyeLine = (cfg.eyeLineFromTopMin + cfg.eyeLineFromTopMax) / 2;
  const eyeRange = cfg.eyeLineFromTopMax - EYE_LINE_MARGIN - idealEyeLine;
  // A high bun or tall curls only fit with the eyes low and the head smaller than ideal.
  const sizeForHair = (idealEyeLine + eyeRange - SPACE_ABOVE_HAIR) / crownShare;
  const smallest = Math.min(cfg.targetRatio, sizeForHair);
  if (smallest < cfg.faceRatioMin + HEAD_SIZE_MARGIN) return [];
  const sizeRange = cfg.faceRatioMax - HEAD_SIZE_MARGIN - smallest;

  const list: { size: number; eyeLine: number; shift: number; cost: number }[] = [];
  for (const larger of steps(0, sizeRange)) {
    const size = smallest + larger;
    for (const lower of steps(-eyeRange, eyeRange)) {
      const eyeLine = idealEyeLine + lower;
      if (eyeLine - size * crownShare < SPACE_ABOVE_HAIR - 1e-9) continue;
      for (const shift of steps(-MAX_SHIFT, MAX_SHIFT)) {
        // The official limits are for head size and eye line, so a larger head costs most.
        const cost = larger / sizeRange + (0.5 * Math.abs(lower)) / eyeRange + (0.5 * Math.abs(shift)) / MAX_SHIFT;
        list.push({ size, eyeLine, shift, cost });
      }
    }
  }
  return list.sort((a, b) => a.cost - b.cost);
}

/** Even steps from `from` to `to`, both included. */
function steps(from: number, to: number): number[] {
  const count = Math.max(1, Math.round((to - from) / STEP));
  return Array.from({ length: count + 1 }, (_, i) => from + ((to - from) * i) / count);
}
