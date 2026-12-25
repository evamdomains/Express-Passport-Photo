import type { BiometricData } from '@/types/biometric';
import type { ExposureAnalysis } from '@/types/order';
import { colourRoi } from './face-region';
import { EXPOSURE_BOX_WIDTH, exposureBox, measureExposure } from './face/exposure-metrics';
import { evaluateExposure } from './face/image-quality';

/**
 * Exposure analysis of the face. Detects under/over-exposure, light from one side,
 * and deep facial shadows on the uploaded image, before PhotoRoom. The surroundings
 * only help to tell a dark photo from dark skin. ENFORCED: the caller rejects the
 * photo (no PhotoRoom) when this returns FAIL and shows `reason` to the visitor.
 *
 * The measurement and the verdict are the browser gate's own, so a photo that
 * passes in the browser passes here too.
 */

function skip(reason: string): ExposureAnalysis {
  return {
    brightnessScore: null, shadowScore: null, underExposureScore: null,
    overExposureScore: null, lightingBalanceScore: null, status: 'PASS', reason,
  };
}

/** @param W,H size of the upright photo, which is what the browser measured. */
export async function analyzeExposure(buffer: Buffer, bio: BiometricData | undefined, W: number, H: number): Promise<ExposureAnalysis> {
  const face = bio && { ...bio, imageWidth: W, imageHeight: H };
  const box = face && exposureBox(face);
  if (!box) return skip('No face — exposure not analyzed.');
  const pixels = await colourRoi(buffer, box, EXPOSURE_BOX_WIDTH);
  const metrics = pixels && measureExposure(pixels, face);
  if (!metrics) return skip('Face region could not be sampled — exposure not analyzed.');

  const verdict = evaluateExposure({ ...metrics, measured: true });
  return {
    brightnessScore: metrics.meanBrightness,
    shadowScore: metrics.shadowScore,
    underExposureScore: metrics.underExposureScore,
    overExposureScore: metrics.overExposureScore,
    lightingBalanceScore: metrics.lightingBalanceScore,
    status: verdict.status,
    reason: verdict.message,
  };
}
