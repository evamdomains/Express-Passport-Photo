'use client';

import type { DocumentTypeId } from '@/types/document';
import type { BiometricData, ImageQualityMetrics } from '@/types/biometric';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { getBiometricConfig } from './biometric-config';
import type { GateExtras } from './compliance-gate';
import { detectGlassesFromFile } from './GlassesDetector';
import { evaluateObjects, type ObjectsAndObstruction, type Box, type DetectedObject } from './object-compliance';
import { evaluateEyeOcclusionFromRegions, toComplianceDetections } from './EyeOcclusionEvaluator';

/**
 * Everything the browser measures about a photo before any PhotoRoom call. Shared
 * by the free and the premium flow, so both check photos the same way.
 */

/** Approximate face bounding box (normalized) from the biometric, for object-overlap checks. */
function faceBoxFromBio(bio: BiometricData): Box {
  const W = bio.imageWidth || 1;
  const H = bio.imageHeight || 1;
  const chinYNorm = bio.chinY / H;
  const top = Math.max(0, chinYNorm - bio.faceHeightNorm);
  const widthNorm = Math.min(1, bio.faceWidth / W);
  const left = Math.max(0, bio.faceCenterXNorm - widthNorm / 2);
  return { x: left, y: top, width: widthNorm, height: Math.min(1 - top, bio.faceHeightNorm) };
}

/**
 * Object detection (YOLOv8 Nano via onnxruntime-web + MediaPipe Hands) — runs
 * for ALL document types before PhotoRoom. Best-effort: any failure returns
 * undefined so the gate still runs (geometric + quality checks still apply).
 */
async function detectObjects(
  file: File,
  bio: BiometricData,
  infant: boolean,
): Promise<
  | { objects: ObjectsAndObstruction; objectSharpness: number | null; detections: DetectedObject[] }
  | undefined
> {
  try {
    const { detectObjectsFromFile } = await import('./ObjectDetectorYolo');
    const { detections, objectSharpness } = await detectObjectsFromFile(file);
    // `detections` (raw, with normalized bboxes) are also returned so the caller can
    // feed the eye-occlusion evaluator (hand/object over the eye region).
    return { objects: evaluateObjects(detections, faceBoxFromBio(bio), { infant }), objectSharpness, detections };
  } catch {
    return undefined;
  }
}

/**
 * Run MediaPipe measurement in the browser. Returns the biometric AND the
 * pixel-based image-quality metrics. `error` is true only when MediaPipe itself
 * couldn't run (model/decode failure) — a detected-no-face is returned as a
 * normal biometric with faceDetected:false.
 */
export async function measureFace(
  file: File,
  docType: DocumentTypeId,
): Promise<{ bio?: BiometricData; quality?: ImageQualityMetrics; error?: boolean }> {
  try {
    const cfg = getBiometricConfig(DOCUMENT_SPECS[docType]);
    const { analyzeImageFile } = await import('./FaceAnalysisService');
    const { bio, quality } = await analyzeImageFile(file, cfg);
    return { bio, quality };
  } catch {
    return { error: true };
  }
}

/**
 * Measure a photo for the compliance gate: face, then objects, glasses and
 * whether anything covers the eyes. Null when MediaPipe couldn't run at all.
 */
export async function measurePhoto(
  file: File,
  docType: DocumentTypeId,
): Promise<{ bio: BiometricData; extras: GateExtras } | null> {
  const { bio, quality } = await measureFace(file, docType);
  if (!bio) return null;

  // Object detection (YOLOv8 Nano + Hands) runs for ALL document types — after
  // face, before the geometric checks. Best-effort: skipped only if it can't load.
  const infant = !!getBiometricConfig(DOCUMENT_SPECS[docType]).infant;
  const detection = bio.faceDetected ? await detectObjects(file, bio, infant) : undefined;

  // AI eyeglasses detection (ONNX model → heuristic fallback).
  const glasses = bio.faceDetected ? await detectGlassesFromFile(file) : undefined;

  const extras: GateExtras = {
    quality,
    objects: detection?.objects,
    objectSharpness: detection?.objectSharpness ?? null,
    glasses,
  };

  // Eye OCCLUSION (adult only): does a detected object cover the eye region? Uses
  // the eye regions built from landmarks (bio.eyeRegions) + the object detections.
  // Inert (PASS) when there are no occluding detections. Attached to bio so the
  // gate + server re-enforce the same combined Eye Visibility decision.
  if (!infant && bio.eyeRegions && detection?.detections) {
    const eyeOcclusion = evaluateEyeOcclusionFromRegions(bio.eyeRegions, toComplianceDetections(detection.detections));
    return { bio: { ...bio, eyeOcclusion }, extras };
  }
  return { bio, extras };
}
