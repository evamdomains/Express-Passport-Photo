import { describe, it, expect } from 'vitest';
import { evaluateExposure, evaluateImageQuality } from '@/lib/face/image-quality';
import { QUALITY } from '@/lib/face/quality-config';
import type { ImageQualityMetrics } from '@/types/biometric';

const m = (over: Partial<ImageQualityMetrics> = {}): ImageQualityMetrics => ({
  sharpnessScore: 150,
  eyeSharpness: 60,
  contrast: 0.2,
  edgeDensity: 0.08,
  faceQualityScore: 0.8,
  measured: true,
  ...over,
});

describe('image-quality evaluator — quality must hold independently of landmarks', () => {
  it('a sharp, high-quality photo passes all three checks', () => {
    const r = evaluateImageQuality(m());
    expect(r.sharpness.status).toBe('PASS');
    expect(r.faceQuality.status).toBe('PASS');
    expect(r.eyeVisibility.status).toBe('PASS');
  });

  it('a blurry face FAILs sharpness (even though landmarks would exist)', () => {
    const r = evaluateImageQuality(m({ sharpnessScore: QUALITY.sharpnessFail - 1 }));
    expect(r.sharpness.status).toBe('FAIL');
    expect(r.sharpness.message).toMatch(/blurry/i);
  });

  it('a slightly soft photo is a WARNING, not a hard fail', () => {
    const r = evaluateImageQuality(m({ sharpnessScore: (QUALITY.sharpnessFail + QUALITY.sharpnessWarn) / 2 }));
    expect(r.sharpness.status).toBe('WARNING');
  });

  it('low composite face quality FAILs', () => {
    const r = evaluateImageQuality(m({ faceQualityScore: QUALITY.faceQualityFail - 0.01 }));
    expect(r.faceQuality.status).toBe('FAIL');
    expect(r.faceQuality.message).toMatch(/quality/i);
  });

  it('blurry eyes FAIL eye visibility for adults', () => {
    const r = evaluateImageQuality(m({ eyeSharpness: QUALITY.eyeSharpnessFail - 1 }));
    expect(r.eyeVisibility.status).toBe('FAIL');
    expect(r.eyeVisibility.message).toMatch(/eyes/i);
  });

  it('blurry eyes are only a WARNING for infants (baby passport)', () => {
    const r = evaluateImageQuality(m({ eyeSharpness: QUALITY.eyeSharpnessFail - 1 }), { infant: true });
    expect(r.eyeVisibility.status).toBe('WARNING');
  });

  it('unknown metrics (canvas could not sample) PASS — never fabricate a failure', () => {
    expect(evaluateImageQuality(undefined).sharpness.status).toBe('PASS');
    expect(evaluateImageQuality(m({ measured: false })).faceQuality.status).toBe('PASS');
  });
});

describe('exposure verdict', () => {
  const light = (over: Partial<ImageQualityMetrics>) =>
    evaluateExposure(m({ meanBrightness: 150, overExposureScore: 0, shadowScore: 0.03, lightingBalanceScore: 0, eyeLight: 0, sceneLight: 0, ...over }));

  it('compares the two sides relative to how bright the face is', () => {
    // 30 levels apart is nothing on a bright face and a clear shadow on a darker one.
    expect(light({ meanBrightness: 190, lightingBalanceScore: 30 }).status).toBe('PASS');
    expect(light({ meanBrightness: 150, lightingBalanceScore: 30 }).status).toBe('WARNING');
    expect(light({ meanBrightness: 100, lightingBalanceScore: 30 }).status).toBe('FAIL');
  });

  it('says nothing about the side light measured on evenly lit babies', () => {
    for (const share of [0.147, 0.148, 0.164, 0.167, 0.175]) {
      expect(light({ meanBrightness: 160, lightingBalanceScore: 160 * share }).status, `${share}`).toBe('PASS');
    }
  });

  const PROBLEMS = {
    dark: { fail: { meanBrightness: 60, eyeLight: -3, sceneLight: -3 }, warn: { meanBrightness: 80, eyeLight: -1.9, sceneLight: -1.9 } },
    bright: { fail: { overExposureScore: 0.35 }, warn: { overExposureScore: 0.2 } },
    'one-sided': { fail: { lightingBalanceScore: 60 }, warn: { lightingBalanceScore: 30 } },
    shadowy: { fail: { shadowScore: 0.5 }, warn: { shadowScore: 0.13 } },
  };
  it.each(Object.entries(PROBLEMS))('%s: a rejection says what to do, a warning on an accepted photo only advises', (_name, { fail, warn }) => {
    const rejected = light(fail), warned = light(warn);
    expect(rejected.status).toBe('FAIL');
    expect(rejected.message).toMatch(/take the photo again/);
    expect(warned.status).toBe('WARNING');
    expect(warned.message).toMatch(/gives a safer photo/);
    expect(warned.message).not.toMatch(/again|too (dark|bright)|in shadow/);
  });

  it('names the problem that rejects the photo, not a lesser one', () => {
    const r = light({ ...PROBLEMS.dark.warn, lightingBalanceScore: 40 });
    expect(r.status).toBe('FAIL');
    expect(r.message).toMatch(/one side/i);
  });

  it('no single clue calls a photo too dark', () => {
    expect(light({ meanBrightness: 40 }).status).toBe('PASS'); // very dark skin
    expect(light({ meanBrightness: 40, sceneLight: -4 }).status).toBe('PASS'); // and a black wall
    expect(light({ meanBrightness: 120, eyeLight: -3 }).status).toBe('PASS'); // eyes shaded by a frown
    expect(light({ meanBrightness: 40, eyeLight: undefined, sceneLight: -4 }).status).toBe('PASS'); // eyes shut
    expect(light({ meanBrightness: 25, eyeLight: undefined, sceneLight: -4 }).status).toBe('FAIL');
  });

  it('fair skin may shine as long as the eyes are not too bright', () => {
    const shiny = { meanBrightness: 222, overExposureScore: 0.16 };
    expect(light(shiny).status).toBe('PASS');
    expect(light({ ...shiny, eyeLight: 1.5 }).status).toBe('FAIL');
    expect(light({ ...shiny, eyeLight: undefined }).status).toBe('FAIL');
  });

  it('numbers from an older page, without eyes and scene, are judged by the face', () => {
    const old = (over: Partial<ImageQualityMetrics>) => light({ eyeLight: undefined, sceneLight: undefined, ...over });
    expect(old({}).status).toBe('PASS');
    expect(old({ meanBrightness: 50 }).message).toMatch(/too dark/);
    expect(old({ meanBrightness: 230 }).message).toMatch(/too bright/);
  });

  it('nothing measured → PASS', () => {
    expect(evaluateExposure(undefined).status).toBe('PASS');
    expect(evaluateExposure(m({ measured: false, meanBrightness: 20 })).status).toBe('PASS');
  });
});
