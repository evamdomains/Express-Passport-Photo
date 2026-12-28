import { beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { getBiometricConfig } from '@/lib/face/biometric-config';
import { composePassportPhoto } from '@/lib/sharp-utils';
import type { DocumentSpec, DocumentTypeId } from '@/types/document';
import { finishPassportPhoto } from '..';
import { enlargeWithGrain, keepPixels, look, sit, SKIN, stopsBetween, type Portrait, type RGB, type Sitting } from './sitter';

const light = vi.hoisted(() => ({ correct: true }));
vi.mock('../limits', async (original) => ({
  ...(await original<typeof import('../limits')>()),
  get CORRECT_LIGHT() { return light.correct; },
}));
beforeEach(() => { light.correct = true; });
// Real photos go through the whole finisher here, and test machines can be slow or busy.
vi.setConfig({ testTimeout: 60_000 });

const US = DOCUMENT_SPECS.us_passport;
const CANADA = DOCUMENT_SPECS.canadian_passport;

const finish = (photo: Portrait, spec: DocumentSpec = US) =>
  finishPassportPhoto({ ...photo, spec, cfg: getBiometricConfig(spec) });

async function jpegOf(photo: Portrait, spec?: DocumentSpec): Promise<Buffer> {
  const result = await finish(photo, spec);
  if (!result.ok) throw new Error(result.errors[0]);
  return result.jpeg;
}
const finished = async (sitting: Sitting, spec?: DocumentSpec) => look(await jpegOf(await sit(sitting), spec));
const refusal = async (sitting: Sitting, spec?: DocumentSpec) => {
  const result = await finish(await sit(sitting), spec);
  return result.ok ? 'accepted' : result.errors[0];
};

/** Largest difference between two colours, in levels of 255. */
const apart = (a: RGB, b: RGB) => Math.max(...a.map((v, c) => Math.abs(v - b[c])));
/** Cut out from a green wall by a remover that leaves its colour in the outline. */
const ON_GREEN: Sitting = { halo: true, wall: [40, 160, 50] };
const LEFT_CHEEK = [-0.4, 0.35] as const;
const RIGHT_CHEEK = [0.4, 0.35] as const;

/** What each authority asks for. Heads are measured on paper, from the chin to the top of the hair. */
const US_RULES = { width: 600, height: 600, density: 300, headMm: [25.4, 34.9] };
const CANADA_RULES = { width: 1181, height: 1654, density: 600, headMm: [31, 36] };
const OFFICIAL: Record<DocumentTypeId, typeof US_RULES> = {
  us_passport: US_RULES,
  us_visa: US_RULES,
  baby_passport: US_RULES,
  canadian_passport: CANADA_RULES,
  canadian_pr_card: CANADA_RULES,
};

describe.each(Object.values(DOCUMENT_SPECS))('finished photo for $id', (spec) => {
  const { headMm, ...official } = OFFICIAL[spec.id];

  it('has the official size, resolution and framing, on white, with no body edge in sight', async () => {
    const jpeg = await jpegOf(await sit(), spec);
    const file = await sharp(jpeg).metadata();
    expect(file).toMatchObject({ format: 'jpeg', space: 'srgb', channels: 3, ...official });
    expect(file.icc).toBeDefined();
    const onPaper = (px: number) => (px / official.density) * 25.4;
    expect(onPaper(official.width)).toBeCloseTo(spec.widthMm, 1);
    expect(onPaper(official.height)).toBeCloseTo(spec.heightMm, 1);

    const photo = await look(jpeg);
    expect(onPaper(photo.headSize * photo.height)).toBeGreaterThan(headMm[0]);
    expect(onPaper(photo.headSize * photo.height)).toBeLessThan(headMm[1]);
    const cfg = getBiometricConfig(spec);
    expect(photo.headSize).toBeGreaterThan(cfg.faceRatioMin + 0.015);
    expect(photo.headSize).toBeLessThan(cfg.faceRatioMax - 0.015);
    expect(photo.eyeLine).toBeGreaterThan(cfg.eyeLineFromTopMin);
    expect(photo.eyeLine).toBeLessThan(cfg.eyeLineFromTopMax);
    expect(Math.abs(photo.offCentre)).toBeLessThan(0.01);
    expect(photo.at(2, 2)).toEqual([255, 255, 255]);
    expect(photo.at(photo.width - 3, 2)).toEqual([255, 255, 255]);
    expect(photo.at(photo.width / 2, photo.height - 1)[0]).toBeLessThan(60); // the shirt reaches the lower edge
  });
});

it.each([
  { spec: DOCUMENT_SPECS.us_visa, limit: 240_000 },
  { spec: DOCUMENT_SPECS.canadian_pr_card, limit: 4_000_000 },
])('stays under the $limit bytes allowed online for $spec.id, even when full of fine detail', async ({ spec, limit }) => {
  const photo = await sit();
  const plain = await jpegOf(photo, spec);
  const detailed = await jpegOf({ ...photo, cutout: await enlargeWithGrain(photo.cutout, 4) }, spec);
  expect(detailed.length).toBeGreaterThan(2 * plain.length); // the detail does reach the file
  expect(detailed.length).toBeLessThan(limit);
});

describe('levelling a tilted head', () => {
  it.each([-14, -8, 8, 14])('%i degrees on a portrait photo comes out level, still framed right', async (tilt) => {
    const photo = await finished({ tilt });
    expect(Math.abs(photo.tilt)).toBeLessThan(0.4);
    expect(Math.abs(photo.offCentre)).toBeLessThan(0.01);
    expect(photo.headSize).toBeCloseTo((await finished({})).headSize, 1);
  });

  it('asks for a new photo when the head is tilted too far', async () => {
    expect(await refusal({ tilt: 18 })).toMatch(/tilted too far.*Hold it straight/);
  });
});

describe('photos that cut off the body', () => {
  it('enlarges the head just enough to hide shoulders cut off at the sides', async () => {
    const photo = await finished({ width: 298 });
    expect(photo.headSize).toBeGreaterThan((await finished({})).headSize + 0.01);
    expect(photo.headSize).toBeLessThanOrEqual(0.68);
    const bottom = photo.height - 2;
    for (const x of [0, 4, photo.width - 5, photo.width - 1]) expect(photo.at(x, bottom)[0]).toBeLessThan(60); // shirt, no white strip
  });

  it('refuses with an instruction when no official size can hide the cut', async () => {
    expect(await refusal({ width: 244 })).toMatch(/^Your shoulders are cut off at the side.*farther away.*both shoulders/);
    expect(await refusal({ height: 380 })).toMatch(/^Your shoulders are cut off at the bottom.*farther away/);
    expect(await refusal({ eyeY: 80 })).toMatch(/^Your head is cut off at the top.*farther away/);
    expect(await refusal({ eyeX: 40 })).toMatch(/^Your head is cut off at the side.*in the middle/);
    expect(await refusal({ width: 244 }, DOCUMENT_SPECS.baby_passport)).toMatch(/^Your baby's shoulders are cut off at the side/);
  });

  it('keeps all of a high bun in the picture, and refuses hair that cannot fit', async () => {
    const photo = await finished({ hair: 2.4, eyeY: 311 });
    expect(photo.top).toBeGreaterThan(5);
    expect(photo.headSize).toBeGreaterThan(0.5);
    expect(await refusal({ hair: 3.6, eyeY: 338 })).toMatch(/hair.*does not fit/);
  });
});

describe('light, with CORRECT_LIGHT on', () => {
  it.each(Object.entries(SKIN))('leaves an evenly lit, well exposed photo alone: %s skin', async (_, skin) => {
    const photo = await sit({ skin });
    const jpeg = await jpegOf(photo);
    const cheek = (await look(jpeg)).colour(...LEFT_CHEEK);
    expect(apart(cheek, skin)).toBeLessThanOrEqual(2);
    light.correct = false;
    expect(jpeg.equals(await jpegOf(photo))).toBe(true); // not one pixel is touched
  });

  it('softens a mild side shadow by the same amount on every skin, and only on the dark side', async () => {
    const removed: number[] = [];
    for (const skin of Object.values(SKIN)) {
      const photo = await sit({ skin, sideLight: 1.5 });
      const on = await look(await jpegOf(photo));
      light.correct = false;
      const off = await look(await jpegOf(photo));
      light.correct = true;

      const before = stopsBetween(off.colour(...LEFT_CHEEK), off.colour(...RIGHT_CHEEK));
      const after = stopsBetween(on.colour(...LEFT_CHEEK), on.colour(...RIGHT_CHEEK));
      expect(after).toBeLessThan(before * 0.75);
      expect(after).toBeGreaterThan(before * 0.4); // the face keeps its shape
      removed.push(before - after);

      expect(apart(on.colour(...LEFT_CHEEK), off.colour(...LEFT_CHEEK))).toBeLessThanOrEqual(1);
      const [r, , b] = on.colour(...RIGHT_CHEEK), [r0, , b0] = off.colour(...RIGHT_CHEEK);
      expect(r / b).toBeCloseTo(r0 / b0, 1); // lighter, same colour
      expect(apart(on.colour(1.2, 2.3), off.colour(1.2, 2.3))).toBeLessThanOrEqual(1); // gone by the shoulders
    }
    expect(Math.max(...removed) - Math.min(...removed)).toBeLessThan(0.05);
  });

  it('fills a shadow on either side, without a visible seam', async () => {
    const photo = await sit({ sideLight: 1 / 1.5 });
    const on = await look(await jpegOf(photo));
    light.correct = false;
    const off = await look(await jpegOf(photo));
    expect(on.colour(...LEFT_CHEEK)[1]).toBeGreaterThan(off.colour(...LEFT_CHEEK)[1] + 5);
    const added = Array.from({ length: 45 }, (_, i) => -0.55 + i * 0.025).map((x) => on.colour(x, 0.35)[1] - off.colour(x, 0.35)[1]);
    for (let i = 1; i < added.length; i++) expect(Math.abs(added[i] - added[i - 1])).toBeLessThanOrEqual(2);
  });

  it('brightens an under-exposed photo by a bounded amount, equally for every skin', async () => {
    const added: number[] = [];
    for (const skin of Object.values(SKIN)) {
      const photo = await sit({ skin, light: 0.35 });
      const on = (await look(await jpegOf(photo))).colour(...LEFT_CHEEK);
      light.correct = false;
      added.push(stopsBetween(on, (await look(await jpegOf(photo))).colour(...LEFT_CHEEK)));
      light.correct = true;
    }
    expect(Math.min(...added)).toBeGreaterThan(0.4);
    expect(Math.max(...added)).toBeLessThan(0.95);
    expect(Math.max(...added) - Math.min(...added)).toBeLessThan(0.1);
  });

  it('takes out part of a warm cast, but is not fooled by a warm wall', async () => {
    const warmth = ([r, , b]: RGB) => r / b;
    const lamp = await sit({ light: [1.15, 1, 0.62] });
    const on = (await look(await jpegOf(lamp))).colour(...LEFT_CHEEK);
    const wall = (await finished({ wall: [236, 205, 150] })).colour(...LEFT_CHEEK);
    light.correct = false;
    const off = (await look(await jpegOf(lamp))).colour(...LEFT_CHEEK);
    expect(warmth(on)).toBeLessThan(warmth(off) - 0.1);
    expect(warmth(on)).toBeGreaterThan(warmth(SKIN.medium));
    expect(apart(wall, SKIN.medium)).toBeLessThanOrEqual(2);
  });
});

it('with CORRECT_LIGHT off, only turns, crops and resizes the face, and still cleans up the rest', async () => {
  light.correct = false;
  const shadow = await finished({ sideLight: 1.5 });
  expect(stopsBetween(shadow.colour(...LEFT_CHEEK), shadow.colour(...RIGHT_CHEEK))).toBeGreaterThan(0.45);
  const dim = await finished({ light: 0.35 });
  expect(dim.colour(...LEFT_CHEEK)[0]).toBeLessThan(128);

  const photo = await finished({ tilt: 8, ...ON_GREEN });
  expect(Math.abs(photo.tilt)).toBeLessThan(0.4);
  expect(apart(photo.colour(...LEFT_CHEEK), SKIN.medium)).toBeLessThanOrEqual(2);
  expect(photo.greenRim).toBe(0);
});

describe('the uploaded photo', () => {
  it('is used to clear the old background from the outline, without thinning the hair', async () => {
    const photo = await sit(ON_GREEN);
    const cleaned = await look(await jpegOf(photo));
    expect(cleaned.greenRim).toBe(0);
    const untouched = await look(await jpegOf({ ...photo, original: Buffer.from('unreadable') }));
    expect(untouched.greenRim).toBeGreaterThan(300); // so the zero above means something

    const ideal = await finished({ wall: ON_GREEN.wall });
    expect(Math.abs(cleaned.top - ideal.top)).toBeLessThanOrEqual(1);
    expect(apart(cleaned.colour(0, -1), ideal.colour(0, -1))).toBeLessThanOrEqual(1);
  });

  it.each([3, 6, 8])('may carry EXIF orientation %i', async (orientation) => {
    const upright = await sit(ON_GREEN);
    const back = { 3: 180, 6: 270, 8: 90 }[orientation];
    const turned = await sharp(upright.original).rotate(back).toBuffer();
    const original = await sharp(turned).withMetadata({ orientation }).jpeg({ quality: 98, chromaSubsampling: '4:4:4' }).toBuffer();
    expect((await look(await jpegOf({ ...upright, original }))).greenRim).toBe(0);
  });

  it('may be unreadable (HEIC): the cut-out alone gives the same framing', async () => {
    const photo = await sit({ tilt: 5 });
    const [readable, unreadable] = [await look(await jpegOf(photo, CANADA)), await look(await jpegOf({ ...photo, original: Buffer.from('ftypheic') }, CANADA))];
    expect(unreadable.headSize).toBeCloseTo(readable.headSize, 2);
    expect(unreadable.eyeLine).toBeCloseTo(readable.eyeLine, 2);
    expect(Math.abs(unreadable.tilt)).toBeLessThan(0.4);
  });

  it('may be larger than the cut-out', async () => {
    const small = await sit({ wall: ON_GREEN.wall });
    const { original } = await sit({ wall: ON_GREEN.wall, width: 960, height: 1280, unit: 176, eyeY: 534 });
    const photo = { ...small, original, cutout: await keepPixels(original, small.cutout) };
    const cleaned = await look(await jpegOf(photo));
    const untouched = await look(await jpegOf({ ...photo, original: Buffer.from('unreadable') }));
    expect(cleaned.greenRim).toBeLessThan(untouched.greenRim * 0.1);
  });
});

it('falls back to the plain crop when the browser measured no face', async () => {
  const { original, cutout, biometric } = await sit();
  const result = await finish({ original, cutout, biometric: { ...biometric, faceDetected: false } });
  expect(result.ok && result.jpeg.equals(await composePassportPhoto(cutout, US))).toBe(true);
});
