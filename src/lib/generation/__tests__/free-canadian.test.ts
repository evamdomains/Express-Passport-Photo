import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';

// Mock everything behind the gate, so tests never hit the network, the database or
// native sharp. Each mock notes its name, which lets the tests check the order.
const { steps, measurementsFitPhoto, analyzeExposure, analyzeClarity, takeDailyPhoto, removeBackground, finishPassportPhoto } = vi.hoisted(() => ({
  steps: [] as string[],
  measurementsFitPhoto: vi.fn(),
  analyzeExposure: vi.fn(),
  analyzeClarity: vi.fn(),
  takeDailyPhoto: vi.fn(),
  removeBackground: vi.fn(),
  finishPassportPhoto: vi.fn(),
}));
vi.mock('@/lib/generation/measurements', () => ({ measurementsFitPhoto }));
vi.mock('@/lib/exposure-analysis', () => ({ analyzeExposure }));
vi.mock('@/lib/clarity-analysis', () => ({ analyzeClarity }));
vi.mock('@/lib/beta/daily-limit', () => ({ takeDailyPhoto }));
vi.mock('@/lib/photoroom', () => ({ removeBackground }));
vi.mock('@/lib/photo-finish', () => ({ finishPassportPhoto }));

import { POST } from '@/app/api/free-process-photo/route';
import { runFreeCanadianPipeline, type FreeCanadianInput } from '@/lib/generation/free-canadian-generator';
import { FEATURES, freeFlowBlockingChecks, isFreeCanadianDocument, shouldUseFreeCanadian } from '@/config/features';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { getBiometricConfig } from '@/lib/face/biometric-config';
import { buildGateChecks, type GateExtras } from '@/lib/face/compliance-gate';
import { MAX_LEVEL_DEG } from '@/lib/photo-finish/limits';
import type { BiometricData, ImageQualityMetrics } from '@/types/biometric';
import type { DocumentTypeId } from '@/types/document';

const CANADIAN: DocumentTypeId[] = ['canadian_passport', 'canadian_pr_card'];
const PREMIUM: DocumentTypeId[] = ['us_passport', 'us_visa', 'baby_passport'];
const ALL = [...PREMIUM, ...CANADIAN];

const ALL_STEPS = ['light', 'focus', 'allowance', 'photoroom', 'finish'];
const PHOTO = Buffer.from('uploaded-photo');
const CUTOUT = Buffer.from('transparent-png');
const JPEG = Buffer.from('final-jpeg');

// The tests say which state they mean, so they pass whichever way the live flags are set.
const flags = FEATURES as { FREE_BETA: boolean; FREE_CANADIAN: boolean };
const live = { ...flags };
afterAll(() => Object.assign(flags, live));

beforeEach(() => {
  Object.assign(flags, { FREE_BETA: true, FREE_CANADIAN: true });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  steps.length = 0;
  const step = <T>(name: string, value: T) => async () => { steps.push(name); return value; };
  measurementsFitPhoto.mockReset().mockResolvedValue(true);
  analyzeExposure.mockReset().mockImplementation(step('light', { status: 'PASS', brightnessScore: 150, reason: 'Face exposure looks good.' }));
  analyzeClarity.mockReset().mockImplementation(step('focus', { measured: true, problem: null }));
  takeDailyPhoto.mockReset().mockImplementation(step('allowance', { allowed: true }));
  removeBackground.mockReset().mockImplementation(step('photoroom', CUTOUT));
  finishPassportPhoto.mockReset().mockImplementation(step('finish', { ok: true, jpeg: JPEG }));
});

/** Measurements that pass every check, for every document type. */
function goodBio(over: Partial<BiometricData> = {}): BiometricData {
  return {
    faceDetected: true, faceCount: 1, imageWidth: 1182, imageHeight: 1654,
    crownY: 380, chinY: 1158, faceHeight: 778, faceWidth: 520, faceRatio: 0.47,
    faceCenterXNorm: 0.5, eyeCenterYNorm: 0.4, faceHeightNorm: 0.47,
    leftEyeY: 660, rightEyeY: 660, eyesOpen: true, eyeOpenness: 0.3,
    yaw: 0, pitch: 0, roll: 0, headTilt: 0,
    mouthOpen: false, mouthGap: 0.02, smileScore: 0, mouthState: 'NEUTRAL',
    teethVisibilityScore: 0,
    ...over,
  };
}

/** Sharp, evenly lit pixels, as the browser reports them. */
function goodQuality(over: Partial<ImageQualityMetrics> = {}): ImageQualityMetrics {
  return {
    measured: true, sharpnessScore: 5000, eyeSharpness: 5000, contrast: 0.2, edgeDensity: 0.2, faceQualityScore: 1,
    meanBrightness: 150, underExposureScore: 0, overExposureScore: 0, lightingBalanceScore: 0, shadowScore: 0,
    ...over,
  };
}

const run = (documentTypeId: string, biometric?: BiometricData, extras?: GateExtras, over: Partial<FreeCanadianInput> = {}) =>
  runFreeCanadianPipeline({ imageBuffer: PHOTO, documentTypeId, biometric, extras, headers: new Headers(), ...over });

describe('features — which documents use the free flow', () => {
  it('beta on → all five document types, and nothing else', () => {
    for (const id of ALL) expect(isFreeCanadianDocument(id)).toBe(true);
    expect(isFreeCanadianDocument('not_a_document')).toBe(false);
    expect(Object.keys(DOCUMENT_SPECS).sort()).toEqual([...ALL].sort());
  });

  it('beta off → Canadian documents stay free, US and baby documents go back to premium', () => {
    flags.FREE_BETA = false;
    for (const id of CANADIAN) expect(isFreeCanadianDocument(id)).toBe(true);
    for (const id of PREMIUM) expect(isFreeCanadianDocument(id)).toBe(false);
  });

  it('beta off → every check may reject again', () => {
    expect(freeFlowBlockingChecks()).toBeDefined();
    flags.FREE_BETA = false;
    expect(freeFlowBlockingChecks()).toBeUndefined();
  });

  it('beta off and FREE_CANADIAN off → every document uses the premium flow', () => {
    for (const id of ALL) expect(shouldUseFreeCanadian(id, false, false)).toBe(false);
  });

  it('live flag currently enables the free flow for Canadian docs', () => {
    expect(live.FREE_CANADIAN).toBe(true);
  });
});

describe('runFreeCanadianPipeline — beta on', () => {
  it.each(ALL)('%s: a good photo becomes a JPEG, with the steps in order', async (id) => {
    const bio = goodBio();
    const r = await run(id, bio, { quality: goodQuality() });
    expect(r).toEqual({ ok: true, jpeg: JPEG });
    expect(steps).toEqual(ALL_STEPS);
    expect(analyzeExposure).toHaveBeenCalledWith(PHOTO, bio, bio.imageWidth, bio.imageHeight);
    expect(analyzeClarity).toHaveBeenCalledWith(PHOTO, bio, id === 'baby_passport');
    expect(removeBackground).toHaveBeenCalledWith(PHOTO);
    const spec = DOCUMENT_SPECS[id];
    expect(finishPassportPhoto).toHaveBeenCalledWith({ original: PHOTO, cutout: CUTOUT, spec, cfg: getBiometricConfig(spec), biometric: bio });
  });

  const BLOCKED: [string, DocumentTypeId, Partial<BiometricData>, GateExtras | undefined, RegExp][] = [
    ['face', 'us_passport', { faceDetected: false, faceCount: 0 }, undefined, /no face/i],
    ['single', 'us_passport', { faceCount: 2 }, undefined, /multiple faces/i],
    ['exposure', 'us_visa', {}, { quality: goodQuality({ meanBrightness: 40 }) }, /too dark/i],
    ['size (too small)', 'us_passport', { faceHeightNorm: 0.05, faceRatio: 0.05, faceHeight: 83, faceWidth: 60 }, undefined, /too small/i],
    ['sharpness', 'canadian_passport', {}, { quality: goodQuality({ clarity: { blur: 4, nose: 0, mouth: 15 } }) }, /blurry/i],
    ['quality', 'baby_passport', {}, { quality: goodQuality({ clarity: { blur: 4, nose: 0, mouth: 15 } }) }, /blurry/i],
    ['obstruction', 'us_visa', {}, { quality: goodQuality({ clarity: { blur: 1, nose: -20, mouth: -20 } }) }, /covered/i],
    ['obstruction (cut off)', 'canadian_passport', { faceHeightNorm: 0.97, faceRatio: 0.97 }, undefined, /outside the photo/i],
    ['head (turned)', 'canadian_pr_card', { yaw: 25 }, undefined, /turned to one side/i],
    ['head (chin down)', 'us_passport', { pitch: 25 }, undefined, /chin is too low/i],
    ['head (tilted)', 'canadian_passport', { roll: 20, headTilt: 20 }, undefined, /tilted too far/i],
    ['headTilt', 'baby_passport', { roll: 20, headTilt: 20 }, undefined, /tilted too far/i],
    ['headRotation', 'baby_passport', { yaw: 50 }, undefined, /turned to one side/i],
  ];
  it.each(BLOCKED)('%s blocks %s, and costs nothing', async (_check, id, bio, extras, reason) => {
    const r = await run(id, goodBio(bio), extras);
    expect(r).toMatchObject({ ok: false, outcome: 'rejected' });
    if (!r.ok) expect(r.errors.join(' ')).toMatch(reason);
    expect(steps).toEqual([]);
  });

  const phone: GateExtras = {
    objects: {
      objects: { status: 'FAIL', reason: 'Prohibited object detected.', items: [] },
      obstruction: { status: 'PASS', reason: 'Face is fully visible and unobstructed.' },
      detectedObjects: [{ label: 'Phone', kind: 'phone', confidence: 0.9, overlapsFace: false }],
    },
  };
  const ONLY_WARN: [string, DocumentTypeId, Partial<BiometricData>, GateExtras | undefined][] = [
    ['closed eyes', 'us_passport', { eyesOpen: false, eyeOpenness: 0.05 }, undefined],
    ['an open mouth', 'us_passport', { mouthOpen: true, mouthGap: 0.3 }, undefined],
    ['visible teeth', 'canadian_passport', { teethVisibilityScore: 0.5 }, undefined],
    ['glasses', 'us_visa', {}, { glasses: { detected: true, confidence: 0.95 } }],
    ['a slightly soft photo', 'us_passport', {}, { quality: goodQuality({ sharpnessScore: 1, clarity: { blur: 2.3, nose: 0, mouth: 15 } }) }],
    ['an object', 'canadian_pr_card', {}, phone],
    ['a smiling baby', 'baby_passport', { smileScore: 0.95, mouthState: 'BROAD_SMILE' }, undefined],
  ];
  it.each(ONLY_WARN)('%s only warns for %s', async (_what, id, bio, extras) => {
    expect(buildGateChecks(goodBio(bio), DOCUMENT_SPECS[id], extras).passed).toBe(false); // the strict gate says no
    expect(await run(id, goodBio(bio), extras)).toEqual({ ok: true, jpeg: JPEG });
  });

  it('refuses a photo without face measurements before anything else happens', async () => {
    for (const missing of [undefined, null as unknown as undefined]) {
      const r = await run('us_passport', missing);
      expect(r).toMatchObject({ ok: false, outcome: 'rejected' });
      if (!r.ok) expect(r.errors[0]).toMatch(/couldn't measure the face/i);
    }
    expect(steps).toEqual([]);
  });

  it.each(ALL)('%s: refuses incomplete measurements instead of guessing', async (id) => {
    const r = await run(id, { faceDetected: true, faceCount: 1 } as BiometricData);
    expect(r).toMatchObject({ ok: false, outcome: 'rejected' });
    expect(removeBackground).not.toHaveBeenCalled();
    expect(takeDailyPhoto).not.toHaveBeenCalled();
  });

  it('refuses measurements that can not belong to the photo before touching its pixels', async () => {
    measurementsFitPhoto.mockResolvedValue(false);
    const bio = goodBio();
    const r = await run('us_passport', bio);
    expect(r).toMatchObject({ ok: false, outcome: 'rejected' });
    if (!r.ok) expect(r.errors[0]).toMatch(/couldn't measure the face/i);
    expect(measurementsFitPhoto).toHaveBeenCalledWith(PHOTO, bio);
    expect(steps).toEqual([]);
  });

  it.each(ALL)('%s: leaves a small tilt to the finisher, but does not pay for one it can not level', async (id) => {
    // `roll` is the real angle on a square photo.
    const square = (roll: number) => goodBio({ imageWidth: 1654, roll, headTilt: roll });
    for (const side of [1, -1]) {
      steps.length = 0;
      expect((await run(id, square(side * (MAX_LEVEL_DEG + 0.5)))).ok).toBe(false);
      expect(steps).toEqual([]);
      expect((await run(id, square(side * (MAX_LEVEL_DEG - 0.5)))).ok).toBe(true);
      expect(steps).toEqual(ALL_STEPS);
    }
  });

  it('bad light in the real pixels rejects with its reason, even if the browser sent no light measurement', async () => {
    analyzeExposure.mockImplementation(async () => { steps.push('light'); return { status: 'FAIL', brightnessScore: 90, reason: 'Uneven lighting across the face.' }; });
    expect(await run('us_passport', goodBio())).toEqual({ ok: false, outcome: 'rejected', errors: ['Uneven lighting across the face.'] });
    expect(steps).toEqual(['light']);
  });

  it('light that could not be measured does not count as a pass', async () => {
    analyzeExposure.mockResolvedValue({ status: 'PASS', brightnessScore: null, reason: 'Face region could not be sampled — exposure not analyzed.' });
    const r = await run('us_passport', goodBio());
    expect(r).toMatchObject({ ok: false, outcome: 'rejected' });
    if (!r.ok) expect(r.errors[0]).toMatch(/couldn't check the light/i);
    expect(takeDailyPhoto).not.toHaveBeenCalled();
    expect(removeBackground).not.toHaveBeenCalled();
  });

  it('a blurred or covered face in the real pixels rejects, even if the browser sent no measurement', async () => {
    analyzeClarity.mockImplementation(async () => { steps.push('focus'); return { measured: true, problem: 'This photo is blurry.' }; });
    expect(await run('us_passport', goodBio())).toEqual({ ok: false, outcome: 'rejected', errors: ['This photo is blurry.'] });
    expect(steps).toEqual(['light', 'focus']);
  });

  it('a face that could not be read does not count as clear', async () => {
    analyzeClarity.mockResolvedValue({ measured: false, problem: null });
    const r = await run('us_passport', goodBio());
    expect(r).toMatchObject({ ok: false, outcome: 'rejected' });
    if (!r.ok) expect(r.errors[0]).toMatch(/couldn't check whether the face is clear/i);
    expect(takeDailyPhoto).not.toHaveBeenCalled();
  });

  it('a visitor over the daily limit never reaches PhotoRoom', async () => {
    takeDailyPhoto.mockImplementation(async () => { steps.push('allowance'); return { allowed: false, message: 'No free photos left today.' }; });
    const headers = new Headers({ 'x-forwarded-for': '203.0.113.9' });
    expect(await run('us_passport', goodBio(), undefined, { headers })).toEqual({ ok: false, outcome: 'limited', errors: ['No free photos left today.'] });
    expect(takeDailyPhoto).toHaveBeenCalledWith(headers);
    expect(steps).toEqual(['light', 'focus', 'allowance']);
  });

  it('passes on what the finisher could not do', async () => {
    finishPassportPhoto.mockResolvedValue({ ok: false, errors: ['The top of the head is cut off.'] });
    expect(await run('us_passport', goodBio())).toEqual({ ok: false, outcome: 'rejected', errors: ['The top of the head is cut off.'] });
  });
});

describe('runFreeCanadianPipeline — beta off', () => {
  beforeEach(() => { flags.FREE_BETA = false; });

  it.each(CANADIAN)('%s + passing compliance → JPEG, without the beta light check and daily limit', async (id) => {
    expect(await run(id, goodBio())).toEqual({ ok: true, jpeg: JPEG });
    expect(steps).toEqual(['photoroom', 'finish']);
    expect(measurementsFitPhoto).not.toHaveBeenCalled();
  });

  it('every failing check rejects again, before PhotoRoom', async () => {
    for (const bio of [{ eyesOpen: false }, { mouthOpen: true }, { roll: MAX_LEVEL_DEG }, { faceDetected: false }]) {
      const r = await run('canadian_passport', goodBio(bio));
      expect(r).toMatchObject({ ok: false, outcome: 'rejected' });
      if (!r.ok) expect(r.errors.length).toBeGreaterThan(0);
    }
    expect(steps).toEqual([]);
  });

  it('a photo the browser could not measure still goes to the server, as before', async () => {
    expect((await run('canadian_passport')).ok).toBe(true);
  });

  it.each(PREMIUM)('%s is refused and NEVER calls PhotoRoom', async (id) => {
    expect((await run(id, goodBio())).ok).toBe(false);
    expect(steps).toEqual([]);
  });
});

describe('POST /api/free-process-photo', () => {
  function request(fields: Record<string, string | Blob>, headers?: HeadersInit): NextRequest {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    return new NextRequest('http://localhost/api/free-process-photo', { method: 'POST', body: form, headers });
  }
  const photo = new File([PHOTO], 'me.jpg', { type: 'image/jpeg' });
  const fields = { photo, documentTypeId: 'us_passport', biometric: JSON.stringify(goodBio()) };

  it('sends the JPEG straight back as a download', async () => {
    const res = await POST(request(fields));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('content-disposition')).toContain('passport-photo.jpeg');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(JPEG);
  });

  it('works while only one of the two flags is on, and is gone when both are off', async () => {
    flags.FREE_CANADIAN = false;
    expect((await POST(request(fields))).status).toBe(200);
    Object.assign(flags, { FREE_BETA: false, FREE_CANADIAN: true });
    expect((await POST(request({ ...fields, documentTypeId: 'canadian_passport' }))).status).toBe(200);
    expect((await POST(request(fields))).status).toBe(400);
    flags.FREE_CANADIAN = false;
    expect((await POST(request({ ...fields, documentTypeId: 'canadian_passport' }))).status).toBe(404);
  });

  it('does not let another website spend our photos through its visitors, while the beta is on', async () => {
    const elsewhere: HeadersInit[] = [{ 'sec-fetch-site': 'cross-site' }, { origin: 'https://evil.example', host: 'localhost' }];
    for (const headers of elsewhere) {
      const res = await POST(request(fields, headers));
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'Not allowed' });
    }
    expect(steps).toEqual([]);

    const here: HeadersInit[] = [{ 'sec-fetch-site': 'same-origin' }, { origin: 'http://localhost', host: 'localhost' }];
    for (const headers of here) {
      expect((await POST(request(fields, headers))).status).toBe(200);
    }
    flags.FREE_BETA = false;
    const res = await POST(request({ ...fields, documentTypeId: 'canadian_passport' }, elsewhere[0]));
    expect(res.status).toBe(200);
  });

  it('answers 422 with the reason for a photo that can not be used', async () => {
    const res = await POST(request({ ...fields, biometric: JSON.stringify(goodBio({ faceCount: 2 })) }));
    expect(res.status).toBe(422);
    const reason = 'Multiple faces detected. Only one person is allowed in the photo.';
    expect(await res.json()).toMatchObject({ status: 'REJECTED', error: reason, errors: [reason] });
  });

  it('answers 422 when the measurements are missing or unreadable', async () => {
    for (const biometric of ['', 'not json', 'null']) {
      const res = await POST(request({ ...fields, biometric }));
      expect(res.status).toBe(422);
      expect((await res.json()).error).toMatch(/couldn't measure the face/i);
    }
  });

  it('answers 429 with a friendly message at the daily limit, and tells visitors apart by their headers', async () => {
    takeDailyPhoto.mockResolvedValue({ allowed: false, message: 'No free photos left today.' });
    const res = await POST(request(fields, { 'x-forwarded-for': '203.0.113.9' }));
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe('No free photos left today.');
    expect(takeDailyPhoto.mock.calls[0][0].get('x-forwarded-for')).toBe('203.0.113.9');
  });

  it('answers an unexpected error with clean JSON and keeps the details in the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    removeBackground.mockRejectedValue(new Error('PhotoRoom 402 at /var/task/secret.js'));
    const res = await POST(request(fields));
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(JSON.parse(body).error).toMatch(/something went wrong/i);
    expect(body).not.toMatch(/photoroom|secret|402/i);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('answers a request it can not read with clean JSON', async () => {
    const broken = [
      new NextRequest('http://localhost/api/free-process-photo', { method: 'POST', body: 'hello' }),
      request({ documentTypeId: 'us_passport' }),
      request({ photo: 'not a file', documentTypeId: 'us_passport' }),
      request({ photo, documentTypeId: 'not_a_document' }),
      request({ photo }),
    ];
    for (const req of broken) {
      const res = await POST(req);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBeTruthy();
    }
  });

  it('refuses other file types and files over 10 MB', async () => {
    const pdf = new File(['%PDF'], 'me.pdf', { type: 'application/pdf' });
    const huge = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'me.jpg', { type: 'image/jpeg' });
    for (const file of [pdf, huge]) expect((await POST(request({ ...fields, photo: file }))).status).toBe(422);
    expect(steps).toEqual([]);
  });
});

describe('free flow isolation — no premium side effects (Stripe / Supabase / email / orders)', () => {
  const files = [
    'src/lib/generation/free-canadian-generator.ts',
    'src/app/api/free-process-photo/route.ts',
    'src/hooks/useFreeCanadianFlow.ts',
    'src/hooks/useUploadTracker.ts',
    'src/components/FreePhotoFlow.tsx',
    'src/components/FinishedPhoto.tsx',
    'src/components/BetaDisclaimer.tsx',
    'src/lib/normalize-photo.ts',
    'src/lib/face/measure-photo.ts',
  ];
  const forbidden = ['stripe', '@/lib/supabase', 'resend', 'nodemailer', 'sendEmail', "from('orders')", '/api/orders'];

  // Strip block + line comments so our own "this module avoids Stripe/Supabase…"
  // documentation doesn't trip the check — we only care about real code/imports.
  const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

  it('the free modules import none of the premium side-effect systems', () => {
    for (const f of files) {
      const src = stripComments(readFileSync(f, 'utf8')).toLowerCase();
      for (const token of forbidden) {
        expect(src.includes(token.toLowerCase()), `${f} must not reference "${token}"`).toBe(false);
      }
    }
  });
});
