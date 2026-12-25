import sharp from 'sharp';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { getBiometricConfig } from '@/lib/face/biometric-config';
import { buildBiometrics, IDX, type LM } from '@/lib/face/landmarks';
import type { BiometricData } from '@/types/biometric';

/**
 * Draws a person whose size, tilt, colours and light are known exactly, and measures
 * finished photos from their pixels alone. The face measurements go through the
 * site's own buildBiometrics(), so its conventions are tested too.
 *
 * Positions on the person are in units of the distance from the eyes to the chin,
 * from the point between the eyes: x to the right of the picture, y down.
 */

export type RGB = [number, number, number];

export const SKIN: Record<string, RGB> = {
  light: [214, 178, 158],
  medium: [196, 150, 122],
  brown: [140, 96, 72],
  deep: [92, 62, 50],
};
const HAIR: RGB = [38, 28, 24];
const SHIRT: RGB = [40, 110, 60]; // the only green thing; it starts right at the chin
const IRIS: RGB = [30, 60, 150]; // the only blue thing
const EYE_WHITE: RGB = [178, 166, 163];
const HALF_FACE = 0.72;
const PUPIL = HALF_FACE * 0.46;

export interface Sitting {
  width?: number;
  height?: number;
  /** Eyes to chin in pixels, and where the point between the eyes is. */
  unit?: number;
  eyeX?: number;
  eyeY?: number;
  /** Degrees; positive = the eye on the right of the picture is lower. */
  tilt?: number;
  skin?: RGB;
  wall?: RGB;
  /** Top of the hair above the eyes. */
  hair?: number;
  /** How many times more light the left cheek gets than the right one. */
  sideLight?: number;
  /** Light on the whole scene: 1 = well exposed, 0.5 = one stop under. Per channel for tinted light. */
  light?: number | RGB;
  /** A careless background remover: outline pixels keep their share of the wall. */
  halo?: boolean;
}

export interface Portrait {
  original: Buffer;
  cutout: Buffer;
  biometric: BiometricData;
}

const prepared = new Map<string, Promise<Portrait>>();

/** Tests that ask for the same sitting share one photo: drawing it is the slow part. */
export function sit(sitting: Sitting = {}): Promise<Portrait> {
  const key = JSON.stringify(sitting);
  const photo = prepared.get(key) ?? draw(sitting);
  prepared.set(key, photo);
  return photo;
}

async function draw({
  width = 480, height = 640, unit = 88, eyeX = width / 2, eyeY = 267, tilt = 0,
  skin = SKIN.medium, wall = [226, 226, 223], hair = 1.25, sideLight = 1, light = 1, halo = false,
}: Sitting): Promise<Portrait> {
  const angle = (tilt * Math.PI) / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const scene = typeof light === 'number' ? [light, light, light] : light;

  // The bytes of each colour in 100 steps of side light, worked out once.
  const shades = new Map<RGB, RGB[]>();
  const lit = (colour: RGB, x: number): RGB => {
    const step = Math.round(100 * smooth((x / HALF_FACE + 0.7) / 1.4));
    const steps = shades.get(colour) ?? [];
    shades.set(colour, steps);
    return (steps[step] ??= colour.map((v, c) => toByte(toLinear(v) * sideLight ** (-step / 100) * scene[c])) as RGB);
  };

  // Drawn twice as large and shrunk, for the soft outline a real cut-out has.
  const W = width * 2, H = height * 2;
  const person = Buffer.alloc(W * H * 4);
  for (let row = 0; row < H; row++) {
    for (let column = 0; column < W; column++) {
      const dx = (column + 0.5) / 2 - eyeX, dy = (row + 0.5) / 2 - eyeY;
      const x = (dx * cos + dy * sin) / unit, y = (dy * cos - dx * sin) / unit;
      const colour = personAt(x, y, skin, hair);
      if (!colour) continue;
      const i = (row * W + column) * 4;
      person.set(lit(colour, x), i);
      person[i + 3] = 255;
    }
  }
  let cutout = await sharp(person, { raw: { width: W, height: H, channels: 4 } }).resize(width, height).png().toBuffer();
  const [r, g, b] = wall.map((v, c) => toByte(toLinear(v) * scene[c]));
  const original = await sharp(cutout).flatten({ background: { r, g, b } }).png().toBuffer();
  if (halo) cutout = await keepPixels(original, cutout);

  /** Position in the photo, 0..1, the way MediaPipe reports it. */
  const at = (x: number, y: number): LM => ({
    x: (eyeX + (x * cos - y * sin) * unit) / width,
    y: (eyeY + (x * sin + y * cos) * unit) / height,
  });
  return { original, cutout, biometric: measure(at, width, height) };
}

/** Cuts the person out of the photo without cleaning the outline, at the size of the given cut-out. */
export async function keepPixels(original: Buffer, cutout: Buffer): Promise<Buffer> {
  const { data: alpha, info } = await sharp(cutout).extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  const pixels = await sharp(original).resize(info.width, info.height).png().toBuffer();
  return sharp(pixels).joinChannel(alpha, { raw: { width: info.width, height: info.height, channels: 1 } }).png().toBuffer();
}

/** The same person from a better camera: larger, with far stronger grain than a real photo, down to the last pixel. */
export async function enlargeWithGrain(cutout: Buffer, times: number): Promise<Buffer> {
  const { width = 0 } = await sharp(cutout).metadata();
  const { data, info } = await sharp(cutout).resize({ width: width * times }).raw().toBuffer({ resolveWithObject: true });
  let seed = 1; // the same grain on every run
  for (let i = 0; i < data.length; i += 4) {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    const grain = ((seed >> 8) % 101) - 50;
    for (let c = 0; c < 3; c++) data[i + c] = Math.min(255, Math.max(0, data[i + c] + grain));
  }
  return sharp(data, { raw: info }).png({ compressionLevel: 1 }).toBuffer();
}

/** Colour of the person at a position, or null beside them. */
function personAt(x: number, y: number, skin: RGB, hair: number): RGB | null {
  const beside = Math.abs(x) - PUPIL;
  if (inOval(beside, y, 0.05, 0.05)) return IRIS;
  if (inOval(beside, y, 0.15, 0.058)) return EYE_WHITE;
  if (inOval(x, y - 0.06, HALF_FACE, 0.94)) return skin;
  if (y > 0.7 && Math.abs(x) < 0.45 + 1.6 * Math.sqrt(Math.min(1, Math.max(0, (y - 1.3) / 0.6)))) return SHIRT;
  const middle = (0.45 - hair) / 2;
  return inOval(x, y - middle, 0.85, hair + middle) ? HAIR : null;
}
const inOval = (x: number, y: number, halfWidth: number, halfHeight: number) => (x / halfWidth) ** 2 + (y / halfHeight) ** 2 < 1;

function measure(at: (x: number, y: number) => LM, width: number, height: number): BiometricData {
  const lm: LM[] = Array.from({ length: 478 }, () => at(0, 0));
  const place = (index: number, x: number, y: number) => (lm[index] = at(x, y));
  place(IDX.foreheadTop, 0, -0.8);
  place(IDX.chin, 0, 1);
  place(IDX.leftIris, -PUPIL, 0); // MediaPipe's 468 is the one on the left of the picture
  place(IDX.rightIris, PUPIL, 0);
  place(IDX.cheekRight, -HALF_FACE, 0.1);
  place(IDX.cheekLeft, HALF_FACE, 0.1);
  place(IDX.noseTip, 0, 0.45);
  place(IDX.lipInnerTop, 0, 0.65);
  place(IDX.lipInnerBottom, 0, 0.652);
  place(IDX.mouthCornerL, -0.25, 0.65);
  place(IDX.mouthCornerR, 0.25, 0.65);
  for (const [up, low, inner, outer, side] of [
    [IDX.rEyeUp, IDX.rEyeLow, IDX.rEyeIn, IDX.rEyeOut, -1],
    [IDX.lEyeUp, IDX.lEyeLow, IDX.lEyeIn, IDX.lEyeOut, 1],
  ]) {
    place(up, side * PUPIL, -0.05);
    place(low, side * PUPIL, 0.05);
    place(inner, side * (PUPIL - 0.15), 0);
    place(outer, side * (PUPIL + 0.15), 0);
  }
  return buildBiometrics(lm, undefined, undefined, width, height, 1, getBiometricConfig(DOCUMENT_SPECS.us_passport));
}

/** The finished photo, and where the head is in it, read from its pixels. */
export async function look(jpeg: Buffer) {
  const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const at = (x: number, y: number): RGB => {
    const i = (Math.round(y) * width + Math.round(x)) * 3;
    return [data[i], data[i + 1], data[i + 2]];
  };

  const blue: { x: number; y: number }[] = [];
  let top = -1;
  for (let y = 0, i = 0; y < height; y++) {
    let inked = 0;
    for (let x = 0; x < width; x++, i += 3) {
      if (data[i + 2] > data[i] + 35 && data[i + 2] > data[i + 1] + 25) blue.push({ x, y });
      if (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200) inked++;
    }
    if (top < 0 && inked > width * 0.02) top = y;
  }
  const centre = (points: typeof blue) => ({
    x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
    y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
  });
  const eyes = centre(blue);
  const left = centre(blue.filter((p) => p.x < eyes.x)), right = centre(blue.filter((p) => p.x >= eyes.x));
  let chin = Math.round(eyes.y);
  while (chin < height - 1 && at(eyes.x, chin)[1] <= at(eyes.x, chin)[0] + 20) chin++; // down to the green collar
  const unit = chin - eyes.y;

  // Above the collar nothing on the person is green, so green there is the old wall.
  let greenRim = 0;
  for (let i = 0; i < Math.round(eyes.y + unit * 0.7) * width * 3; i += 3) {
    if (data[i + 1] > data[i] + 8 && data[i + 1] > data[i + 2] + 8) greenRim++;
  }

  return {
    width,
    height,
    at,
    /** Average colour around a position on the person. */
    colour: (x: number, y: number): RGB => {
      const sum: RGB = [0, 0, 0];
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) at(eyes.x + x * unit + dx, eyes.y + y * unit + dy).forEach((v, c) => (sum[c] += v / 49));
      }
      return sum;
    },
    top,
    greenRim,
    headSize: (chin - top) / height,
    eyeLine: eyes.y / height,
    offCentre: (eyes.x - width / 2) / width,
    tilt: (Math.atan2(right.y - left.y, right.x - left.x) * 180) / Math.PI,
  };
}

/** Light at a cheek relative to the other one, in stops. */
export const stopsBetween = (a: RGB, b: RGB) => Math.log2(brightness(a) / brightness(b));
const brightness = ([r, g, b]: RGB) => 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);

function smooth(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}
const toLinear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const toByte = (l: number) => Math.min(255, Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055)));
