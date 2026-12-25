import sharp from 'sharp';
import type { BiometricConfig, BiometricData } from '@/types/biometric';
import type { DocumentSpec } from '@/types/document';
import type { FaceAxes } from '@/lib/face/face-axes';
import type { Pixels } from '@/lib/face/exposure-metrics';
import { measureCrownYNorm } from '@/lib/sharp-utils';
import type { Crop } from './framing';

/** Reading the cut-out in and writing the finished JPEG out. */

/**
 * Work at up to twice the finished size: enough to stay sharp, small enough to be
 * quick. For the larger Canadian photos that is simply the size of the upload, and a
 * lower limit would not be quicker: shrinking costs more time than it saves there.
 */
const WORKING_SCALE = 2;
/** High enough that skin shows no blocks, and well under the limits: 240 KB for US visas, 4 MB for Canada. */
const JPEG_QUALITY = 95;
/** The top of the hair is found to 1/400 of the photo height, so a small copy is enough. */
const CROWN_SCAN_HEIGHT = 800;

const raw = ({ width, height, channels }: Pixels) => ({ raw: { width, height, channels } });

export async function openCutout(cutout: Buffer, bio: BiometricData, spec: DocumentSpec, cfg: BiometricConfig): Promise<Pixels> {
  const { width = 1, height = 1 } = await sharp(cutout).metadata();
  const head = (bio.faceHeight * height) / bio.imageHeight;
  const largestHead = cfg.faceRatioMax * spec.heightPx;
  const scale = Math.min(1, (WORKING_SCALE * largestHead) / head);
  const { data, info } = await sharp(cutout)
    .ensureAlpha()
    .resize({ width: Math.max(1, Math.round(width * scale)) })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: 4 };
}

/**
 * The uploaded photo, upright and pixel for pixel on top of the cut-out. Null when
 * sharp can't read it (HEIC) or when it is not framed like the cut-out.
 */
export async function openUpload(original: Buffer, photo: Pixels): Promise<Pixels | null> {
  try {
    const { width = 0, height = 0, orientation = 1 } = await sharp(original).metadata();
    const shape = orientation > 4 ? height / width : width / height; // stored on its side
    if (Math.abs(shape / (photo.width / photo.height) - 1) > 0.02) return null;
    const { data } = await sharp(original)
      .rotate()
      .resize(photo.width, photo.height, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { data, width: photo.width, height: photo.height, channels: 3 };
  } catch {
    return null;
  }
}

/**
 * Distance from the eyes up to the top of the hair, with the head level. Uses the
 * paid flow's rule for where the hair starts, so both measure heads alike.
 */
export async function crownAboveEyes(photo: Pixels, face: FaceAxes): Promise<number | null> {
  const scale = Math.min(1, CROWN_SCAN_HEIGHT / photo.height);
  const { data, info } = await sharp(photo.data, raw(photo))
    .resize({ height: Math.round(photo.height * scale) })
    .rotate((-face.tilt * 180) / Math.PI, { background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .png({ compressionLevel: 1 })
    .toBuffer({ resolveWithObject: true });
  const crown = await measureCrownYNorm(data);
  if (crown == null) return null;
  // Rotating keeps the middle of the photo in the middle, so measure from there.
  const dx = face.eyeX - photo.width / 2, dy = face.eyeY - photo.height / 2;
  const eyesBelowMiddle = dy * Math.cos(face.tilt) - dx * Math.sin(face.tilt);
  return eyesBelowMiddle + ((0.5 - crown) * info.height) / scale;
}

/** Puts the person on white, levels the head, crops, and scales to the exact document size. */
export async function renderJpeg(photo: Pixels, face: FaceAxes, crop: Crop, spec: DocumentSpec): Promise<Buffer> {
  let picture = onWhite(photo);
  let eyeX = face.eyeX, eyeY = face.eyeY;

  if (face.tilt) {
    const cos = Math.cos(face.tilt), sin = Math.sin(face.tilt);
    const { data, info } = await sharp(picture.data, raw(picture))
      .affine([cos, sin, -sin, cos], { background: '#ffffff', interpolator: sharp.interpolators.bicubic })
      .raw()
      .toBuffer({ resolveWithObject: true });
    // The turned picture starts at its leftmost and topmost corner.
    eyeX = face.eyeX * cos + face.eyeY * sin - Math.round(Math.min(0, photo.height * sin));
    eyeY = face.eyeY * cos - face.eyeX * sin - Math.round(Math.min(0, -photo.width * sin));
    picture = { data, width: info.width, height: info.height, channels: 3 };
  }

  const window = {
    left: Math.round(eyeX + crop.left),
    top: Math.round(eyeY + crop.top),
    width: Math.round(crop.width),
    height: Math.round(crop.height),
  };
  const framed = cutWindow(picture, window);
  return sharp(framed.data, raw(framed))
    .resize(spec.widthPx, spec.heightPx, { fit: 'fill', kernel: 'lanczos3' })
    .jpeg({ quality: JPEG_QUALITY, chromaSubsampling: '4:4:4' })
    .withMetadata({ density: spec.dpi }) // also embeds the sRGB profile
    .toBuffer();
}

function onWhite(photo: Pixels): Pixels {
  const count = photo.width * photo.height;
  const data = new Uint8Array(count * 3);
  for (let p = 0, from = 0, to = 0; p < count; p++, from += 4, to += 3) {
    const alpha = photo.data[from + 3] / 255;
    for (let c = 0; c < 3; c++) data[to + c] = 255 + (photo.data[from + c] - 255) * alpha + 0.5;
  }
  return { data, width: photo.width, height: photo.height, channels: 3 };
}

/** Copies a window out of a picture. Where it reaches past the picture it stays white. */
function cutWindow(picture: Pixels, window: { left: number; top: number; width: number; height: number }): Pixels {
  const { left, top, width, height } = window;
  const data = new Uint8Array(width * height * 3).fill(255);
  const from = Math.max(0, left), to = Math.min(picture.width, left + width);
  for (let y = Math.max(0, top); y < Math.min(picture.height, top + height) && to > from; y++) {
    const row = picture.data.subarray((y * picture.width + from) * 3, (y * picture.width + to) * 3);
    data.set(row, ((y - top) * width + from - left) * 3);
  }
  return { data, width, height, channels: 3 };
}
