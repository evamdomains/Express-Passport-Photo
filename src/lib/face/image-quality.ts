import type { AxisResult, ImageQualityMetrics } from '@/types/biometric';
import { QUALITY } from './quality-config';

/**
 * Pure evaluator (no DOM/MediaPipe) that turns measured ImageQualityMetrics into
 * Sharpness / Face Quality / Eye Visibility verdicts. Unit-testable with
 * synthetic metrics.
 *
 * If metrics are unknown (`measured === false` — e.g. the canvas couldn't sample
 * pixels), the checks PASS rather than block a good photo: the geometric gate
 * still applies. We never fabricate a failure from missing data.
 */

export interface QualityChecks {
  sharpness: AxisResult;
  faceQuality: AxisResult;
  eyeVisibility: AxisResult;
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Limits for the light on the face. The numbers they judge come from measureExposure()
 * in ./exposure-metrics, and evaluateExposure() below is the only verdict, so the
 * browser gate and the server always agree. Set on the site's example photos and on
 * copies with other skin tones, beards, walls, lamps and shadows; not yet confirmed on
 * customers' photos.
 */
export const EXPOSURE = {
  darkPx: 45, // a face pixel (0–255) below this counts as "very dark"
  brightPx: 235, // above this counts as a blown highlight

  // Too dark, in stops against a normal photo. Skin tone doesn't matter: a well-lit face
  // of any tone has eyes above -1.1, and three stops too little light puts them below -2.1.
  eyesWarn: -1.7,
  eyesFail: -2.1,
  sceneDark: -0.9,
  brightFace: 95, // a face this bright (mean, 0–255) isn't too dark, whatever the rest says
  nearlyBlack: 35, // when no eye white can be seen, only a face darker than this is refused

  // Too bright. Very fair skin reaches 16% above `brightPx` in good light, so while the
  // eyes look normal it takes more.
  overWarnMean: 200,
  overFailMean: 218,
  overBlownWarn: 0.06, // blown-highlight fraction
  overBlownFail: 0.15,
  eyesBright: 1,
  fairBlownWarn: 0.18,
  fairBlownFail: 0.3,

  // Brightness of the face (mean, 0–255). Decides alone only for numbers that came without
  // the light on eyes and scene, as an older page sends them.
  underFailMean: 70,
  underWarnMean: 95,

  // Side light: |left−right| as a share of the face's own brightness, so dark and
  // light skin are judged alike. Measured on faces relit with a known lamp: evenly
  // lit ones score up to 0.18, one side getting 1.5× the light 0.15–0.20, 1.75×
  // 0.21–0.27, and 2×, where half the face clearly sits in shadow, 0.26–0.33.
  balanceWarn: 0.185,
  balanceFail: 0.22,

  // Share of the bare skin in deep shadow. Even light: up to 0.10, beards, fringes and
  // headscarves included. A strong lamp above or below 0.12–0.27, a cast shadow 0.12–0.55.
  shadowWarn: 0.11,
  shadowFail: 0.15,
} as const;

/**
 * Eyeglasses detection threshold. `glassesScore` is the ratio of strong-edge
 * density on the nose bridge (between the eyes) to smooth cheek skin: a glasses
 * bridge/frame is a hard edge that bare skin lacks, so the ratio spikes. The
 * cheek baseline normalizes for overall image sharpness, and the ROI sits
 * BETWEEN the eyes (not on the brows), so thick eyebrows / shadows don't trip it.
 * Conservative default — tune against real uploads.
 */
export const GLASSES = {
  // Variance-of-Laplacian ratio (nose bridge ÷ cheek) — used ONLY by the
  // heuristic fallback when the ONNX model is unavailable. A hard frame line
  // spikes the bridge variance; a bare bridge stays near the cheek (~1–1.5).
  failRatio: 2.0,
} as const;

/** Customer-facing eyeglasses rejection copy (shared by the model + heuristic). */
export const GLASSES_FAIL_MESSAGE =
  'Eyeglasses detected. Passport & visa photos require your eyes fully visible without glasses — please remove your glasses and retake or upload a new photo.';

/**
 * Eyeglasses verdict from the browser-measured nose-bridge edge ratio. PASS when
 * unmeasured (no face / sampling failed) — never fabricate a rejection.
 */
export function evaluateGlasses(m?: Pick<ImageQualityMetrics, 'measured' | 'glassesScore'>): AxisResult {
  if (!m || !m.measured || m.glassesScore == null) {
    return { status: 'PASS', message: 'Eyeglasses check not measured.' };
  }
  if (m.glassesScore >= GLASSES.failRatio) {
    return { status: 'FAIL', value: round(m.glassesScore), message: GLASSES_FAIL_MESSAGE };
  }
  return { status: 'PASS', value: round(m.glassesScore), message: 'No eyeglasses detected.' };
}

/**
 * The verdict on the light, for the browser gate and the server alike. PASS when
 * nothing was measured: a failure is never made up from missing data. A WARNING is
 * shown on photos we accept, so it advises and doesn't say that something is wrong.
 */
export function evaluateExposure(m?: Partial<ImageQualityMetrics>): AxisResult {
  if (!m || !m.measured || m.meanBrightness == null) {
    return { status: 'PASS', message: 'Exposure not measured.' };
  }
  const mean = m.meanBrightness;
  const oneSided = (m.lightingBalanceScore ?? 0) / Math.max(1, mean);
  const shadow = m.shadowScore ?? 0;

  // Most basic problem first: when two are equally bad, that is the one to fix.
  const problems = [
    {
      ...tooDark(m, mean),
      failing: 'The face is too dark (underexposed). Face a window or lamp and take the photo again.',
      advice: 'The photo is a little dark. Facing a window or lamp gives a safer photo.',
    },
    {
      ...tooBright(m, mean),
      failing: 'The face is too bright (overexposed). Turn off the flash or move away from the strong light, and take the photo again.',
      advice: 'The light on the face is a little strong. Softer light, without flash, gives a safer photo.',
    },
    {
      fail: oneSided > EXPOSURE.balanceFail,
      warn: oneSided > EXPOSURE.balanceWarn,
      failing: 'One side of the face is in shadow. Face a window or lamp so the light falls evenly on both sides, and take the photo again.',
      advice: 'One side of the face is a little darker than the other. Facing a window or lamp gives a safer photo.',
    },
    {
      fail: shadow > EXPOSURE.shadowFail,
      warn: shadow > EXPOSURE.shadowWarn,
      failing: 'There are deep shadows on the face. Face a window or lamp at eye level, with nothing covering the face, and take the photo again.',
      advice: 'There are light shadows on the face. Facing a window or lamp at eye level gives a safer photo.',
    },
  ];
  const failed = problems.find((p) => p.fail);
  const warned = problems.find((p) => p.warn);
  return {
    status: failed ? 'FAIL' : warned ? 'WARNING' : 'PASS',
    value: round(mean),
    message: failed?.failing ?? warned?.advice ?? 'Face exposure looks good.',
  };
}

type Light = Partial<ImageQualityMetrics>;

/**
 * Dark skin is not a dark photo, so the whites of the eyes decide. They never refuse
 * alone, since lashes or a frown can shade them: the scene has to be dark as well, or,
 * with a bright window behind the person, the face.
 */
function tooDark({ eyeLight, sceneLight }: Light, mean: number): { fail: boolean; warn: boolean } {
  if (sceneLight == null) return { fail: mean < EXPOSURE.underFailMean, warn: mean < EXPOSURE.underWarnMean };
  if (eyeLight == null) return { fail: mean < EXPOSURE.nearlyBlack, warn: false };
  if (mean >= EXPOSURE.brightFace) return { fail: false, warn: false };
  const darkScene = sceneLight < EXPOSURE.sceneDark;
  return {
    fail: eyeLight < EXPOSURE.eyesFail && (darkScene || mean < EXPOSURE.underFailMean),
    warn: eyeLight < EXPOSURE.eyesWarn && darkScene,
  };
}

/** Very fair skin is not a burnt-out photo either: there the eyes are not too bright. */
function tooBright({ eyeLight, overExposureScore: blown = 0 }: Light, mean: number): { fail: boolean; warn: boolean } {
  if (eyeLight != null && eyeLight < EXPOSURE.eyesBright) {
    return { fail: blown > EXPOSURE.fairBlownFail, warn: blown > EXPOSURE.fairBlownWarn };
  }
  return {
    fail: mean > EXPOSURE.overFailMean || blown > EXPOSURE.overBlownFail,
    warn: mean > EXPOSURE.overWarnMean || blown > EXPOSURE.overBlownWarn,
  };
}

/**
 * @param opts.infant  Infant documents soften eye-visibility to a WARNING
 *                      (newborns can't always keep eyes wide/clear); adults FAIL.
 */
export function evaluateImageQuality(m?: ImageQualityMetrics, opts?: { infant?: boolean }): QualityChecks {
  if (!m || !m.measured) {
    return {
      sharpness: { status: 'PASS', message: 'Sharpness not measured.' },
      faceQuality: { status: 'PASS', message: 'Face quality not measured.' },
      eyeVisibility: { status: 'PASS', message: 'Eye visibility not measured.' },
    };
  }

  const sharpness: AxisResult =
    m.sharpnessScore < QUALITY.sharpnessFail
      ? { status: 'FAIL', value: round(m.sharpnessScore), message: 'Photo is too blurry. Please upload a sharper image.' }
      : m.sharpnessScore < QUALITY.sharpnessWarn
        ? { status: 'WARNING', value: round(m.sharpnessScore), message: 'Photo looks slightly soft — a sharper image is recommended.' }
        : { status: 'PASS', value: round(m.sharpnessScore), message: 'Photo is sharp.' };

  const faceQuality: AxisResult =
    m.faceQualityScore < QUALITY.faceQualityFail
      ? { status: 'FAIL', value: m.faceQualityScore, message: 'Face quality is insufficient for passport processing.' }
      : { status: 'PASS', value: m.faceQualityScore, message: 'Face quality is sufficient.' };

  const eyeVisibility: AxisResult =
    m.eyeSharpness < QUALITY.eyeSharpnessFail
      ? {
          status: opts?.infant ? 'WARNING' : 'FAIL',
          value: round(m.eyeSharpness),
          message: opts?.infant
            ? 'Eyes look unclear — for infants this is allowed, but a clearer photo is preferred.'
            : 'Eyes are not clearly visible. Please upload a clearer photo.',
        }
      : { status: 'PASS', value: round(m.eyeSharpness), message: 'Eyes are clearly visible.' };

  return { sharpness, faceQuality, eyeVisibility };
}
