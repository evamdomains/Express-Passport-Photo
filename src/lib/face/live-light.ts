import type { BiometricData } from '@/types/biometric';
import { exposureBox, measureExposure, sideLight, type ExposureMetrics, type Pixels } from './exposure-metrics';
import { faceAxes } from './face-axes';

/**
 * How the light falls on the face in one video frame. Pure pixel maths (no DOM),
 * so it can be tested in Node on real photos.
 */
export interface FaceLight {
  /** Measured by the final check's own code, so it gives the same answer live as on the finished photo. */
  quality: ExposureMetrics & { measured: true };
  /**
   * Which side the light comes from, in stops (1 = twice as much). Above 0 the side
   * of the face on the frame's right is brighter, below 0 the one on its left.
   */
  side: number;
  /** Brightness (0..255) of the whole picture. Tells a dark room from dark skin. */
  scene: number;
}

/** @param frame the whole video frame, not mirrored, at any size. */
export function measureFaceLight(frame: Pixels, bio: BiometricData): FaceLight | undefined {
  const box = exposureBox(bio);
  if (!box) return undefined;
  const { data, width, height, channels } = frame;

  // Cut out the face and its surroundings. `box` is in pixels of the full-size video.
  const scale = width / bio.imageWidth;
  const left = Math.floor(box.left * scale), top = Math.floor(box.top * scale);
  const w = Math.min(width - left, Math.round(box.width * scale));
  const h = Math.min(height - top, Math.round(box.height * scale));
  const part = new Uint8ClampedArray(w * h * channels);
  for (let y = 0; y < h; y++) {
    const row = ((top + y) * width + left) * channels;
    part.set(data.subarray(row, row + w * channels), y * w * channels);
  }
  const exposure = measureExposure({ data: part, width: w, height: h, channels }, bio);
  if (!exposure) return undefined;

  // A sparse sample is plenty for one average; the odd step avoids lining up with rows.
  let scene = 0, sampled = 0;
  for (let i = 0; i < width * height * channels; i += 37 * channels) {
    scene += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    sampled++;
  }

  return {
    quality: { ...exposure, measured: true },
    side: sideLight(frame, faceAxes(bio, width, height)),
    scene: scene / sampled,
  };
}
