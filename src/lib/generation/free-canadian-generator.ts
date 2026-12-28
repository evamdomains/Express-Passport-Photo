import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { getBiometricConfig } from '@/lib/face/biometric-config';
import { buildGateChecks, type GateExtras } from '@/lib/face/compliance-gate';
import { analyzeExposure } from '@/lib/exposure-analysis';
import { analyzeClarity } from '@/lib/clarity-analysis';
import { takeDailyPhoto } from '@/lib/beta/daily-limit';
import { removeBackground } from '@/lib/photoroom';
import { finishPassportPhoto } from '@/lib/photo-finish';
import { measurementsFitPhoto } from '@/lib/generation/measurements';
import { FEATURES, freeFlowBlockingChecks, isFreeCanadianDocument, DEBUG_FREE_CANADIAN } from '@/config/features';
import type { BiometricData } from '@/types/biometric';

/**
 * FREE FLOW GENERATOR — fully ISOLATED from the premium pipeline. It started with
 * the Canadian documents; the free beta uses it for all five document types.
 *
 * The premium generation lives in /api/process-photo (orders, Supabase storage,
 * watermark/preview, tiled print sheet, PDF, Stripe, email). This module does NONE
 * of that. It reuses ONLY the shared primitives — the compliance gate, the
 * exposure and clarity analyzers and the PhotoRoom client — and the photo finisher, to turn an
 * uploaded photo into a single passport JPEG that is returned directly to the
 * browser for download.
 *
 * Deliberately absent here (and NOT imported): Stripe, Supabase storage, order
 * creation, signed URLs, email/Resend, watermark, preview, tiled sheet, PDF.
 */

export interface FreeCanadianInput {
  imageBuffer: Buffer;
  documentTypeId: string;
  biometric?: BiometricData;
  extras?: GateExtras;
  /** Request headers, which tell visitors apart for the daily allowance. */
  headers: Headers;
}

export type FreeCanadianResult =
  | { ok: true; jpeg: Buffer }
  /** `rejected`: this photo can't be used. `limited`: no free photos left today. */
  | { ok: false; outcome: 'rejected' | 'limited'; errors: string[] };

const NOT_MEASURED =
  "We couldn't measure the face in this photo, so the head size would be wrong. Please reload the page and try again, or use a different browser.";
const LIGHT_NOT_MEASURED = "We couldn't check the light on your face in this photo. Please try another photo.";
const FACE_NOT_READ = "We couldn't check whether the face is clear in this photo. Please try another photo.";

/**
 * Full free-flow pipeline, cheapest checks first so that a photo we can't use
 * costs nothing: gate → do the measurements fit this photo → light and focus on the
 * real pixels → daily allowance → PhotoRoom → finished JPEG. This is the testable
 * core the API route delegates to.
 */
export async function runFreeCanadianPipeline(input: FreeCanadianInput): Promise<FreeCanadianResult> {
  const { imageBuffer, documentTypeId, biometric, extras, headers } = input;

  const stop = (outcome: 'rejected' | 'limited', errors: string[]): FreeCanadianResult => {
    logFree(documentTypeId, { outcome, reason: errors[0], photoRoomUsed: false });
    return { ok: false, outcome, errors };
  };

  // This pipeline is flag-gated. Anything else is a routing bug.
  if (!isFreeCanadianDocument(documentTypeId)) {
    return stop('rejected', ['This document does not use the free flow.']);
  }
  const spec = DOCUMENT_SPECS[documentTypeId as keyof typeof DOCUMENT_SPECS];

  if (FEATURES.FREE_BETA && !biometric) return stop('rejected', [NOT_MEASURED]);

  // ── GATE — the same checks, with the same blocking list, as the browser ──
  if (biometric) {
    const gate = buildGateChecks(biometric, spec, extras, freeFlowBlockingChecks());
    if (!gate.passed) {
      return stop('rejected', gate.checks.filter((c) => c.status === 'FAIL').map((c) => c.message));
    }
  }

  if (FEATURES.FREE_BETA && biometric) {
    if (!(await measurementsFitPhoto(imageBuffer, biometric))) return stop('rejected', [NOT_MEASURED]);

    // ── LIGHT AND FOCUS — measured here from the real pixels. The gate lets a photo
    // through when the browser sent no measurement, so these are the checks that count.
    const light = await analyzeExposure(imageBuffer, biometric, biometric.imageWidth, biometric.imageHeight);
    if (light.status === 'FAIL') return stop('rejected', [light.reason]);
    if (light.brightnessScore == null) return stop('rejected', [LIGHT_NOT_MEASURED]);
    const clear = await analyzeClarity(imageBuffer, biometric, !!getBiometricConfig(spec).infant);
    if (clear.problem) return stop('rejected', [clear.problem]);
    if (!clear.measured) return stop('rejected', [FACE_NOT_READ]);

    // ── DAILY ALLOWANCE — last, so only photos that go to PhotoRoom use it up ──
    const allowance = await takeDailyPhoto(headers);
    if (!allowance.allowed) return stop('limited', [allowance.message]);
  }

  // ── GENERATE — background removal, then the finished photo ──
  const cutout = await removeBackground(imageBuffer);
  const finished = await finishPassportPhoto({
    original: imageBuffer,
    cutout,
    spec,
    cfg: getBiometricConfig(spec),
    biometric,
  });

  logFree(documentTypeId, {
    outcome: finished.ok ? 'ready' : 'rejected',
    reason: finished.ok ? undefined : finished.errors[0],
    photoRoomUsed: true,
  });
  return finished.ok ? finished : { ok: false, outcome: 'rejected', errors: finished.errors };
}

/** One line per photo. Never the photo itself or anything about the visitor. */
function logFree(
  documentTypeId: string,
  o: { outcome: 'ready' | 'rejected' | 'limited'; reason?: string; photoRoomUsed: boolean },
): void {
  if (!DEBUG_FREE_CANADIAN) return;
  console.log('[free-process-photo]', { documentTypeId, ...o });
}
