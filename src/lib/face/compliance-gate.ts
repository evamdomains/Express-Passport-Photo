import type { AxisResult, BiometricConfig, BiometricData, ImageQualityMetrics } from '@/types/biometric';
import type { DocumentSpec } from '@/types/document';
import { getBiometricConfig } from './biometric-config';
import { computeCrop, evaluate } from './PassportComplianceEngine';
import { evaluateImageQuality, evaluateExposure, evaluateGlasses, GLASSES_FAIL_MESSAGE } from './image-quality';
import { evaluateBabyGate } from './baby-gate';
import {
  evaluateBabyEyes,
  evaluateBabyMouth,
  evaluateBabyExpression,
  evaluateBabyHeadTilt,
  evaluateBabyHeadRotation,
} from './baby-compliance';
import type { ObjectsAndObstruction } from './object-compliance';
import type { GlassesResult } from './GlassesDetector';
import { faceAxes } from './face-axes';
import { evaluateClarity } from './face-clarity';
import { evaluateFacing } from './facing';
import { EYE_LINE_MARGIN, HEAD_SIZE_MARGIN, MAX_LEVEL_DEG, MAX_SHIFT } from '@/lib/photo-finish/limits';

/**
 * Pre-PhotoRoom compliance gate — STRICT.
 *
 * A photo must NEVER pass on landmark geometry alone. The gate validates BOTH
 * geometric correctness AND visual image quality + object cleanliness, in this
 * order (stops at the first FAIL):
 *
 *   Face Detected → Single Face → Sharpness → Face Quality → Eye Visibility →
 *   Object Detection → Face Obstruction → Face Size → Eye Position →
 *   Mouth Position → Head Position
 *
 * All ratios/rules come from DOCUMENT_RULES via getBiometricConfig, identically
 * for every document type. Nothing here calls PhotoRoom; the caller only
 * proceeds to /api/process-photo when `passed` is true.
 *
 * The free beta measures all of this too, but passes `mayBlock` so that only
 * problems the software cannot fix reject the photo (BETA_BLOCKING_CHECKS in
 * src/config/features.ts).
 */

export type GateStatus = 'PASS' | 'WARNING' | 'FAIL';

export interface GateCheck {
  key:
    | 'face'
    | 'single'
    | 'exposure'
    | 'glasses'
    | 'sharpness'
    | 'quality'
    | 'eyeVisibility'
    | 'objects'
    | 'hands'
    | 'extraPerson'
    | 'obstruction'
    | 'dof'
    | 'size'
    | 'eyes'
    | 'mouth'
    | 'expression'
    | 'head'
    | 'headTilt'
    | 'headRotation';
  label: string;
  status: GateStatus;
  message: string;
}

export interface GateResult {
  checks: GateCheck[];
  passed: boolean;
}

/** Extra signals measured from the actual pixels / object detector (browser). */
export interface GateExtras {
  quality?: ImageQualityMetrics;
  objects?: ObjectsAndObstruction;
  /** Sharpest detected-object ROI variance-of-Laplacian (baby depth-of-field check). */
  objectSharpness?: number | null;
  /** AI eyeglasses verdict (ONNX model). Preferred over the heuristic when present. */
  glasses?: GlassesResult;
}

// Face size is AUTO-CORRECTED by the target-ratio scaler, so we never reject a
// photo just because its uploaded ratio is outside the document range. The
// only size rejections are GENUINELY UNRECOVERABLE cases:
//   • too small  — would have to be enlarged past acceptable quality.
//   • too large / cut off — the face fills the frame, leaving no head-room or
//     margin for the scaler to seat the head against.
const MAX_UPSCALE = 3.0;
const MAX_FACE_FILL = 0.95;

/**
 * How large the head is next to the largest one that still fits: 1 = the closest crop
 * the document allows just reaches the edge of the photo. Beyond that edge the body is
 * cut off and the finisher has to refuse the photo, but it can only see that once the
 * background has been removed, which costs money.
 */
function closeness(bio: BiometricData, spec: DocumentSpec, cfg: BiometricConfig): { side: number; bottom: number } {
  const height = bio.faceHeight / (cfg.faceRatioMax - HEAD_SIZE_MARGIN);
  const width = (height * spec.widthPx) / spec.heightPx;
  const toSide = Math.min(bio.faceCenterXNorm, 1 - bio.faceCenterXNorm) * bio.imageWidth;
  const toBottom = (1 - bio.eyeCenterYNorm) * bio.imageHeight;
  return {
    side: Math.max(width / bio.imageWidth, (width * (0.5 - MAX_SHIFT)) / toSide),
    bottom: (height * (1 - (cfg.eyeLineFromTopMax - EYE_LINE_MARGIN))) / toBottom,
  };
}
/** From here on it may still fit, but hair often reaches 10% higher than the crown estimated from the face. */
const MAYBE_TOO_CLOSE = 0.91;

// WARNING does not block checkout — only a FAIL does.
const finalize = (checks: GateCheck[]): GateResult => ({
  checks,
  passed: checks.every((c) => c.status !== 'FAIL'),
});

/**
 * What to say when a check warns instead of rejecting, for the checks whose own
 * message is a verdict and doesn't tell the visitor what to do.
 */
const ADVICE: Partial<Record<GateCheck['key'], string>> = {
  glasses: 'It looks like there are glasses in this photo. Please take it without them.',
  extraPerson: 'Someone else is in the photo. Only the baby should be visible.',
};

/**
 * Free beta: when the head is at an angle, that is the reason to give. The light, the
 * focus and the size can't be judged well then, so they are only advice for the next photo.
 */
const SECOND_TO_ANGLE: ReadonlySet<GateCheck['key']> = new Set(['exposure', 'obstruction', 'size']);
/** Free beta: from this confidence on, an object in front of the face is certainly there. */
const SURE_OBJECT = 0.5;
/** Free beta: what the photo is judged and cropped by. A missing one would pass every "is it too large?" below. */
const MUST_BE_MEASURED = [
  'chinY', 'faceHeight', 'faceWidth', 'faceCenterXNorm', 'eyeCenterYNorm', 'faceHeightNorm', 'yaw', 'pitch', 'roll',
] as const satisfies readonly (keyof BiometricData)[];
/** The face model also guesses at parts it can't see, so a face may reach this far past the photo by mistake. */
const OUTSIDE = 0.02;

/** Free beta: is any part of the face hidden for certain? */
function evaluateCover(bio: BiometricData, extras: GateExtras | undefined, infant: boolean): AxisResult {
  const whose = infant ? "your baby's" : 'the';
  const hidden = (message: string): AxisResult => ({ status: 'FAIL', message });

  // People are left out: the detector often finds the visitor's own body a second time.
  const object = extras?.objects?.detectedObjects.find((o) => o.overlapsFace && o.kind !== 'person' && o.confidence >= SURE_OBJECT);
  if (object) {
    return hidden(`Something covers part of ${whose} face (${object.label.toLowerCase()}). Keep the whole face visible and take the photo again.`);
  }
  if (bio.eyePixelVisibility?.status === 'FAIL' || bio.eyeOcclusion?.status === 'FAIL') {
    return hidden("Your eyes can't be seen clearly. Take off dark glasses, move hair away from your eyes, and take the photo again.");
  }
  const { covered } = evaluateClarity(extras?.quality?.clarity, infant);
  if (covered) return hidden(covered);

  const halfWidth = bio.faceWidth / bio.imageWidth / 2;
  const chin = bio.chinY / bio.imageHeight;
  const beyond = Math.max(
    halfWidth - bio.faceCenterXNorm, bio.faceCenterXNorm + halfWidth - 1, // sides
    bio.faceHeightNorm - chin, chin - 1, // top and bottom
  );
  if (beyond > OUTSIDE) return hidden(`Part of ${whose} head is outside the photo. Hold the camera a little farther away and take the photo again.`);
  return { status: 'PASS', message: 'Face is fully visible.' };
}

/**
 * @param mayBlock Free beta: the only checks that may reject the photo. A FAIL on
 *   any other check becomes a WARNING and the gate carries on to the end. A tilted
 *   head counts as straight, unless it is tilted too far to be levelled later.
 *   Leave this out for the strict gate, where every FAIL stops.
 */
export function buildGateChecks(
  bio: BiometricData,
  spec: DocumentSpec,
  extras?: GateExtras,
  mayBlock?: ReadonlySet<GateCheck['key']>,
): GateResult {
  const cfg = getBiometricConfig(spec);
  const checks: GateCheck[] = [];

  // The beta's own rule for turning and nodding.
  const facing = mayBlock && evaluateFacing(bio, cfg.infant);
  // The beta levels a small tilt when it finishes the photo, so there a tilt only
  // counts when it is too large for that. This has to be the finisher's own angle
  // (`bio.roll` reads too low on a portrait photo), or a photo could pass here and be
  // refused after its background was removed.
  const tiltDeg = (faceAxes(bio, bio.imageWidth, bio.imageHeight).tilt * 180) / Math.PI;
  const tooTilted = !!mayBlock && !(Math.abs(tiltDeg) <= MAX_LEVEL_DEG);
  const atAnAngle = tooTilted || (!!facing && facing.status === 'FAIL');

  // Push a check; if it FAILs, stop the whole gate (return the prefix).
  let stopped = false;
  const push = (c: GateCheck): boolean => {
    if (c.status === 'FAIL' && mayBlock && (!mayBlock.has(c.key) || (atAnAngle && SECOND_TO_ANGLE.has(c.key)))) {
      c = { ...c, status: 'WARNING', message: ADVICE[c.key] ?? c.message };
    }
    checks.push(c);
    if (c.status === 'FAIL') stopped = true;
    return stopped;
  };

  // 1 — Face detected. Always stops: without a face there is nothing left to check.
  if (!bio.faceDetected) {
    checks.push({ key: 'face', label: 'Face Detected', status: 'FAIL', message: 'No face detected. Please upload a clear photo showing your face.' });
    return finalize(checks);
  }
  if (mayBlock && !MUST_BE_MEASURED.every((key) => Number.isFinite(bio[key]))) {
    checks.push({ key: 'face', label: 'Face Detected', status: 'FAIL', message: "We couldn't measure the face in this photo. Look straight into the camera in even light and take the photo again." });
    return finalize(checks);
  }
  push({ key: 'face', label: 'Face Detected', status: 'PASS', message: 'Face detected.' });

  // 2 — Single face
  const single: GateCheck =
    bio.faceCount > 1
      ? { key: 'single', label: 'Single Face', status: 'FAIL', message: 'Multiple faces detected. Only one person is allowed in the photo.' }
      : { key: 'single', label: 'Single Face', status: 'PASS', message: 'One person detected.' };
  if (push(single)) return finalize(checks);

  // 3 — Exposure (face-region lighting). Universal for EVERY document type; a
  // FAIL stops the gate so PhotoRoom is never called on a badly-lit photo.
  const exposure = evaluateExposure(extras?.quality);
  if (push({ key: 'exposure', label: 'Exposure', status: exposure.status, message: exposure.message })) return finalize(checks);

  // 4 — Eyeglasses. Universal for EVERY document type; a FAIL stops the gate so
  // PhotoRoom is never called on a photo where the subject is wearing glasses.
  // Prefer the AI model verdict (extras.glasses); fall back to the heuristic
  // (quality.glassesScore) when the model wasn't run / was unavailable.
  const glasses = extras?.glasses
    ? extras.glasses.detected
      ? { status: 'FAIL' as const, message: GLASSES_FAIL_MESSAGE }
      : { status: 'PASS' as const, message: 'No eyeglasses detected.' }
    : evaluateGlasses(extras?.quality);
  if (push({ key: 'glasses', label: 'No Eyeglasses', status: glasses.status, message: glasses.message })) return finalize(checks);

  // The beta has its own answer to "can the face be made out?". The scores the strict
  // gate uses take smooth skin for blur, so there they are left out altogether.
  const infant = !!cfg.infant;
  const readable = !atAnAngle && computeCrop(bio, spec, cfg).upscale <= MAX_UPSCALE; // else that is the reason
  const focus = mayBlock && evaluateClarity(readable ? extras?.quality?.clarity : undefined, infant).focus;
  const cover = mayBlock && evaluateCover(bio, extras, infant);
  const quality = mayBlock ? undefined : extras?.quality;

  if (cfg.infant) {
    // ── STRICT US Baby Passport gate (baby docs ONLY) ──
    // Replaces the generic quality/object checks with 7 strict layers: any
    // object/hand/extra person/occlusion, a blurry face or eyes, or an
    // object sharper than the face all FAIL.
    const layers = evaluateBabyGate({
      quality,
      detectedObjects: extras?.objects?.detectedObjects,
      objectSharpness: extras?.objectSharpness ?? null,
      faceCount: bio.faceCount,
    });
    for (const layer of layers) {
      const { status, message } = (layer.key === 'quality' && focus) || (layer.key === 'obstruction' && cover) || layer;
      if (push({ key: layer.key, label: layer.label, status, message })) return finalize(checks);
    }
  } else {
    // 3 — Sharpness (variance of Laplacian; pixel-based, NOT landmarks)
    const q = evaluateImageQuality(quality, { infant: cfg.infant });
    const sharpness = focus || q.sharpness;
    if (push({ key: 'sharpness', label: 'Sharpness', status: sharpness.status, message: sharpness.message })) return finalize(checks);

    // 4 — Face quality (sharpness + contrast + edge density)
    if (push({ key: 'quality', label: 'Face Quality', status: q.faceQuality.status, message: q.faceQuality.message })) return finalize(checks);

    // 5 — Eye visibility (eye-ROI sharpness)
    if (push({ key: 'eyeVisibility', label: 'Eye Visibility', status: q.eyeVisibility.status, message: q.eyeVisibility.message })) return finalize(checks);

    // 6 — Object detection (YOLOv8 Nano + Hands) — overlap-driven for adults
    const obj = extras?.objects;
    if (obj) {
      // Beta visitors read this as advice, so leave out the raw score.
      const score = (n: number) => (mayBlock ? '' : ` ${n.toFixed(2)}`);
      const detail =
        obj.detectedObjects && obj.detectedObjects.length > 0
          ? ` Detected: ${obj.detectedObjects.map((d) => `${d.label}${score(d.confidence)}${d.overlapsFace ? ' (over face)' : ''}`).join(', ')}.`
          : '';
      if (push({ key: 'objects', label: 'Object Detection', status: obj.objects.status, message: obj.objects.reason + detail }))
        return finalize(checks);
    } else {
      push({ key: 'objects', label: 'Object Detection', status: 'PASS', message: 'No prohibited objects detected.' });
    }
    // 7 — Face obstruction (object covering the face / face out of frame)
    const obstruction = cover || (obj
      ? { status: obj.obstruction.status, message: obj.obstruction.reason }
      : { status: 'PASS' as const, message: 'Face is fully visible.' });
    if (push({ key: 'obstruction', label: 'Face Obstruction', status: obstruction.status, message: obstruction.message })) return finalize(checks);
  }

  // 8 — Face size (auto-scaled; fail only when genuinely unrecoverable). Sizing
  // is NEVER relaxed for babies — same biometric requirement as adults.
  const crop = computeCrop(bio, spec, cfg);
  const tooSmall = crop.upscale > MAX_UPSCALE;
  const tooLarge = bio.faceHeightNorm >= MAX_FACE_FILL;
  const close = closeness(bio, spec, cfg);
  if (tooSmall || tooLarge) {
    const measured = Math.round(bio.faceHeightNorm * 100);
    let message: string;
    if (tooLarge) {
      message = `Face is too large / cut off (about ${measured}% of the frame). Move farther from the camera so the whole head and some margin are visible.`;
    } else if (bio.faceHeightNorm < 0.35) {
      message = `Face is too small in the photo (about ${measured}% of the frame). Move closer to the camera or upload a higher-resolution photo.`;
    } else {
      message = `This photo's resolution is too low to make a sharp print. The face size is fine (${measured}% of the frame) — please upload a larger, higher-resolution version of the same photo.`;
    }
    if (push({ key: 'size', label: 'Face Size', status: 'FAIL', message })) return finalize(checks);
  } else if (mayBlock && Math.max(close.side, close.bottom) > MAYBE_TOO_CLOSE) {
    // A baby is narrow, so beside it that edge can be plain background.
    const cutOff = close.bottom > 1 || (!infant && close.side > 1);
    const check: GateCheck = cutOff
      ? { key: 'size', label: 'Face Size', status: 'FAIL', message: 'The camera is too close, so the shoulders are cut off. Hold it farther away, so the head and both shoulders are in the picture, and take the photo again.' }
      : { key: 'size', label: 'Face Size', status: 'WARNING', message: 'The camera looks too close. Hold it a little farther away, so the head and both shoulders are in the picture.' };
    if (push(check)) return finalize(checks);
  } else {
    push({ key: 'size', label: 'Face Size', status: 'PASS', message: `Face size OK (auto-scaled to ${Math.round(cfg.targetRatio * 100)}%).` });
  }

  // Turning and nodding have their own rule there too (facing.ts), so the engine below
  // gets a straight head and judges the eyes and the mouth alone.
  const pose: BiometricData = mayBlock ? { ...bio, yaw: 0, pitch: 0, roll: 0, headTilt: 0 } : bio;

  // 9+ — Eyes / mouth / expression / head: DEDICATED engine per age group. Babies
  // use realistic infant rules (baby-compliance.ts); adults use evaluate().
  if (cfg.infant) {
    const eyes = evaluateBabyEyes(bio);
    if (push({ key: 'eyes', label: 'Eye Openness', status: eyes.status, message: eyes.message })) return finalize(checks);

    const mouth = evaluateBabyMouth(bio);
    if (push({ key: 'mouth', label: 'Mouth', status: mouth.status, message: mouth.message })) return finalize(checks);

    const expression = evaluateBabyExpression(bio);
    if (push({ key: 'expression', label: 'Expression', status: expression.status, message: expression.message })) return finalize(checks);

    const tilt = tooTilted
      ? { status: 'FAIL' as const, message: "Your baby's head is tilted too far to one side. Hold your baby a little more upright and take the photo again." }
      : evaluateBabyHeadTilt(pose);
    if (push({ key: 'headTilt', label: 'Head Tilt', status: tilt.status, message: tilt.message })) return finalize(checks);

    const rotation = facing || evaluateBabyHeadRotation(bio);
    if (push({ key: 'headRotation', label: 'Head Rotation', status: rotation.status, message: rotation.message })) return finalize(checks);

    return finalize(checks);
  }

  // Adult eye/mouth/head compliance. `bio.gaze` (measured by the EyeGazeEstimator
  // in the browser) is passed through so Eye Position gates on document gaze rules.
  const report = evaluate(pose, spec, cfg, undefined, bio.gaze);

  // 9 — Eye position (open + level + gaze)
  const eyes = report.eyeAlignment;
  if (push({ key: 'eyes', label: 'Eye Position', status: eyes.status, message: eyes.message })) return finalize(checks);

  // 10 — Mouth (strict: no visible teeth / open mouth)
  if (push({ key: 'mouth', label: 'Mouth Position', status: report.mouth.status, message: report.mouth.message })) return finalize(checks);

  // 11 — Head position (yaw / pitch / roll)
  const head = facing && tooTilted
    ? { status: 'FAIL' as const, message: 'Your head is tilted too far to one side. Hold it straight and take the photo again.' }
    : facing || report.headPosition;
  if (push({ key: 'head', label: 'Head Position', status: head.status, message: head.message })) return finalize(checks);

  return finalize(checks);
}

/** Canonical ordered labels (so the UI can show pending rows for unreached steps). */
export const GATE_STEP_LABELS: { key: GateCheck['key']; label: string }[] = [
  { key: 'face', label: 'Face Detected' },
  { key: 'single', label: 'Single Face' },
  { key: 'exposure', label: 'Exposure' },
  { key: 'glasses', label: 'No Eyeglasses' },
  { key: 'sharpness', label: 'Sharpness' },
  { key: 'quality', label: 'Face Quality' },
  { key: 'eyeVisibility', label: 'Eye Visibility' },
  { key: 'objects', label: 'Object Detection' },
  { key: 'obstruction', label: 'Face Obstruction' },
  { key: 'size', label: 'Face Size' },
  { key: 'eyes', label: 'Eye Position' },
  { key: 'mouth', label: 'Mouth Position' },
  { key: 'head', label: 'Head Position' },
];

/** Ordered labels for the STRICT US Baby Passport gate (baby docs only). */
export const BABY_STEP_LABELS: { key: GateCheck['key']; label: string }[] = [
  { key: 'face', label: 'Face Detected' },
  { key: 'single', label: 'Single Face' },
  { key: 'exposure', label: 'Exposure' },
  { key: 'glasses', label: 'No Eyeglasses' },
  { key: 'quality', label: 'Face Quality' },
  { key: 'eyeVisibility', label: 'Eye Visibility' },
  { key: 'objects', label: 'Object Detection' },
  { key: 'hands', label: 'Hands Detection' },
  { key: 'extraPerson', label: 'Extra Person Check' },
  { key: 'obstruction', label: 'Face Occlusion' },
  { key: 'dof', label: 'Depth of Field' },
  { key: 'size', label: 'Face Size' },
  { key: 'eyes', label: 'Eye Openness' },
  { key: 'mouth', label: 'Mouth' },
  { key: 'expression', label: 'Expression' },
  { key: 'headTilt', label: 'Head Tilt' },
  { key: 'headRotation', label: 'Head Rotation' },
];

/** Step labels for a document — the strict baby set for infant docs, else the standard set. */
export function gateStepLabels(spec: DocumentSpec): { key: GateCheck['key']; label: string }[] {
  return getBiometricConfig(spec).infant ? BABY_STEP_LABELS : GATE_STEP_LABELS;
}
