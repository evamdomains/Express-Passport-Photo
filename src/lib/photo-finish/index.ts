import type { BiometricConfig, BiometricData } from '@/types/biometric';
import type { DocumentSpec } from '@/types/document';
import { faceAxes } from '@/lib/face/face-axes';
import { composePassportPhoto } from '@/lib/sharp-utils';
import { chooseCrop, findCuts, type CutOff } from './framing';
import { removeHalo } from './edges';
import { applyLight, planLight } from './light';
import { CORRECT_LIGHT, LARGER_OUTPUT, MAX_LEVEL_DEG } from './limits';
import { crownAboveEyes, openCutout, openUpload, renderJpeg } from './render';

/**
 * Turns a cut-out into the finished passport photo for the free flow. The paid flow
 * does not use this. So switching FREE_BETA off restores the old output for US and
 * baby photos, but Canadian ones still come through here while FREE_CANADIAN is on.
 */
export interface FinishInput {
  /** The uploaded photo, exactly as received (may carry an EXIF rotation). */
  original: Buffer;
  /** Transparent PNG of the person, upright, same framing as the upload. */
  cutout: Buffer;
  spec: DocumentSpec;
  cfg: BiometricConfig;
  /** Face measurements from the browser. Missing only if its face model failed. */
  biometric?: BiometricData;
}

export type FinishResult = { ok: true; jpeg: Buffer } | { ok: false; errors: string[] };

/** Below this a tilt can't be seen, and turning the photo would only soften it. */
const LEVEL_ENOUGH_DEG = 1;

export async function finishPassportPhoto({ original, cutout, spec: standard, cfg, biometric }: FinishInput): Promise<FinishResult> {
  const spec = { ...standard, ...LARGER_OUTPUT[standard.id] };

  // Without measurements there is nothing to frame by. Same plain crop as before.
  if (!biometric?.faceDetected) return { ok: true, jpeg: await composePassportPhoto(cutout, spec) };

  const photo = await openCutout(cutout, biometric, spec, cfg);
  const face = faceAxes(biometric, photo.width, photo.height);
  const tiltDeg = Math.abs((face.tilt * 180) / Math.PI);
  if (tiltDeg > MAX_LEVEL_DEG) return reject(TOO_TILTED);
  if (tiltDeg < LEVEL_ENOUGH_DEG) face.tilt = 0;

  // The top of the hair is never below the forehead, whatever a damaged cut-out says.
  const toCrown = Math.max(face.toForehead, (await crownAboveEyes(photo, face)) ?? 0);
  const framing = chooseCrop({ ...face, toCrown }, findCuts(photo, face), spec, cfg);
  if ('cutOff' in framing) return reject(`${cfg.infant ? "Your baby's" : 'Your'} ${CUT_OFF[framing.cutOff]}`);

  const upload = await openUpload(original, photo);
  const fix = CORRECT_LIGHT && planLight(photo, face, upload, biometric.eyesOpen);
  if (upload) removeHalo(photo, upload);
  if (fix) applyLight(photo, face, fix);

  return { ok: true, jpeg: await renderJpeg(photo, face, framing.crop, spec) };
}

const reject = (message: string): FinishResult => ({ ok: false, errors: [message] });

const TOO_TILTED = 'The head is tilted too far to one side. Hold it straight and take the photo again.';

/** Follows "Your" or "Your baby's". */
const CUT_OFF: Record<CutOff, string> = {
  top: 'head is cut off at the top of the photo. Hold the camera a little farther away and leave some space above the hair.',
  hair: 'hair, or something above it, does not fit in the photo. Wear tied-up hair lower, clear the space above the head, and take the photo again.',
  head: 'head is cut off at the side of the photo. Hold the camera a little farther away and keep the face in the middle.',
  side: 'shoulders are cut off at the side of the photo. Hold the camera a little farther away and include both shoulders.',
  bottom: 'shoulders are cut off at the bottom of the photo. Hold the camera a little farther away so the head and shoulders are both in the picture.',
};
