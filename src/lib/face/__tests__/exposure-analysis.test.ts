import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { analyzeExposure } from '@/lib/exposure-analysis';
import { exposureBox, measureExposure } from '@/lib/face/exposure-metrics';
import type { BiometricData } from '@/types/biometric';

const W = 240, H = 240;

async function flat(v: number): Promise<Buffer> {
  return sharp(Buffer.alloc(W * H * 3, v), { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
}
async function split(l: number, r: number): Promise<Buffer> {
  const b = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = x < W / 2 ? l : r; const i = (y * W + x) * 3; b[i] = b[i + 1] = b[i + 2] = v; }
  return sharp(b, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
}
function bio(over: Partial<BiometricData> = {}): BiometricData {
  return {
    faceDetected: true, faceCount: 1, imageWidth: W, imageHeight: H,
    crownY: 10, chinY: 230, faceHeight: 220, faceWidth: 220, faceRatio: 0.9,
    faceCenterXNorm: 0.5, eyeCenterYNorm: 0.4, faceHeightNorm: 0.9,
    leftEyeY: 96, rightEyeY: 96, eyesOpen: true, yaw: 0, pitch: 0, roll: 0, headTilt: 0,
    mouthOpen: false, mouthGap: 0.01, smileScore: 0.05, mouthState: 'NEUTRAL', teethVisibilityScore: 0, ...over,
  };
}

describe('exposure analysis', () => {
  it('well-lit face → PASS', async () => {
    const r = await analyzeExposure(await flat(140), bio(), W, H);
    expect(r.status).toBe('PASS');
    expect(r.brightnessScore!).toBeGreaterThan(120);
  });

  it('very dark face → FAIL (underexposed)', async () => {
    const r = await analyzeExposure(await flat(30), bio(), W, H);
    expect(r.status).toBe('FAIL');
    expect(r.reason).toMatch(/underexposed|dark/i);
  });

  it('blown-out face → FAIL (overexposed)', async () => {
    const r = await analyzeExposure(await flat(245), bio(), W, H);
    expect(r.status).toBe('FAIL');
    expect(r.reason).toMatch(/overexposed|bright/i);
  });

  it('uneven left/right lighting → FAIL, balance score high', async () => {
    const r = await analyzeExposure(await split(80, 170), bio(), W, H);
    expect(r.status).toBe('FAIL');
    expect(r.lightingBalanceScore!).toBeGreaterThan(60);
  });

  it('no face → not analyzed (PASS, null scores — never a false alarm)', async () => {
    const r = await analyzeExposure(await flat(140), bio({ faceDetected: false }), W, H);
    expect(r.status).toBe('PASS');
    expect(r.brightnessScore).toBeNull();
  });
});

// ── Side light on skin, made the way a lamp makes it: in linear light ──

type RGB = [number, number, number];
const SKIN: Record<string, RGB> = { light: [214, 178, 158], medium: [196, 150, 122], brown: [140, 96, 72], deep: [92, 62, 50] };
const toLinear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const toByte = (l: number) => Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055));

/** A face-sized patch of skin. The left cheek gets `ratio` times the light of the right one. */
function litSkin(skin: RGB, ratio: number, paint?: (x: number, y: number) => RGB | undefined): Buffer {
  const b = Buffer.alloc(W * H * 3);
  for (let x = 0; x < W; x++) {
    // The cheeks compared by the check sit around a quarter and three quarters across.
    const across = Math.min(1, Math.max(0, (x / W - 0.25) / 0.5));
    const lit = skin.map((v) => toByte(toLinear(v) * ratio ** -across));
    for (let y = 0; y < H; y++) b.set(paint?.(x, y) ?? lit, (y * W + x) * 3);
  }
  return b;
}
const asPng = (raw: Buffer) => sharp(raw, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
const check = async (raw: Buffer) => analyzeExposure(await asPng(raw), bio(), W, H);

describe('shadow on one side of the face', () => {
  it('a moderate shadow (one side gets twice the light) → FAIL, and says what to do', async () => {
    const r = await check(litSkin(SKIN.light, 2));
    expect(r.status).toBe('FAIL');
    expect(r.reason).toMatch(/one side of the face is in shadow/i);
    expect(r.reason).toMatch(/window or lamp/i);
  });

  it('mild side light passes: it is evened out when the photo is finished', async () => {
    expect((await check(litSkin(SKIN.light, 1.15))).status).toBe('PASS');
    // Evenly lit babies measure as much as this, so there is nothing to say about it.
    expect((await check(litSkin(SKIN.light, 1.45))).status).toBe('PASS');
    expect((await check(litSkin(SKIN.light, 1.55))).status).toBe('WARNING');
  });

  it('measures the same light the same way on every skin tone', () => {
    // The whole patch is the face box here, so no cropping is needed.
    const face = bio({ crownY: 0, faceWidth: W, chinY: H, faceHeight: H * 1.3 });
    const share = (tone: string, ratio: number) => {
      const m = measureExposure({ data: litSkin(SKIN[tone], ratio), width: W, height: H, channels: 3 }, face)!;
      return m.lightingBalanceScore / m.meanBrightness;
    };
    for (const ratio of [1, 1.15, 1.55, 2, 3]) {
      const onLightSkin = share('light', ratio);
      for (const tone of ['medium', 'brown', 'deep']) {
        expect(Math.abs(share(tone, ratio) - onLightSkin), `${tone} at ${ratio}`).toBeLessThan(0.01);
      }
    }
  });

  it('gives light and dark skin the same verdict for the same shadow', async () => {
    for (const ratio of [1.15, 1.55, 2, 3]) {
      const light = await check(litSkin(SKIN.light, ratio));
      const dark = await check(litSkin([170, 122, 94], ratio));
      expect(dark.status, `at ${ratio}`).toBe(light.status);
      expect(dark.reason).toBe(light.reason);
    }
  });

  it('a dark fringe over half the forehead is not a shadow', async () => {
    const fringe = (x: number, y: number): RGB | undefined => (y < 75 && x < W / 2 ? [38, 28, 24] : undefined);
    const r = await check(litSkin(SKIN.light, 1, fringe));
    expect(r.status).toBe('PASS');
    expect(r.lightingBalanceScore!).toBeLessThan(5);
  });
});

describe('phone photos stored sideways (EXIF)', () => {
  // Skin with a 2:1 shadow in an otherwise black, non-square picture: reading the
  // wrong pixels changes every number.
  const PW = 300, PH = 420;
  const sideways = bio({ imageWidth: PW, imageHeight: PH, crownY: 70, chinY: 310, faceHeight: 240, eyeCenterYNorm: 190 / PH, faceCenterXNorm: 170 / PW });

  it.each([[1, 0], [3, 180], [6, 270], [8, 90]])('orientation %i gives the numbers of the upright photo', async (orientation, turn) => {
    const upright = sharp({ create: { width: PW, height: PH, channels: 3, background: '#000' } })
      .composite([{ input: await asPng(litSkin(SKIN.light, 2)), left: 50, top: 80 }]);
    const reference = await analyzeExposure(await upright.png().toBuffer(), sideways, PW, PH);
    const stored = await sharp(await upright.png().toBuffer()).rotate(turn).png().toBuffer();
    const asUploaded = await sharp(stored).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).withMetadata({ orientation }).toBuffer();

    const r = await analyzeExposure(asUploaded, sideways, PW, PH);
    expect(reference.reason).toMatch(/one side/i);
    expect(r.reason).toBe(reference.reason);
    expect(Math.abs(r.brightnessScore! - reference.brightnessScore!)).toBeLessThan(1);
    expect(Math.abs(r.lightingBalanceScore! - reference.lightingBalanceScore!)).toBeLessThan(1);
  });
});

// ── A drawn person: skin, hair, eyes and a wall, under light we choose ──

const WHITE_WALL: RGB = [244, 243, 240];
const GREY_WALL: RGB = [150, 150, 150];
const BLACK_WALL: RGB = [16, 16, 17];
const BLACK_HAIR: RGB = [26, 22, 21];

interface Portrait {
  skin?: RGB;
  wall?: RGB;
  shaved?: boolean;
  /** Light on a spot, 1 = well exposed. Positions are in eye-to-chin distances from between the eyes: x right, y down. */
  light?: (x: number, y: number) => number;
  /** Light on the wall. */
  wallLight?: number;
  /** Something in front of the skin, like a beard. */
  over?: (x: number, y: number) => RGB | undefined;
  eyesOpen?: boolean;
  /** How far the measured middle of the eyes is off the middle of the face, as on a turned head. */
  turned?: number;
}

const WIDE = 300, TALL = 400, UNIT = 90, EYE_Y = 180, HALF_FACE = 0.72, PUPIL = HALF_FACE * 0.46;
const inOval = (x: number, y: number, halfWidth: number, halfHeight: number) => (x / halfWidth) ** 2 + (y / halfHeight) ** 2 < 1;

async function portrait({
  skin = SKIN.medium, wall = WHITE_WALL, shaved = false, light = () => 1, wallLight = 1, over, eyesOpen = true, turned = 0,
}: Portrait) {
  const pixels = Buffer.alloc(WIDE * TALL * 3);
  for (let py = 0; py < TALL; py++) {
    for (let px = 0; px < WIDE; px++) {
      const x = (px - WIDE / 2) / UNIT, y = (py - EYE_Y) / UNIT;
      const beside = Math.abs(x) - PUPIL;
      let colour = wall, lit = wallLight;
      if (inOval(x, y - 0.06, HALF_FACE, 0.94)) {
        const eye: RGB | undefined = !eyesOpen ? undefined : inOval(beside, y, 0.05, 0.05) ? [60, 40, 30] : inOval(beside, y, 0.15, 0.058) ? [178, 166, 163] : undefined;
        [colour, lit] = [over?.(x, y) ?? eye ?? skin, light(x, y)];
      } else if (!shaved && y < 0.3 && inOval(x, y + 0.3, 0.88, 0.95)) {
        [colour, lit] = [BLACK_HAIR, light(x, y)];
      }
      pixels.set(colour.map((v) => toByte(Math.min(1, toLinear(v) * lit))), (py * WIDE + px) * 3);
    }
  }
  const face = bio({
    imageWidth: WIDE, imageHeight: TALL, eyesOpen, faceWidth: 2 * HALF_FACE * UNIT, chinY: EYE_Y + UNIT, faceHeight: 1.8 * UNIT * 1.3,
    faceCenterXNorm: 0.5 + (turned * UNIT) / WIDE, eyeCenterYNorm: EYE_Y / TALL,
  });
  return analyzeExposure(await sharp(pixels, { raw: { width: WIDE, height: TALL, channels: 3 } }).png().toBuffer(), face, WIDE, TALL);
}

const FAIR: RGB = [246, 222, 208];
const VERY_DEEP: RGB = [66, 45, 37];
const WALLS: [string, RGB][] = [['white', WHITE_WALL], ['grey', GREY_WALL], ['black', BLACK_WALL]];

describe('skin tone is not exposure', () => {
  it.each(WALLS)('well-lit skin of any tone passes in front of a %s wall', async (_name, wall) => {
    for (const skin of [FAIR, SKIN.light, SKIN.medium, SKIN.brown, SKIN.deep, VERY_DEEP]) {
      expect((await portrait({ skin, wall })).reason, `${skin}`).toMatch(/looks good/);
    }
  });

  it.each(WALLS)('a photo taken in the dark is refused on any skin, in front of a %s wall', async (_name, wall) => {
    for (const skin of [FAIR, SKIN.light, SKIN.medium, SKIN.brown, SKIN.deep, VERY_DEEP]) {
      const r = await portrait({ skin, wall, light: () => 1 / 9, wallLight: 1 / 9 });
      expect(r.status, `${skin}`).toBe('FAIL');
      expect(r.reason).toMatch(/too dark/);
    }
  });

  it('a face in the dark in front of a bright window is refused', async () => {
    for (const skin of [SKIN.light, SKIN.deep]) {
      expect((await portrait({ skin, light: () => 1 / 9 })).reason).toMatch(/too dark/);
    }
  });

  it('without a readable eye only a nearly black face is refused', async () => {
    expect((await portrait({ skin: SKIN.deep, wall: BLACK_WALL, eyesOpen: false })).status).toBe('PASS');
    expect((await portrait({ skin: SKIN.deep, wall: BLACK_WALL, eyesOpen: false, light: () => 1 / 9 })).reason).toMatch(/too dark/);
  });

  it('a face burnt out by a flash is refused, fair or not', async () => {
    for (const skin of [FAIR, SKIN.light, SKIN.medium]) {
      expect((await portrait({ skin, light: () => 4 })).reason, `${skin}`).toMatch(/too bright/);
    }
  });
});

describe('only skin counts as burnt out', () => {
  it('not the white wall beside a face, straight or turned', async () => {
    for (const turned of [0, 0.06, -0.06]) {
      const r = await portrait({ shaved: true, wall: [255, 255, 255], turned });
      expect(r.overExposureScore!, `${turned}`).toBeLessThan(0.02);
      expect(r.status).toBe('PASS');
    }
  });
});

describe('deep shadows are looked for on bare skin', () => {
  const beard = (x: number, y: number) => (y > 0.45 || (y > 0.05 && Math.abs(x) > 0.56) ? BLACK_HAIR : undefined);
  const fringe = (_x: number, y: number) => (y < -0.3 ? BLACK_HAIR : undefined);
  const brows = (x: number, y: number) => (Math.abs(y + 0.17) < 0.06 && Math.abs(Math.abs(x) - PUPIL) < 0.2 ? BLACK_HAIR : undefined);
  const scarf = (x: number, y: number): RGB | undefined => (y < -0.42 || Math.abs(x) > 0.6 || y > 0.9 ? [24, 28, 52] : undefined);
  const glasses = (x: number, y: number): RGB | undefined => (inOval(Math.abs(x) - PUPIL, y, 0.24, 0.17) ? [12, 12, 14] : undefined);
  const WORN = { 'a full black beard': beard, 'a black fringe': fringe, 'thick brows': brows, 'a dark headscarf': scarf, 'dark glasses': glasses };

  it.each(Object.entries(WORN))('%s in even light is not a shadow', async (_name, over) => {
    for (const skin of [SKIN.light, SKIN.medium, SKIN.brown]) {
      const r = await portrait({ skin, over });
      expect(r.shadowScore!, `${skin}`).toBeLessThan(0.05);
      expect(r.status).toBe('PASS');
    }
  });

  const SHADOWS = {
    'the shadow of a hat': (_x: number, y: number) => (y < 0 ? 1 / 3 : 1),
    'a lamp right above': (x: number, y: number) => (Math.abs(y + 0.02) < 0.18 || (y > 0.12 && Math.abs(x) > 0.2) ? 1 / 3 : 1),
    'a lamp from below': (_x: number, y: number) => (y < 0.1 ? 1 / 3 : 1),
    'a shadow across the face': (x: number, y: number) => (Math.abs(y - 0.25) < 0.2 ? 1 / 3 : 1),
  };
  it.each(Object.entries(SHADOWS))('%s is refused on every skin, with a beard too', async (_name, light) => {
    for (const skin of [SKIN.light, SKIN.medium, SKIN.brown, SKIN.deep]) {
      for (const over of [undefined, beard]) {
        const r = await portrait({ skin, light, over });
        expect(r.status, `${skin}`).toBe('FAIL');
        expect(r.reason).toMatch(/deep shadows/);
      }
    }
  });
});

describe('the measured box', () => {
  it('has the whole face and some of its surroundings, but stays inside the photo', () => {
    // Forehead 80, chin 230, cheeks 60 and 180.
    const face = { chinY: 230, faceHeight: 195, crownY: 35, faceWidth: 120 };
    const box = exposureBox(bio({ ...face, imageWidth: 240, imageHeight: 400, eyeCenterYNorm: 130 / 400 }))!;
    expect(box.left).toBeLessThanOrEqual(30);
    expect(box.left + box.width).toBeGreaterThanOrEqual(210);
    expect(box.top).toBeLessThan(40);
    expect(box.top + box.height).toBeGreaterThan(270);

    const tight = exposureBox(bio(face))!;
    expect(tight.left).toBeGreaterThanOrEqual(0);
    expect(tight.top).toBeGreaterThanOrEqual(0);
    expect(tight.left + tight.width).toBeLessThanOrEqual(W);
    expect(tight.top + tight.height).toBeLessThanOrEqual(H);
  });

  it('gives the numbers of an upright head on a strongly tilted one', async () => {
    // A box cut to the face would lose one cheek here, and with it the shadow.
    const size = 480, unit = 100, tilt = (40 * Math.PI) / 180;
    const pixels = Buffer.alloc(size * size * 3);
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const dx = px - size / 2, dy = py - size / 2;
        const across = (dx * Math.cos(tilt) + dy * Math.sin(tilt)) / unit;
        const lit = SKIN.light.map((v) => toByte(toLinear(v) * 2 ** -Math.min(1, Math.max(0, 0.5 + across))));
        pixels.set(lit, (py * size + px) * 3);
      }
    }
    const spread = unit * Math.cos(tilt);
    const face = bio({
      imageWidth: size, imageHeight: size, roll: 40, headTilt: 40, eyeCenterYNorm: 0.5, faceWidth: 1.44 * spread,
      chinY: size / 2 + spread, faceHeight: 1.8 * spread * 1.3,
    });
    const r = await analyzeExposure(await sharp(pixels, { raw: { width: size, height: size, channels: 3 } }).png().toBuffer(), face, size, size);
    expect(r.reason).toMatch(/one side/i);
  });
});
