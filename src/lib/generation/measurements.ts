import sharp from 'sharp';
import type { BiometricData } from '@/types/biometric';

/**
 * The browser measures the face, so anyone can send made-up numbers. The gate only
 * compares them with its limits. This checks that they are complete, agree with each
 * other and can belong to this very photo. Otherwise the steps after it would look at
 * the wrong part of the picture, or enlarge it until the server runs out of memory.
 */

const NEEDED = [
  'faceCount', 'imageWidth', 'imageHeight', 'crownY', 'chinY', 'faceHeight', 'faceWidth',
  'faceCenterXNorm', 'eyeCenterYNorm', 'faceHeightNorm', 'yaw', 'pitch', 'roll',
] as const satisfies readonly (keyof BiometricData)[];

/** The browser sends at most 2400 × 2400. A small file can unpack to far more than that. */
const MAX_PIXELS = 25_000_000;
/** Cheek to cheek as a share of crown to chin. The faces in the test photos are 0.60 to 0.86. */
const NARROWEST = 0.3;
const WIDEST = 1.5;
/** The same length measured in two ways may differ this much, as a share of the photo height. */
const ROUNDING = 0.01;

export async function measurementsFitPhoto(photo: Buffer, bio: BiometricData): Promise<boolean> {
  // JSON turns NaN into null, and null passes for 0 in a comparison: a perfectly straight head.
  if (!NEEDED.every((key) => Number.isFinite(bio[key]))) return false;

  const size = await uprightSize(photo);
  if (!size || size.width * size.height > MAX_PIXELS) return false;
  if (bio.imageWidth !== size.width || bio.imageHeight !== size.height) return false;

  const agree = (a: number, b: number) => Math.abs(a - b) <= ROUNDING * size.height;
  const eyeY = bio.eyeCenterYNorm * size.height;
  const shape = bio.faceWidth / bio.faceHeight;
  return (
    bio.faceHeight > 0 &&
    agree(bio.faceHeight, bio.chinY - bio.crownY) &&
    agree(bio.faceHeight, bio.faceHeightNorm * size.height) &&
    eyeY > bio.crownY && eyeY < bio.chinY &&
    bio.faceCenterXNorm >= 0 && bio.faceCenterXNorm <= 1 &&
    shape >= NARROWEST && shape <= WIDEST
  );
}

/** Reads only the start of the file. Null when sharp can't read it. */
async function uprightSize(photo: Buffer): Promise<{ width: number; height: number } | null> {
  try {
    const { width = 0, height = 0, orientation = 1 } = await sharp(photo).metadata();
    return orientation > 4 ? { width: height, height: width } : { width, height }; // stored on its side
  } catch {
    return null;
  }
}
