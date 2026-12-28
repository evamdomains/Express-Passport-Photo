import path from 'node:path';
import sharp from 'sharp';
import { describe, it, expect } from 'vitest';
import type { FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import type { DocumentSpec } from '@/types/document';
import { getBiometricConfig } from '@/lib/face/biometric-config';
import { IDX, type LM } from '@/lib/face/landmarks';
import { instructionFor } from '@/lib/face/live-coach-copy';
import { guideOval, INITIAL_COACH, sideOnScreen, stepCoach, type Side } from '@/lib/face/live-coach';
import { measureFaceLight, type FaceLight } from '@/lib/face/live-light';
import { toMeasurement } from '@/lib/face/LiveFaceTracker';
import fixture from './fixtures/real-faces.json';

/**
 * A wrong left or right would be the worst bug this camera could have, so it is
 * checked on photos instead of formulas. The fixture is what our own
 * face_landmarker.task found in the photos named in it (only the points the code
 * reads); `flipped` photos were mirrored first. Everything after that is the code
 * the live camera runs. What the picture shows is read straight from the points:
 * where the nose sits between the cheeks, and where the forehead sits above the chin.
 */

const US = DOCUMENT_SPECS.us_passport;
const PHONE = { width: 1080, height: 1440 };
const LAPTOP = { width: 1280, height: 720 };

type Name = keyof typeof fixture.faces;
type Result = Pick<FaceLandmarkerResult, 'faceLandmarks' | 'faceBlendshapes' | 'facialTransformationMatrixes'>;

/** The model's answer for the photo itself. */
function asSeen(name: Name): Result {
  const { landmarks, blendshapes, matrix } = fixture.faces[name];
  const lm: LM[] = [];
  fixture.landmarkIndices.forEach((index, k) => { lm[index] = { x: landmarks[k * 2], y: landmarks[k * 2 + 1], z: 0 }; });
  return {
    faceLandmarks: [lm as FaceLandmarkerResult['faceLandmarks'][number]],
    faceBlendshapes: [{ headIndex: 0, headName: '', categories: Object.entries(blendshapes).map(([categoryName, score]) => ({ categoryName, score, index: 0, displayName: '' })) }],
    facialTransformationMatrixes: [{ rows: 4, columns: 4, data: matrix }],
  };
}

/** The same person in front of the camera, with their head in the oval. */
function inFrontOfCamera(name: Name, { width, height } = PHONE, spec = US): Result {
  const photo = asSeen(name);
  const at = (i: number) => ({ x: photo.faceLandmarks[0][i].x * fixture.faces[name].width, y: photo.faceLandmarks[0][i].y * fixture.faces[name].height });
  const oval = guideOval(spec, width, height);
  const [chin, forehead, eyeA, eyeB] = [at(IDX.chin), at(IDX.foreheadTop), at(IDX.leftIris), at(IDX.rightIris)];
  const scale = oval.ry / 0.55 / ((chin.y - forehead.y) * 1.3);
  const eyes = { x: (eyeA.x + eyeB.x) / 2, y: (eyeA.y + eyeB.y) / 2 };
  const eyeLine = oval.cy + oval.ry - (oval.ry / 0.55) * 0.537;

  const lm: LM[] = [];
  for (const i of fixture.landmarkIndices) {
    const p = at(i);
    lm[i] = { x: (width / 2 + (p.x - eyes.x) * scale) / width, y: (eyeLine + (p.y - eyes.y) * scale) / height, z: 0 };
  }
  return { ...photo, faceLandmarks: [lm as FaceLandmarkerResult['faceLandmarks'][number]] };
}

function firstInstruction(result: Result, size = PHONE, spec: DocumentSpec = US, light?: FaceLight) {
  const m = toMeasurement(result, { ...size, at: 0 }, getBiometricConfig(spec), () => light);
  const { issue } = stepCoach(INITIAL_COACH, m, spec).view;
  return { m, code: issue?.code ?? null, toward: issue?.toward, text: issue && instructionFor(issue, 'adult').text };
}

/** What the picture itself shows, in frame px: > 0 means toward the picture's right. */
function seen(result: Result, { width, height } = PHONE) {
  const p = (i: number) => ({ x: result.faceLandmarks[0][i].x * width, y: result.faceLandmarks[0][i].y * height });
  const eyeY = (p(IDX.leftIris).y + p(IDX.rightIris).y) / 2;
  return {
    noseFromMiddle: p(IDX.noseTip).x - (p(IDX.cheekRight).x + p(IDX.cheekLeft).x) / 2,
    foreheadFromChin: p(IDX.foreheadTop).x - p(IDX.chin).x,
    /** 0 = nose level with the eyes, 1 = level with the chin. */
    noseBelowEyes: (p(IDX.noseTip).y - eyeY) / (p(IDX.chin).y - eyeY),
  };
}

const onScreen = (side: Side, mirrored: boolean) => (sideOnScreen(side, mirrored) === 'right' ? 1 : -1);
const CAMERAS = [['front camera (mirrored preview)', true], ['back camera (plain preview)', false]] as const;

describe.each([['phone', PHONE], ['laptop', LAPTOP]] as const)('real people, seen by a %s', (_device, size) => {
  it.each(['turnedToFrameLeft', 'turnedToFrameRight', 'turnedToFrameLeftFlipped', 'turnedToFrameRightFlipped'] as const)('%s', (name) => {
    const photo = inFrontOfCamera(name, size);
    const nose = seen(photo, size).noseFromMiddle;
    const noseGoesRight = name === 'turnedToFrameRight' || name === 'turnedToFrameLeftFlipped';
    expect(nose > 0).toBe(noseGoesRight);

    const { code, toward, text } = firstInstruction(photo, size);
    expect(code).toBe('TURNED');
    // In a picture that isn't mirrored, a person's right hand is on our left. A nose that points
    // to the picture's right points to their own left, so they have to turn to their right.
    expect(text).toBe(`Turn your head a little to your ${noseGoesRight ? 'right' : 'left'}`);
    for (const [, mirrored] of CAMERAS) {
      const noseOnScreen = Math.sign(mirrored ? -nose : nose);
      expect(onScreen(toward as Side, mirrored)).toBe(-noseOnScreen); // the arrow points back past the nose
    }
  });

  it.each(['leaningToFrameRight', 'leaningToFrameRightFlipped'] as const)('%s', (name) => {
    const photo = inFrontOfCamera(name, size);
    const lean = seen(photo, size).foreheadFromChin;
    expect(lean > 0).toBe(name === 'leaningToFrameRight');

    const { m, code, toward, text } = firstInstruction(photo, size);
    expect(code).toBe('TILTED');
    expect(text).toBe(`Tilt your head a little to your ${lean > 0 ? 'right' : 'left'}`);
    for (const [, mirrored] of CAMERAS) expect(onScreen(toward as Side, mirrored)).toBe(-Math.sign(mirrored ? -lean : lean));
    // The real angle, whatever the shape of the frame. landmarks.ts alone gets this wrong.
    expect(Math.abs(m.face!.roll)).toBeGreaterThan(20);
    expect(Math.abs(m.face!.roll)).toBeLessThan(24);
  });

  it('chin up and chin down', () => {
    const [up, straight, down] = (['chinUp', 'straight', 'chinDown'] as const).map((n) => inFrontOfCamera(n, size));
    // Lifting the chin carries the nose up toward the eyes, lowering it brings it down.
    expect(seen(up, size).noseBelowEyes).toBeLessThan(seen(straight, size).noseBelowEyes - 0.05);
    expect(seen(down, size).noseBelowEyes).toBeGreaterThan(seen(straight, size).noseBelowEyes + 0.05);
    expect(firstInstruction(up, size).text).toBe('Lower your chin a little');
    expect(firstInstruction(down, size).text).toBe('Lift your chin a little');
  });

  it.each(['straight', 'straightFlipped', 'selfie', 'darkSkin'] as const)('%s: nothing to fix', (name) => {
    expect(firstInstruction(inFrontOfCamera(name, size), size).code).toBeNull();
  });

  it('eyes shut, mouth open', () => {
    expect(firstInstruction(inFrontOfCamera('eyesClosed', size), size).text).toBe('Open your eyes');
    expect(firstInstruction(inFrontOfCamera('mouthOpen', size), size).text).toBe('Close your mouth');
    expect(firstInstruction(inFrontOfCamera('bigSmile', size), size).text).toBe('Close your mouth'); // teeth showing
  });
});

describe('who is in the picture', () => {
  it('guides the nearest person, and says there is a second one', () => {
    const near = inFrontOfCamera('straight'), far = inFrontOfCamera('turnedToFrameLeft');
    const small = far.faceLandmarks[0].map((p) => ({ ...p, x: 0.1 + p.x * 0.3, y: 0.1 + p.y * 0.3 }));
    const both: Result = {
      faceLandmarks: [small, near.faceLandmarks[0]],
      faceBlendshapes: [far.faceBlendshapes[0], near.faceBlendshapes[0]],
      facialTransformationMatrixes: [far.facialTransformationMatrixes[0], near.facialTransformationMatrixes[0]],
    };
    const { m, code } = firstInstruction(both);
    expect(code).toBe('MANY_FACES');
    expect(Math.abs(m.face!.bio.yaw)).toBeLessThan(3);
  });

  it('nobody', () => {
    expect(firstInstruction({ faceLandmarks: [], faceBlendshapes: [], facialTransformationMatrixes: [] }).code).toBe('NO_FACE');
  });
});

// Reading photos takes seconds on a busy build server.
describe('light on real skin', { timeout: 60_000 }, () => {
  /** The camera analyses a small copy too, and it is enough: see the test at the end. */
  const COPY_PX = 330;

  /** The light on a photo, times `shade(x)`: x runs from 0 at the picture's left to 1 at its right. */
  async function lightOn(name: Name, shade: (x: number) => number = () => 1, copyPx = COPY_PX): Promise<FaceLight> {
    const { photo, box: [left, top, width, height] } = fixture.faces[name];
    const copy = Math.min(1, copyPx / Math.max(width, height));
    const { data, info } = await sharp(path.join(process.cwd(), photo))
      .extract({ left, top, width, height }).resize(Math.round(width * copy)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const byColumn = Array.from({ length: info.width }, (_, x) => shade(x / info.width));
    for (let i = 0; i < data.length; i++) if (i % 4 !== 3) data[i] = Math.min(255, data[i] * byColumn[(i >> 2) % info.width]);
    return toMeasurement(asSeen(name), { width, height, at: 0 }, getBiometricConfig(US), (bio) =>
      measureFaceLight({ data, width: info.width, height: info.height, channels: 4 }, bio),
    ).face!.light!;
  }
  const instruction = (name: Name, light: FaceLight) => firstInstruction(inFrontOfCamera(name), PHONE, US, light);

  /** Light falling off smoothly across the face, as from a window at one side. */
  const darkerToTheRight = (x: number) => 1 - 0.45 / (1 + Math.exp(-(x - 0.5) * 14));
  const darkerToTheLeft = (x: number) => darkerToTheRight(1 - x);

  it.each(['straight', 'selfie', 'darkSkin', 'headscarf'] as const)('%s: evenly lit, nothing to say about the light', async (name) => {
    const light = await lightOn(name);
    expect(Math.abs(light.side)).toBeLessThan(0.2);
    expect(['TOO_DARK', 'TOO_BRIGHT', 'SHADOW']).not.toContain(instruction(name, light).code);
  });

  it.each(['straight', 'selfie', 'darkSkin'] as const)('%s with a window at one side: turn toward it', async (name) => {
    // Dark on the picture's right = dark on their own left, so the light is on their own right.
    const fromOwnRight = await lightOn(name, darkerToTheRight);
    expect(fromOwnRight.side).toBeLessThan(-0.5);
    expect(instruction(name, fromOwnRight)).toMatchObject({ code: 'SHADOW', text: 'Turn your body to your right, toward the light' });
    const fromOwnLeft = await lightOn(name, darkerToTheLeft);
    expect(fromOwnLeft.side).toBeGreaterThan(0.5);
    expect(instruction(name, fromOwnLeft)).toMatchObject({ code: 'SHADOW', text: 'Turn your body to your left, toward the light' });
  });

  it.each([['turnedToFrameLeft', 'left'], ['turnedToFrameRight', 'right']] as const)('%s at a white wall: it is about the head, not the light', async (name, way) => {
    // The wall next to the nose is white. It must not pass for a burnt-out face.
    expect(instruction(name, await lightOn(name))).toMatchObject({ code: 'TURNED', toward: way });
  });

  it('a white wall is not a burnt-out face', async () => {
    for (const name of ['straight', 'selfie', 'darkSkin', 'headscarf'] as const) {
      expect((await lightOn(name)).quality.overExposureScore, name).toBeLessThan(0.01);
    }
    expect((await lightOn('selfie', () => 2)).quality.overExposureScore).toBeGreaterThan(0.3);
  });

  it('a dark room and a glaring lamp', async () => {
    expect(instruction('selfie', await lightOn('selfie', () => 0.3)).code).toBe('TOO_DARK');
    expect(instruction('selfie', await lightOn('selfie', () => 2)).code).toBe('TOO_BRIGHT');
  });

  it('gives the same answer on the small copy as on the full picture', async () => {
    const [full, small] = [await lightOn('selfie', darkerToTheRight, Infinity), await lightOn('selfie', darkerToTheRight)];
    expect(small.side).toBeCloseTo(full.side, 1);
    expect(Math.abs(small.quality.meanBrightness - full.quality.meanBrightness)).toBeLessThan(2);
    expect(Math.abs(small.quality.shadowScore - full.quality.shadowScore)).toBeLessThan(0.02);
    expect(Math.abs(small.scene - full.scene)).toBeLessThan(2);
  });
});
