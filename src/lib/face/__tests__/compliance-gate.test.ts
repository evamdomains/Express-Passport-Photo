import { describe, it, expect } from 'vitest';
import { buildGateChecks, BABY_STEP_LABELS, GATE_STEP_LABELS, type GateCheck, type GateExtras } from '@/lib/face/compliance-gate';
import { BETA_BLOCKING_CHECKS } from '@/config/features';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { CLARITY } from '@/lib/face/face-clarity';
import { facingLimits } from '@/lib/face/facing';
import type { DetectedObjectInfo } from '@/lib/face/object-compliance';
import type { EyeGazeResult } from '@/lib/face/EyeGazeEstimator';
import { MAX_LEVEL_DEG } from '@/lib/photo-finish/limits';
import type { BiometricData, ClarityMetrics } from '@/types/biometric';

const US = DOCUMENT_SPECS.us_passport;
const BABY = DOCUMENT_SPECS.baby_passport;
const CANADA = DOCUMENT_SPECS.canadian_passport;

function makeBio(over: Partial<BiometricData> = {}): BiometricData {
  const faceHeightNorm = over.faceHeightNorm ?? 0.4;
  const imageHeight = over.imageHeight ?? 1200;
  return {
    faceDetected: true,
    faceCount: 1,
    imageWidth: 1000,
    imageHeight,
    crownY: 120,
    chinY: 0.4 * imageHeight + faceHeightNorm * imageHeight,
    faceHeight: faceHeightNorm * imageHeight,
    faceWidth: 300,
    faceRatio: faceHeightNorm,
    faceCenterXNorm: 0.5,
    eyeCenterYNorm: 0.4,
    faceHeightNorm,
    leftEyeY: 480,
    rightEyeY: 480,
    eyesOpen: true,
    yaw: 0,
    pitch: 0,
    roll: 0,
    headTilt: 0,
    mouthOpen: false,
    mouthGap: 0.01,
    smileScore: 0.05,
    mouthState: 'NEUTRAL',
    teethVisibilityScore: 0,
    ...over,
  };
}

const keys = (r: ReturnType<typeof buildGateChecks>) => r.checks.map((c) => c.key);
const last = (r: ReturnType<typeof buildGateChecks>) => r.checks[r.checks.length - 1];
const find = (r: ReturnType<typeof buildGateChecks>, key: string) => r.checks.find((c) => c.key === key);

describe('compliance gate — strict ordering + stop-on-first-fail', () => {
  it('a fully compliant face passes every check in the canonical order', () => {
    const r = buildGateChecks(makeBio(), US);
    expect(r.passed).toBe(true);
    expect(keys(r)).toEqual(GATE_STEP_LABELS.map((s) => s.key));
    expect(r.checks.every((c) => c.status === 'PASS')).toBe(true);
  });

  it('no face: stops immediately', () => {
    const r = buildGateChecks(makeBio({ faceDetected: false, faceCount: 0 }), US);
    expect(r.passed).toBe(false);
    expect(keys(r)).toEqual(['face']);
    expect(last(r).message).toMatch(/no face/i);
  });

  it('multiple faces: stops after Single Face', () => {
    const r = buildGateChecks(makeBio({ faceCount: 2 }), US);
    expect(keys(r)).toEqual(['face', 'single']);
    expect(last(r).status).toBe('FAIL');
    expect(last(r).message).toMatch(/multiple faces/i);
  });

  it('quality stages PASS by default (no metrics) so they never false-reject', () => {
    const r = buildGateChecks(makeBio(), US);
    expect(find(r, 'sharpness')?.status).toBe('PASS');
    expect(find(r, 'quality')?.status).toBe('PASS');
    expect(find(r, 'eyeVisibility')?.status).toBe('PASS');
    expect(find(r, 'objects')?.status).toBe('PASS');
    expect(find(r, 'obstruction')?.status).toBe('PASS');
  });

  it('blurry photo FAILs at Sharpness (before Face Size / geometry) — no landmark bypass', () => {
    const r = buildGateChecks(makeBio(), US, {
      quality: { sharpnessScore: 5, eyeSharpness: 50, contrast: 0.2, edgeDensity: 0.08, faceQualityScore: 0.8, measured: true },
    });
    expect(r.passed).toBe(false);
    expect(last(r).key).toBe('sharpness');
    expect(last(r).message).toMatch(/blurry/i);
  });

  it('prohibited object FAILs at Object Detection — for a NON-baby document too', () => {
    const r = buildGateChecks(makeBio(), US, {
      objects: { objects: { status: 'FAIL', reason: 'Objects detected in the photo.', items: [] }, obstruction: { status: 'PASS', reason: '' }, detectedObjects: [] },
    });
    expect(r.passed).toBe(false);
    expect(find(r, 'objects')?.status).toBe('FAIL');
  });

  it('face too small to recover: stops at Face Size', () => {
    const r = buildGateChecks(makeBio({ faceHeightNorm: 0.2, imageHeight: 400 }), US); // huge upscale
    expect(last(r).key).toBe('size');
    expect(last(r).status).toBe('FAIL');
    expect(last(r).message).toMatch(/too small|resolution/i);
  });

  it('normal selfie (small face) PASSES Face Size (auto-scaled, not rejected)', () => {
    expect(find(buildGateChecks(makeBio({ faceHeightNorm: 0.36 }), US), 'size')?.status).toBe('PASS');
  });

  it('large face within frame PASSES Face Size (auto-scaled down)', () => {
    expect(find(buildGateChecks(makeBio({ faceHeightNorm: 0.7 }), US), 'size')?.status).toBe('PASS');
  });

  it('face filling the whole frame (cut off) FAILs as too large', () => {
    const r = buildGateChecks(makeBio({ faceHeightNorm: 0.97 }), US);
    expect(last(r).key).toBe('size');
    expect(last(r).status).toBe('FAIL');
    expect(last(r).message).toMatch(/too large|cut off/i);
  });

  it('eyes closed: stops at Eye Position', () => {
    const r = buildGateChecks(makeBio({ eyesOpen: false }), US);
    expect(last(r).key).toBe('eyes');
    expect(last(r).status).toBe('FAIL');
  });

  it('visible teeth: stops at Mouth Position', () => {
    const r = buildGateChecks(makeBio({ teethVisibilityScore: 0.2 }), US);
    expect(last(r).key).toBe('mouth');
    expect(last(r).status).toBe('FAIL');
    expect(last(r).message).toMatch(/teeth/i);
  });

  it('head turned: stops at Head Position', () => {
    const r = buildGateChecks(makeBio({ yaw: 25 }), US);
    expect(last(r).key).toBe('head');
    expect(last(r).status).toBe('FAIL');
    expect(last(r).message).toMatch(/head/i);
  });
});

describe('compliance gate — free beta (only some checks may reject)', () => {
  const beta = (bio: Partial<BiometricData> = {}, extras?: GateExtras, spec = US) =>
    buildGateChecks(makeBio(bio), spec, extras, BETA_BLOCKING_CHECKS);
  const status = (r: ReturnType<typeof buildGateChecks>, key: string) => find(r, key)?.status;
  /** What the browser reports for a head that is really tilted by this many degrees. */
  const tilted = (degrees: number, imageWidth = 1200, imageHeight = 1600): Partial<BiometricData> => {
    const roll = (Math.atan((Math.tan((degrees * Math.PI) / 180) * imageWidth) / imageHeight) * 180) / Math.PI;
    return { imageWidth, imageHeight, roll, headTilt: roll };
  };

  /** Every object and expression problem at once; nothing that may block. The old sharpness scores say "blurry". */
  const everythingWrong: { bio: Partial<BiometricData>; extras: GateExtras } = {
    bio: { eyesOpen: false, eyeOpenness: 0.02, mouthOpen: true, mouthGap: 0.4, teethVisibilityScore: 0.6, smileScore: 0.95, mouthState: 'BROAD_SMILE' },
    extras: {
      quality: { measured: true, sharpnessScore: 1, eyeSharpness: 1, contrast: 0, edgeDensity: 0, faceQualityScore: 0 },
      glasses: { detected: true, confidence: 0.95 },
      objectSharpness: 500,
      objects: {
        objects: { status: 'FAIL', reason: 'Prohibited object detected.', items: [] },
        obstruction: { status: 'FAIL', reason: 'The face is partially covered (person).' },
        detectedObjects: [
          { label: 'Phone', kind: 'phone', confidence: 0.87, overlapsFace: false },
          { label: 'Hand', kind: 'hand', confidence: 0.9, overlapsFace: false },
          { label: 'Person', kind: 'person', confidence: 0.9, overlapsFace: true },
        ],
      },
    },
  };

  it('only what the software cannot fix may reject', () => {
    expect([...BETA_BLOCKING_CHECKS].sort()).toEqual([
      'exposure', 'face', 'head', 'headRotation', 'headTilt', 'obstruction', 'quality', 'sharpness', 'single', 'size',
    ]);
  });

  it('a compliant face passes every check of the strict gate', () => {
    const r = beta();
    expect(r.passed).toBe(true);
    expect(r.checks.map((c) => [c.key, c.status])).toEqual(buildGateChecks(makeBio(), US).checks.map((c) => [c.key, c.status]));
  });

  it.each([
    ['adult', US, GATE_STEP_LABELS],
    ['baby', BABY, BABY_STEP_LABELS],
  ] as const)('%s: other failures become warnings and every check still runs, in the order the panel lists them', (_who, spec, labels) => {
    const strict = buildGateChecks(makeBio(everythingWrong.bio), spec, everythingWrong.extras);
    expect(strict.passed).toBe(false);

    const r = beta(everythingWrong.bio, everythingWrong.extras, spec);
    expect(r.passed).toBe(true);
    expect(keys(r)).toEqual(labels.map((l) => l.key));
    // Smooth skin fails the old sharpness scores, so the beta does not look at them.
    const passes = (key: GateCheck['key']) => BETA_BLOCKING_CHECKS.has(key) || key === 'eyeVisibility' || key === 'dof';
    for (const c of r.checks) expect(`${c.key} ${c.status}`).toBe(`${c.key} ${passes(c.key) ? 'PASS' : 'WARNING'}`);
  });

  /** What face-clarity.ts measures on a sharp, uncovered face, and on one with a problem. */
  const clarity = (over: Partial<ClarityMetrics>): GateExtras => ({
    quality: { measured: true, sharpnessScore: 5000, eyeSharpness: 5000, contrast: 0.2, edgeDensity: 0.2, faceQualityScore: 1, clarity: { blur: 1.3, nose: 1, mouth: 15, ...over } },
  });
  const seen = (over: Partial<DetectedObjectInfo>): GateExtras => ({
    objects: {
      objects: { status: 'PASS', reason: '', items: [] },
      obstruction: { status: 'PASS', reason: '' },
      detectedObjects: [{ label: 'Hand', kind: 'hand', confidence: 0.9, overlapsFace: true, ...over }],
    },
  });

  it.each([['adult', US, 'sharpness'], ['adult', CANADA, 'sharpness'], ['baby', BABY, 'quality']] as const)(
    '%s: a blurred face is rejected, a slightly soft one only warns, and smooth skin is fine', (_who, spec, key) => {
      const blurred = beta({}, clarity({ blur: CLARITY.blurFail }), spec);
      expect(last(blurred)).toMatchObject({ key, status: 'FAIL', message: expect.stringMatching(/blurry.*take the photo again/i) });
      const soft = beta({}, clarity({ blur: CLARITY.blurWarn }), spec);
      expect(soft.passed).toBe(true);
      expect(find(soft, key)).toMatchObject({ status: 'WARNING', message: expect.stringMatching(/a little soft/i) });

      const smooth = clarity({});
      Object.assign(smooth.quality!, { sharpnessScore: 13, eyeSharpness: 12, faceQualityScore: 0.3 });
      expect(beta({}, smooth, spec).checks.every((c) => c.status === 'PASS')).toBe(true);
      expect(buildGateChecks(makeBio(), spec, smooth).passed).toBe(false); // the strict gate is unchanged
    },
  );

  it('a face that is partly covered or outside the photo is rejected, with the reason', () => {
    const covered = (bio: Partial<BiometricData>, extras: GateExtras | undefined, spec = US) => last(beta(bio, extras, spec));
    const eyes = { status: 'FAIL', leftConfidence: 0, rightConfidence: 0, reason: 'EYE_TEXTURE_LOW' } as const;
    for (const [check, message] of [
      [covered({}, seen({})), /something covers part of the face \(hand\)/i],
      [covered({}, seen({ label: 'Toy', kind: 'toy' }), BABY), /part of your baby's face \(toy\)/i],
      [covered({ eyePixelVisibility: eyes }, undefined), /dark glasses/i],
      [covered({}, clarity({ nose: -24, mouth: -26 })), /mask/i],
      [covered({}, clarity({ mouth: -11 }), BABY), /pacifier/i],
      [covered({ faceCenterXNorm: 0.1 }, undefined), /outside the photo/i],
      [covered({ faceCenterXNorm: 0.9 }, undefined, BABY), /outside the photo/i],
      [covered({ chinY: 0.35 * 1200 }, undefined), /outside the photo/i],
      [covered({ chinY: 1.05 * 1200 }, undefined, CANADA), /outside the photo/i],
    ] as const) {
      expect(check).toMatchObject({ key: 'obstruction', status: 'FAIL', message: expect.stringMatching(message) });
      expect(check.message).toMatch(/take the photo again/i);
    }
  });

  it('what is not certainly in front of the face does not reject', () => {
    for (const extras of [
      seen({ overlapsFace: false }),                    // a hand beside the face
      seen({ label: 'Toy', kind: 'toy', confidence: 0.45 }), // a round head can look like a ball
      seen({ label: 'Another person', kind: 'person' }), // often the visitor's own body
      clarity({ mouth: -11 }),                          // an adult's full beard over the lips
    ]) expect(find(beta({}, extras), 'obstruction')?.status).toBe('PASS');
  });

  it('a warning tells the visitor what to do, without internal numbers', () => {
    const r = beta(everythingWrong.bio, everythingWrong.extras);
    expect(find(r, 'glasses')?.message).toMatch(/take it without them/i);
    expect(find(r, 'objects')?.message).toBe('Prohibited object detected. Detected: Phone, Hand, Person (over face).');
    // The strict gate keeps its own wording.
    expect(find(buildGateChecks(makeBio(), US, { glasses: { detected: true, confidence: 0.9 } }), 'glasses')?.message).toMatch(/^Eyeglasses detected/);
  });

  it('a blocking check still stops the gate, after listing the warnings before it', () => {
    const r = beta({ faceHeightNorm: 0.2, imageHeight: 400 }, { glasses: { detected: true, confidence: 0.95 } });
    expect(r.passed).toBe(false);
    expect(last(r)).toMatchObject({ key: 'size', status: 'FAIL' });
    expect(status(r, 'glasses')).toBe('WARNING');
  });

  it('a head too large for the closest crop is rejected before the background is removed, one that may just fit only warns', () => {
    const size = (bio: Partial<BiometricData>, spec = US) => find(beta(bio, undefined, spec), 'size');
    for (const spec of [US, CANADA, BABY]) {
      expect(size({ faceHeightNorm: 0.4 }, spec)?.status).toBe('PASS');
      expect(size({ faceHeightNorm: 0.54 }, spec)).toMatchObject({ status: 'WARNING', message: expect.stringMatching(/looks too close.*both shoulders/) });
      expect(size({ faceHeightNorm: 0.4, eyeCenterYNorm: 0.75 }, spec)).toMatchObject({ status: 'FAIL', message: expect.stringMatching(/shoulders are cut off.*farther away/) });
      expect(status(buildGateChecks(makeBio({ faceHeightNorm: 0.6 }), spec), 'size')).toBe('PASS'); // the strict gate is unchanged
    }
    for (const spec of [US, CANADA]) {
      expect(size({ faceHeightNorm: 0.6 }, spec)?.status).toBe('FAIL');
      expect(size({ faceHeightNorm: 0.4, faceCenterXNorm: 0.3 }, spec)?.status).toBe('FAIL');
      expect(size({ faceHeightNorm: 0.4, faceCenterXNorm: 0.7 }, spec)?.status).toBe('FAIL');
    }
    // Beside a baby there is often only a blanket.
    expect(size({ faceHeightNorm: 0.6 }, BABY)?.status).toBe('WARNING');
  });

  it('a head at an angle is the reason given; light, cover and distance come along as advice', () => {
    const dark: GateExtras = { quality: { measured: true, meanBrightness: 40, overExposureScore: 0, underExposureScore: 0.9, lightingBalanceScore: 0, shadowScore: 0, sharpnessScore: 5000, eyeSharpness: 5000, contrast: 0.2, edgeDensity: 0.2, faceQualityScore: 1 } };
    for (const spec of [US, CANADA, BABY]) {
      expect(last(beta({ faceHeightNorm: 0.6 }, dark, spec)).key).toBe('exposure');
      for (const angle of [{ yaw: 25 }, tilted(25, 1000, 1200)]) {
        const r = beta({ faceHeightNorm: 0.6, ...angle }, dark, spec);
        expect(last(r)).toMatchObject({ status: 'FAIL', message: expect.stringMatching(/turned to one side|tilted too far/) });
        expect(status(r, 'exposure')).toBe('WARNING');
        expect(status(r, 'size')).toBe('WARNING');
      }
    }
  });

  it('no face always stops, whatever the list says', () => {
    const r = buildGateChecks(makeBio({ faceDetected: false, faceCount: 0 }), US, undefined, new Set());
    expect(r.passed).toBe(false);
    expect(keys(r)).toEqual(['face']);
  });

  it.each([
    ['portrait', 1200, 1600],
    ['landscape', 1600, 1200],
    ['square', 1200, 1200],
  ])('%s photo: a tilt that can be levelled counts as straight, a larger one is rejected', (_shape, width, height) => {
    for (const spec of [US, CANADA, BABY]) {
      for (const side of [1, -1]) {
        const small = beta(tilted(side * (MAX_LEVEL_DEG - 0.1), width, height), undefined, spec);
        expect(small.checks.filter((c) => c.status !== 'PASS')).toEqual([]);

        const large = beta(tilted(side * (MAX_LEVEL_DEG + 0.1), width, height), undefined, spec);
        expect(large.passed).toBe(false);
        // Said once, not again as advice about the eyes.
        expect(large.checks.filter((c) => c.status !== 'PASS')).toEqual([
          expect.objectContaining({ key: spec === BABY ? 'headTilt' : 'head', message: expect.stringMatching(/tilted too far/) }),
        ]);
      }
    }
  });

  it('the strict gate still judges a tilt by its own, smaller limits', () => {
    expect(last(buildGateChecks(makeBio(tilted(MAX_LEVEL_DEG - 0.1)), US))).toMatchObject({ key: 'eyes', status: 'FAIL' });
    expect(buildGateChecks(makeBio(tilted(20)), BABY).passed).toBe(true);
  });

  it.each([['adult', US], ['adult', CANADA], ['baby', BABY]] as const)('%s: a face at an angle is rejected, tilted or not', (_who, spec) => {
    const { turn, nod } = facingLimits(spec === BABY);
    const key = spec === BABY ? 'headRotation' : 'head';
    for (const [pose, message] of [
      [{ yaw: turn.refuse + 0.1 }, /turned to one side/i], [{ yaw: -turn.refuse - 0.1 }, /turned to one side/i],
      [{ pitch: nod.refuse[1] + 0.1 }, /chin is too low\. Raise it/i], [{ pitch: nod.refuse[0] - 0.1 }, /chin is too high\. Lower it/i],
    ] as const) {
      for (const tilt of [0, 5]) {
        const r = beta({ ...tilted(tilt), ...pose }, undefined, spec);
        expect(last(r)).toMatchObject({ key, status: 'FAIL', message: expect.stringMatching(message) });
        expect(r.checks.filter((c) => c.status !== 'PASS')).toHaveLength(1); // said once
      }
    }
    for (const pose of [{ yaw: turn.refuse }, { yaw: -turn.refuse }, { pitch: nod.refuse[0] }, { pitch: nod.refuse[1] }]) {
      expect(find(beta(pose, undefined, spec), key)).toMatchObject({ status: 'WARNING', message: expect.stringMatching(/a little .* is safer/) });
    }
    for (const pose of [{ yaw: turn.ok }, { yaw: -turn.ok }, { pitch: nod.ok[0] }, { pitch: nod.ok[1] }]) {
      expect(find(beta(pose, undefined, spec), key)?.status).toBe('PASS');
    }
    expect(beta({ yaw: NaN }, undefined, spec).passed).toBe(false);
    expect(beta({ pitch: NaN }, undefined, spec).passed).toBe(false);
  });

  it.each([US, BABY, CANADA])('refuses $id when a number the photo is framed by is missing', (spec) => {
    for (const key of ['chinY', 'faceHeight', 'faceWidth', 'faceCenterXNorm', 'eyeCenterYNorm', 'faceHeightNorm', 'yaw', 'pitch', 'roll'] as const) {
      // NaN turns into null on its way to the server.
      for (const missing of [NaN, null, undefined]) {
        const r = beta({ [key]: missing } as Partial<BiometricData>, undefined, spec);
        expect(r.passed, `${key} = ${missing}`).toBe(false);
        expect(last(r).message, `${key} = ${missing}`).toMatch(/take the photo again/);
      }
    }
  });

  it('eyes that look away only warn; a chin that is too low rejects', () => {
    const lookingDown: EyeGazeResult = {
      direction: 'LOOKING_DOWN', confidence: 1, calibratedVertical: 0.3,
      leftEyeHorizontal: 0, rightEyeHorizontal: 0, averageHorizontal: 0,
      leftEyeVertical: 0.3, rightEyeVertical: 0.3, averageVertical: 0.3,
    };
    expect(status(buildGateChecks(makeBio({ gaze: lookingDown }), US), 'eyes')).toBe('FAIL');
    const r = beta({ gaze: lookingDown, pitch: 9 });
    expect(r.passed).toBe(true);
    expect(status(r, 'eyes')).toBe('WARNING');
    // The same slightly lowered chin with the eyes on the camera.
    expect(beta({ pitch: 9 }).checks.every((c) => c.status === 'PASS')).toBe(true);
    expect(last(beta({ gaze: lookingDown, pitch: 15 }))).toMatchObject({ key: 'head', status: 'FAIL' });
  });
});
