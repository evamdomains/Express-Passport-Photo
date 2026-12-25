import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { analyzeClarity } from '@/lib/clarity-analysis';
import { CLARITY, CLARITY_FACE_WIDTH, clarityBox, evaluateClarity, measureClarity } from '@/lib/face/face-clarity';
import type { BiometricData } from '@/types/biometric';

/**
 * Drawn faces, so that the amount of blur and what covers the face are known exactly.
 * The face is drawn at the size it is measured at, so one pixel is one unit of blur.
 */
type RGB = readonly [number, number, number];
const W = 480, H = 640;
const EYES = { x: 240, y: 270 }, TO_CHIN = 180, TO_FOREHEAD = 140;

const SKINS: Record<string, RGB> = { light: [224, 188, 168], medium: [196, 150, 122], brown: [140, 96, 72], deep: [78, 52, 42] };
const WALL: RGB = [226, 226, 223], INK: RGB = [38, 28, 24], BEARD: RGB = [58, 42, 36];
const MASK: RGB = [168, 200, 222], PACIFIER: RGB = [70, 130, 200];

interface Face {
  skin?: RGB;
  /** 1 = dark brows and lashes, 0 = none. A baby's are faint. */
  ink?: number;
  /** Degrees; positive = the eye on the right of the picture is lower. */
  tilt?: number;
  wearing?: 'mask' | 'pacifier' | 'beard';
}

function bio(tilt = 0): BiometricData {
  const upright = Math.cos((tilt * Math.PI) / 180);
  // `roll` is measured on 0..1 coordinates.
  const roll = (Math.atan((Math.tan((tilt * Math.PI) / 180) * W) / H) * 180) / Math.PI;
  return {
    faceDetected: true, faceCount: 1, imageWidth: W, imageHeight: H,
    crownY: 0, chinY: EYES.y + TO_CHIN * upright, faceHeight: (TO_CHIN + TO_FOREHEAD) * upright * 1.3,
    faceWidth: CLARITY_FACE_WIDTH * upright, faceRatio: 0.65, faceHeightNorm: 0.65,
    faceCenterXNorm: EYES.x / W, eyeCenterYNorm: EYES.y / H, leftEyeY: EYES.y, rightEyeY: EYES.y,
    eyesOpen: true, eyeOpenness: 0.3, yaw: 0, pitch: 0, roll, headTilt: roll,
    mouthOpen: false, mouthGap: 0.02, smileScore: 0, mouthState: 'NEUTRAL', teethVisibilityScore: 0,
  };
}

const inOval = (x: number, y: number, rx: number, ry: number) => (x / rx) ** 2 + (y / ry) ** 2 < 1;
const mix = (a: RGB, b: RGB, share: number) => a.map((v, c) => v + (b[c] - v) * share) as unknown as RGB;

/** Colour at a place on the face, in pixels from the point between the eyes. */
function colourAt(x: number, y: number, { skin = SKINS.medium, ink = 1, wearing }: Face): RGB {
  if (!inOval(x, y - 20, 128, 168)) return WALL;
  if (wearing === 'mask' && y > 40) return MASK;
  if (wearing === 'pacifier' && inOval(x, y - 118, 62, 36)) return PACIFIER;
  const eye = Math.abs(x) - 58;
  if (inOval(eye, y, 11, 11)) return mix(skin, INK, ink);
  if (inOval(eye, y, 28, 13)) return mix(skin, [236, 230, 226], ink);
  if (Math.abs(eye) < 34 && Math.abs(y + 36) < 5) return mix(skin, INK, ink * 0.8);
  if (inOval(Math.abs(x) - 11, y - 72, 6, 3)) return mix(skin, INK, ink * 0.7);
  if (inOval(x, y - 118, 36, wearing === 'beard' ? 4 : 11)) return mix(skin, [skin[0] * 0.86, skin[1] * 0.5, skin[2] * 0.52], 0.8);
  if (wearing === 'beard' && y > 84) return BEARD;
  return skin;
}

/** The photo as raw RGB. Drawn twice as large and shrunk, for the soft edges a lens gives. */
async function draw(face: Face = {}): Promise<Buffer> {
  const angle = ((face.tilt ?? 0) * Math.PI) / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const large = Buffer.alloc(W * H * 12);
  for (let row = 0, i = 0; row < H * 2; row++) {
    for (let column = 0; column < W * 2; column++, i += 3) {
      const dx = (column + 0.5) / 2 - EYES.x, dy = (row + 0.5) / 2 - EYES.y;
      large.set(colourAt(dx * cos + dy * sin, dy * cos - dx * sin, face), i);
    }
  }
  return sharp(large, { raw: { width: W * 2, height: H * 2, channels: 3 } }).resize(W, H).raw().toBuffer();
}

const asImage = (raw: Buffer) => sharp(raw, { raw: { width: W, height: H, channels: 3 } });
const blurred = (raw: Buffer, sigma: number) => asImage(raw).blur(sigma).raw().toBuffer();

/** A hand that moves while the photo is taken: every pixel smeared along one direction. */
function shaken(raw: Buffer, length: number, direction: 'across' | 'down'): Buffer {
  const step = direction === 'across' ? 3 : W * 3;
  const out = Buffer.from(raw);
  for (let i = 0; i + length * step < raw.length; i++) {
    let sum = 0;
    for (let k = 0; k < length; k++) sum += raw[i + k * step];
    out[i] = sum / length;
  }
  return out;
}

function withGrain(raw: Buffer, strength: number): Buffer {
  let seed = 1; // the same grain on every run
  return Buffer.from(raw.map((v) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return Math.min(255, Math.max(0, v + (((seed >> 8) % 1001) / 500 - 1) * strength));
  }));
}

function measure(raw: Buffer, tilt = 0) {
  const face = bio(tilt);
  const box = clarityBox(face)!;
  const data = Buffer.alloc(box.width * box.height * 3);
  for (let y = 0; y < box.height; y++) {
    const from = ((box.top + y) * W + box.left) * 3;
    raw.copy(data, y * box.width * 3, from, from + box.width * 3);
  }
  // This face is as wide as the one the check wants, so nothing is resized here.
  return measureClarity({ data, width: box.width, height: box.height, channels: 3 }, face)!;
}
const verdict = (raw: Buffer, infant = false, tilt = 0) => evaluateClarity(measure(raw, tilt), infant);

let plain: Buffer;
beforeAll(async () => { plain = await draw(); });

describe('is the face in focus?', () => {
  it('measures how much blur there is', async () => {
    const own = measure(plain).blur;
    expect(own).toBeLessThan(1.5);
    for (const sigma of [1.5, 2, 3, 4]) {
      const expected = Math.hypot(own, sigma);
      const { blur } = measure(await blurred(plain, sigma));
      expect(Math.abs(blur - expected) / expected).toBeLessThan(0.15);
    }
  });

  it('a sharp face passes, a soft one warns and a blurred one is refused', async () => {
    expect(verdict(plain).focus.status).toBe('PASS');
    expect(verdict(await blurred(plain, 2)).focus.status).toBe('WARNING');
    expect(verdict(await blurred(plain, 3)).focus.status).toBe('FAIL');
  });

  it.each(['across', 'down'] as const)('a hand that shook %s is refused, although half of the edges stay sharp', (direction) => {
    expect(verdict(shaken(plain, 12, direction)).focus.status).toBe('FAIL');
  });

  it('smooth skin and faint brows do not count as blur, on any skin', async () => {
    for (const skin of Object.values(SKINS)) {
      const faint = await draw({ skin, ink: 0.3 });
      expect(verdict(faint).focus.status).toBe('PASS');
      expect(verdict(await blurred(faint, 3)).focus.status).toBe('FAIL');
    }
  });

  it('grain neither hides blur nor looks like it', async () => {
    expect(verdict(withGrain(plain, 14)).focus.status).toBe('PASS');
    expect(verdict(withGrain(await blurred(plain, 3.5), 14)).focus.status).toBe('FAIL');
  });

  it.each([-20, 20])('a head tilted by %i degrees gives the same answer', async (tilt) => {
    const photo = await draw({ tilt });
    expect(Math.abs(measure(photo, tilt).blur - measure(plain).blur)).toBeLessThan(0.3);
    expect(verdict(photo, false, tilt).covered).toBeNull();
  });
});

describe('is something in front of the face?', () => {
  it.each(Object.entries(SKINS))('%s skin: an uncovered face is fine, with a beard too; a mask is not', async (_name, skin) => {
    expect(verdict(await draw({ skin })).covered).toBeNull();
    expect(verdict(await draw({ skin }), true).covered).toBeNull();
    expect(verdict(await draw({ skin, wearing: 'beard' })).covered).toBeNull();
    expect(verdict(await draw({ skin, wearing: 'mask' })).covered).toMatch(/mask/i);
  });

  it('a pacifier over a baby’s mouth', async () => {
    expect(verdict(await draw({ skin: SKINS.light, ink: 0.4, wearing: 'pacifier' }), true).covered).toMatch(/pacifier/i);
  });

  it('a beard that hides an adult’s lips completely is not a cover: the nose is still there', () => {
    expect(evaluateClarity({ blur: 1.2, nose: 0, mouth: CLARITY.covered - 5 }).covered).toBeNull();
  });
});

it('nothing measured means no verdict', () => {
  expect(evaluateClarity(undefined)).toMatchObject({ focus: { status: 'PASS' }, covered: null });
  expect(clarityBox({ ...bio(), faceDetected: false })).toBeNull();
  expect(clarityBox({ ...bio(), faceWidth: NaN })).toBeNull();
});

describe('the server repeats the check on the uploaded file', () => {
  const upload = (raw: Buffer) => asImage(raw).jpeg({ quality: 90 }).toBuffer();

  it('a clear face, a blurred one and a covered one', async () => {
    expect(await analyzeClarity(await upload(plain), bio(), false)).toEqual({ measured: true, problem: null });
    expect((await analyzeClarity(await upload(await blurred(plain, 4)), bio(), false)).problem).toMatch(/blurry/i);
    expect((await analyzeClarity(await upload(await draw({ wearing: 'mask' })), bio(), false)).problem).toMatch(/covered/i);
  });

  it('looks at the upright photo when a phone saved it on its side', async () => {
    const lying = await asImage(plain).rotate(-90).withMetadata({ orientation: 6 }).jpeg({ quality: 90 }).toBuffer();
    expect(await analyzeClarity(lying, bio(), false)).toEqual({ measured: true, problem: null });
  });

  it('judges the size of the finished photo: detail of a large one is not needed, a small one gets enlarged', async () => {
    const sized = async (raw: Buffer, by: number) => ({
      photo: await asImage(raw).resize(W * by, H * by, { kernel: 'cubic' }).png().toBuffer(),
      face: { ...bio(), imageWidth: W * by, imageHeight: H * by, chinY: bio().chinY * by, faceHeight: bio().faceHeight * by, faceWidth: bio().faceWidth * by },
    });
    const large = await sized(plain, 3);
    expect((await analyzeClarity(large.photo, large.face, false)).problem).toBeNull();
    const tiny = await sized(plain, 0.2);
    expect((await analyzeClarity(tiny.photo, tiny.face, false)).problem).toMatch(/blurry/i);
  });

  it('says so when the face can not be read', async () => {
    const unread = { measured: false, problem: null };
    expect(await analyzeClarity(Buffer.from('not a photo'), bio(), false)).toEqual(unread);
    expect(await analyzeClarity(await upload(plain), { ...bio(), imageWidth: W * 2, imageHeight: H * 2, chinY: 900 }, false)).toEqual(unread);
  });
});
