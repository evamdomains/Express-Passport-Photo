import { beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { measurementsFitPhoto } from '@/lib/generation/measurements';
import type { BiometricData } from '@/types/biometric';

const W = 1024, H = 1189;
/** As a browser really measured a 1024 × 1189 photo. */
const real = {
  faceDetected: true, faceCount: 1, imageWidth: W, imageHeight: H,
  crownY: 225.9, chinY: 756.2, faceHeight: 530.3, faceWidth: 319.5, faceRatio: 0.446,
  faceCenterXNorm: 0.48048, eyeCenterYNorm: 0.39694, faceHeightNorm: 0.44597,
  yaw: -0.6, pitch: 0.4, roll: 0, headTilt: 0,
} as BiometricData;

const blank = (width: number, height: number, orientation?: number) =>
  sharp({ create: { width, height, channels: 3, background: '#999' } }).withMetadata({ orientation }).jpeg().toBuffer();

let photo: Buffer;
beforeAll(async () => { photo = await blank(W, H); });

describe('measurementsFitPhoto', () => {
  it('accepts what the browser measured, also on a photo stored on its side', async () => {
    expect(await measurementsFitPhoto(photo, real)).toBe(true);
    expect(await measurementsFitPhoto(await blank(H, W, 6), real)).toBe(true);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a face 30 px wide, which would be enlarged to gigabytes', { faceWidth: 30 }],
    ['a face wider than it can be', { faceWidth: 900 }],
    ['eyes far above the photo', { eyeCenterYNorm: -5 }],
    ['eyes below the chin', { eyeCenterYNorm: 0.7 }],
    ['a face beside the photo', { faceCenterXNorm: 3 }],
    ['heights that do not agree', { faceHeight: 200 }],
    ['a relative height that does not agree', { faceHeightNorm: 0.3 }],
    ['negative sizes', { faceHeight: -530.3, faceWidth: -319.5, faceHeightNorm: -0.44597, crownY: 756.2, chinY: 225.9 }],
    ['another photo', { imageWidth: 2048, imageHeight: 2378 }],
    ['no head pose', { yaw: undefined }],
    ['a head pose that was NaN in the browser', { pitch: null }],
    ['no face count', { faceCount: undefined }],
    ['text for a number', { chinY: '756.2' }],
    ['infinity', { faceHeight: Infinity }],
  ])('refuses %s', async (_what, over) => {
    expect(await measurementsFitPhoto(photo, { ...real, ...over } as BiometricData)).toBe(false);
  });

  it('refuses a small file that unpacks to a huge picture, and one it can not read', async () => {
    const k = 6;
    const huge = await blank(W * k, H * k);
    expect(huge.length).toBeLessThan(1_000_000);
    const scaled = { ...real, imageWidth: W * k, imageHeight: H * k, crownY: real.crownY * k, chinY: real.chinY * k, faceHeight: real.faceHeight * k, faceWidth: real.faceWidth * k };
    expect(await measurementsFitPhoto(huge, scaled)).toBe(false);
    expect(await measurementsFitPhoto(Buffer.from('not a photo'), real)).toBe(false);
  });
});
