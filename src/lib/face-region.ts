import sharp from 'sharp';
import type { BiometricData } from '@/types/biometric';
import type { Pixels } from './face/exposure-metrics';

/**
 * Shared helpers to isolate the FACE region (using the MediaPipe biometric) and
 * read its raw pixels. Used by the exposure + blur analyzers so they ignore the
 * background entirely.
 *
 * Reads RAW pixels of the extracted region — Sharp's `.stats()` ignores a prior
 * `.extract()` and would report whole-image statistics.
 *
 * Phones store most portrait photos sideways with a note (EXIF) to turn them. The
 * browser measured the face on the upright photo, so `.rotate()` has to come first
 * or the box lands on the wrong part of the picture.
 */

export interface PxBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface GrayRoi {
  data: Buffer; // single-channel, length = w*h
  w: number;
  h: number;
}

const clampInt = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));

/** Face bounding box (crown→chin) in pixels, clamped to the image, or null. */
export function faceBoxPx(bio: BiometricData | undefined, W: number, H: number): PxBox | null {
  if (!bio?.faceDetected || W < 1 || H < 1) return null;
  const fw = Math.max(8, bio.faceWidth);
  const left = clampInt(bio.faceCenterXNorm * W - fw / 2, 0, W - 1);
  const top = clampInt(bio.crownY, 0, H - 1);
  const width = Math.min(W - left, Math.max(8, Math.round(fw)));
  const height = Math.min(H - top, Math.max(8, Math.round(bio.chinY - bio.crownY)));
  if (width < 8 || height < 8) return null;
  return { left, top, width, height };
}

/** Extract a box and return its raw grayscale pixels (optionally downscaled to fit `maxW`). */
export async function grayRoi(buffer: Buffer, box: PxBox, maxW?: number): Promise<GrayRoi | null> {
  try {
    let pipeline = sharp(buffer).rotate().extract(box).greyscale();
    if (maxW && box.width > maxW) pipeline = pipeline.resize(maxW, maxW, { fit: 'inside' });
    const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
    if (!data.length) return null;
    return { data, w: info.width, h: info.height };
  } catch {
    return null;
  }
}

/** Extract a box as sRGB pixels, at most `maxW` wide. Null if sharp can't read the file (HEIC). */
export async function colourRoi(buffer: Buffer, box: PxBox, maxW: number): Promise<Pixels | null> {
  try {
    const { data, info } = await sharp(buffer)
      .rotate()
      .extract(box)
      .resize({ width: maxW, withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height, channels: 3 };
  } catch {
    return null;
  }
}
