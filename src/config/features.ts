import type { GateCheck } from '@/lib/face/compliance-gate';
import type { DocumentTypeId } from '@/types/document';

/**
 * Feature flags.
 *
 * FREE BETA: every document type is free. A visitor gets one JPEG: no order,
 * payment, email address, print sheet, store pickup or human review. No premium
 * code was modified or deleted for this. Set `FREE_BETA` to `false` and US and
 * baby documents go straight back to the untouched premium flow, while Canadian
 * documents go back to the free flow with its strict checks.
 */
export const FEATURES = {
  /** When true, all five document types use the FREE flow with the beta rules below. */
  FREE_BETA: true,
  /**
   * When true, canadian_passport / canadian_pr_card use the FREE flow even without
   * the beta. Leave this on: the earlier plan to switch it off after December no
   * longer applies, because the free beta replaced it.
   */
  FREE_CANADIAN: true,
  /** Premium flow (all other documents) — always on. */
  ENABLE_PREMIUM: true,
} as const;

/** Documents that are free while `FREE_BETA` is on. */
export const FREE_BETA_DOCUMENT_TYPES = [
  'us_passport',
  'us_visa',
  'baby_passport',
  'canadian_passport',
  'canadian_pr_card',
] as const satisfies readonly DocumentTypeId[];

/** Documents that stay free while only `FREE_CANADIAN` is on. */
export const FREE_CANADIAN_DOCUMENT_TYPES = ['canadian_passport', 'canadian_pr_card'] as const;

/**
 * The only checks that may reject a photo during the beta: problems the software
 * cannot fix. A failure of any other check becomes a warning the visitor can
 * continue past. Add or remove a check here to change that everywhere.
 *
 * `sharpness` (adults) and `quality` (babies) mean a blurred face, `obstruction` a
 * covered one. In the beta these two follow the rules in face-clarity.ts, and
 * `head` / `headRotation` the one in facing.ts.
 *
 * `head` (adults) and `headTilt` (babies) let a small tilt through, because it is
 * levelled later. Removing `headTilt` does not let more photos through: they would
 * only be refused later, after their background was removed.
 */
export const BETA_BLOCKING_CHECKS: ReadonlySet<GateCheck['key']> = new Set([
  'face', 'single', 'exposure', 'sharpness', 'quality', 'obstruction', 'size', 'head', 'headTilt', 'headRotation',
]);

/**
 * Pure routing predicate (flags passed in) — testable with each flag on and off.
 * A document uses the free flow when the beta covers it, or when it is a Canadian
 * document and `FREE_CANADIAN` is on.
 */
export function shouldUseFreeCanadian(
  documentTypeId: string,
  freeCanadianEnabled: boolean,
  freeBetaEnabled = false,
): boolean {
  const isIn = (ids: readonly string[]) => ids.includes(documentTypeId);
  return (freeBetaEnabled && isIn(FREE_BETA_DOCUMENT_TYPES)) || (freeCanadianEnabled && isIn(FREE_CANADIAN_DOCUMENT_TYPES));
}

/** Convenience wrapper bound to the live flags. True for all five documents during the beta. */
export function isFreeCanadianDocument(documentTypeId: string): boolean {
  return shouldUseFreeCanadian(documentTypeId, FEATURES.FREE_CANADIAN, FEATURES.FREE_BETA);
}

/**
 * Checks that may reject a photo in the free flow right now, for the browser and
 * the server alike. Undefined means all of them: the strict gate.
 */
export function freeFlowBlockingChecks(): ReadonlySet<GateCheck['key']> | undefined {
  return FEATURES.FREE_BETA ? BETA_BLOCKING_CHECKS : undefined;
}

/** Debug logging for the free flow. */
export const DEBUG_FREE_CANADIAN = true;
