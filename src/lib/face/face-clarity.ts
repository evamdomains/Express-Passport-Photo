import type { AxisResult, BiometricData, ClarityMetrics } from '@/types/biometric';
import type { Pixels } from './exposure-metrics';
import { faceAxes, type FaceAxes } from './face-axes';

/**
 * Can the face be made out: is it in focus, and is nothing in front of it? From plain
 * pixels, without DOM or sharp, so that the browser and the server get the same answer.
 *
 * BLUR is measured as the width of the clearest edges: eyelids, irises, brows, nostrils
 * and lips. The older `sharpnessScore` (variance of the Laplacian) adds up all fine
 * texture instead, so it calls babies and anyone with smooth skin blurry, and a beard
 * sharp. The width of an edge does not depend on skin, age or contrast.
 *
 * COVER compares the colour of the nose and the mouth with the skin between the same
 * person's eyes. A mask or a pacifier is far less red than skin, and lips never are.
 */

/** The unit of blur is one pixel of a face this wide, cheek to cheek: its size in a finished 600x600 photo. */
export const CLARITY_FACE_WIDTH = 256;

/**
 * Set on 57 test photos. Clear ones score 1.0 to 2.2. At 2.7 the lashes and the edge of
 * the iris are gone. Skin colour is a CIELAB a* difference: uncovered faces give +5 and
 * up for the mouth and -2 and up for the nose, a pacifier gives -11 and a mask -25.
 */
export const CLARITY = { blurWarn: 2.1, blurFail: 2.7, covered: -5 } as const;

/** The part of the photo to measure. Resize it by clarityScale() first. */
export function clarityBox(bio: BiometricData): { left: number; top: number; width: number; height: number } | null {
  const { imageWidth: W, imageHeight: H } = bio;
  const face = faceAxes(bio, W, H);
  // Wide enough for a tilted head, whose features reach outside an upright box.
  const aside = Math.max(face.halfWidth, face.toChin * 0.85);
  const above = Math.max(face.halfWidth * 0.8, face.toForehead * 0.5);
  const left = Math.max(0, Math.floor(face.eyeX - aside));
  const right = Math.min(W, Math.ceil(face.eyeX + aside));
  const top = Math.max(0, Math.floor(face.eyeY - above));
  const bottom = Math.min(H, Math.ceil(face.eyeY + face.toChin));
  if (!bio.faceDetected || !(right - left >= 16 && bottom - top >= 16)) return null;
  return { left, top, width: right - left, height: bottom - top };
}

/** Also enlarges, because a small photo gets enlarged for the finished one and is as blurred as that makes it. */
export const clarityScale = (bio: BiometricData) => CLARITY_FACE_WIDTH / bio.faceWidth;

/** @param px the clarityBox() part of the photo, at clarityScale(). */
export function measureClarity(px: Pixels, bio: BiometricData): ClarityMetrics | null {
  const box = clarityBox(bio);
  if (!box || px.width < 16 || px.height < 16) return null;
  // The face axes in pixels of this box.
  const scale = px.width / box.width;
  const whole = faceAxes(bio, bio.imageWidth * scale, bio.imageHeight * scale);
  const face = { ...whole, eyeX: whole.eyeX - box.left * scale, eyeY: whole.eyeY - box.top * scale };

  const blur = blurOf(px, face);
  const skin = percentile(rednessIn(px, face, BRIDGE), 0.5);
  const nose = percentile(rednessIn(px, face, NOSE), 0.5) - skin;
  // The reddest bit of the mouth, so that a lip showing through a beard is enough.
  const mouth = percentile(rednessIn(px, face, MOUTH), 0.97) - skin;
  if (![blur, nose, mouth].every(Number.isFinite)) return null;
  return { blur: round(blur, 2), nose: round(nose, 1), mouth: round(mouth, 1) };
}

/** Verdicts for the free beta. The strict gate keeps its own sharpness checks. */
export function evaluateClarity(m: ClarityMetrics | undefined, infant = false): { focus: AxisResult; covered: string | null } {
  if (!m) return { focus: { status: 'PASS', message: 'Focus not measured.' }, covered: null };
  const focus: AxisResult =
    m.blur >= CLARITY.blurFail
      ? { status: 'FAIL', value: m.blur, message: 'This photo is blurry, so the face is not clear. Hold the camera steady, tap the face to focus, and take the photo again.' }
      : m.blur >= CLARITY.blurWarn
        ? { status: 'WARNING', value: m.blur, message: 'The face looks a little soft. For a sharper photo, hold the camera steady and tap the face to focus.' }
        : { status: 'PASS', value: m.blur, message: 'The face is sharp.' };

  // A full beard can hide an adult's lips, so for adults the nose has to be covered too.
  const mouthCovered = m.mouth < CLARITY.covered && (infant || m.nose < CLARITY.covered);
  const covered = !mouthCovered
    ? null
    : infant
      ? "Your baby's mouth is covered. Take away the pacifier, or anything else in front of the face, and take the photo again."
      : 'Your nose and mouth are covered. Take off the mask, or anything else in front of the face, and take the photo again.';
  return { focus, covered };
}

// ── Blur ─────────────────────────────────────────────────────────────────────

/** A part of the face: from -1 = forehead, 0 = eyes, to 1 = chin; across from 0 = midline to 1 = edge of the cheek. */
interface Zone {
  from: number;
  to: number;
  across: number;
}

const EYES: Zone = { from: -0.32, to: 0.16, across: 0.78 };
const INNER_FACE: Zone = { from: -0.45, to: 0.8, across: 0.72 };
/** The share of a zone that counts as its clearest edges. */
const EDGES = 0.08;
/** The photo is compared with itself at these two amounts of extra blur. */
const LIGHT = 1;
const HEAVY = 2;

/**
 * Blur as the standard deviation of a Gaussian, in pixels of `px`. Extra blur takes much
 * away from a crisp edge and little from one that was already wide, so the ratio between
 * the two copies gives the width. Both directions are measured and the worse one counts,
 * because a shaking hand leaves the edges along the movement sharp.
 */
function blurOf(px: Pixels, face: FaceAxes): number {
  const { width: w, height: h } = px;
  const gray = new Float32Array(w * h);
  for (let p = 0, i = 0; p < gray.length; p++, i += px.channels) {
    gray[p] = 0.299 * px.data[i] + 0.587 * px.data[i + 1] + 0.114 * px.data[i + 2];
  }
  const light = gaussian(gray, w, h, LIGHT);
  const heavy = gaussian(gray, w, h, HEAVY);
  const cos = Math.cos(face.tilt), sin = Math.sin(face.tilt);

  const inZone = (zone: Zone) => {
    const across: Edges = { light: [], heavy: [] };
    const down: Edges = { light: [], heavy: [] };
    forEachPixel(w, h, face, zone, (i) => {
      for (const [copy, name] of [[light, 'light'], [heavy, 'heavy']] as const) {
        const gx = copy[i + 1] - copy[i - 1];
        const gy = copy[i + w] - copy[i - w];
        across[name].push((gx * cos + gy * sin) ** 2);
        down[name].push((gy * cos - gx * sin) ** 2);
      }
    });
    return Math.max(edgeWidth(across), edgeWidth(down));
  };
  // Closed eyes or dark glasses leave few edges in the first zone, a covered mouth few in
  // the second. One clear zone is enough to show that the photo is in focus.
  return Math.min(inZone(EYES), inZone(INNER_FACE));
}

/** Squared brightness steps in one direction, in the lightly and the heavily blurred copy. */
interface Edges {
  light: number[];
  heavy: number[];
}

function edgeWidth({ light, heavy }: Edges): number {
  if (heavy.length < 200) return Infinity;
  // Picked in the heavily blurred copy, where grain and compression are gone.
  const from = percentile(heavy, 1 - EDGES);
  let a = 0, b = 0;
  for (let i = 0; i < heavy.length; i++) {
    if (heavy[i] < from) continue;
    a += light[i];
    b += heavy[i];
  }
  // An edge of width s has a slope of 1 / sqrt(s² + blur²).
  const ratio = a / Math.max(b, 1e-9);
  return ratio > 1 ? Math.sqrt(Math.max(0, HEAVY ** 2 - ratio * LIGHT ** 2) / (ratio - 1)) : Infinity;
}

function gaussian(source: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const reach = Math.ceil(sigma * 3);
  const kernel = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma ** 2)));
  const total = kernel.reduce((sum, k) => sum + k, 0);
  const pass = (from: Float32Array, step: number, length: number, placeOf: (i: number) => number) => {
    const to = new Float32Array(from.length);
    for (let i = 0; i < to.length; i++) {
      const place = placeOf(i);
      let sum = 0;
      for (let k = -reach; k <= reach; k++) {
        const inside = Math.min(length - 1, Math.max(0, place + k));
        sum += kernel[k + reach] * from[i + (inside - place) * step];
      }
      to[i] = sum / total;
    }
    return to;
  };
  return pass(pass(source, 1, w, (i) => i % w), w, h, (i) => Math.floor(i / w));
}

// ── Cover ────────────────────────────────────────────────────────────────────

const BRIDGE: Zone = { from: -0.22, to: 0.08, across: 0.14 };
const NOSE: Zone = { from: 0.28, to: 0.42, across: 0.13 };
const MOUTH: Zone = { from: 0.48, to: 0.82, across: 0.3 };

function rednessIn(px: Pixels, face: FaceAxes, zone: Zone): number[] {
  const found: number[] = [];
  forEachPixel(px.width, px.height, face, zone, (p) => {
    const i = p * px.channels;
    found.push(redness(px.data[i], px.data[i + 1], px.data[i + 2]));
  });
  return found;
}

/** CIELAB a*: above 0 is red, below 0 is green. Brightness hardly matters. */
function redness(r: number, g: number, b: number): number {
  const R = linear(r), G = linear(g), B = linear(b);
  return 500 * (labCurve((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047) - labCurve(0.2126 * R + 0.7152 * G + 0.0722 * B));
}

const linear = (v: number) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const labCurve = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

// ── Shared ───────────────────────────────────────────────────────────────────

function forEachPixel(w: number, h: number, face: FaceAxes, zone: Zone, visit: (p: number) => void): void {
  const cos = Math.cos(face.tilt), sin = Math.sin(face.tilt);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const dx = x - face.eyeX, dy = y - face.eyeY;
      const down = dy * cos - dx * sin;
      const v = down / (down < 0 ? face.toForehead : face.toChin);
      if (v >= zone.from && v <= zone.to && Math.abs(dx * cos + dy * sin) <= zone.across * face.halfWidth) visit(y * w + x);
    }
  }
}

/** NaN when there is nothing to pick from. */
function percentile(values: number[], share: number): number {
  const sorted = Float64Array.from(values).sort();
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] : NaN;
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
