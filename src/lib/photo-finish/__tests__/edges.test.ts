import { describe, it, expect } from 'vitest';
import { removeHalo } from '../edges';

const WALL = [40, 160, 50], COAT = [100, 60, 40];
const MIXED = [70, 110, 45]; // half wall, half coat
const X = 6;

/** One row of pixels: wall, a half see-through outline pixel at X, coat. Returns the outline pixel after cleaning. */
function clean(outline: number[], bareWall = true): number[] {
  const cutout = new Uint8Array(13 * 4), upload = new Uint8Array(13 * 3);
  for (let x = 0; x < 13; x++) {
    upload.set(x < X ? WALL : x > X ? COAT : MIXED, x * 3);
    cutout.set(x < X ? [...WALL, bareWall ? 0 : 255] : x > X ? [...COAT, 255] : [...outline, 128], x * 4);
  }
  removeHalo({ data: cutout, width: 13, height: 1, channels: 4 }, { data: upload, width: 13, height: 1, channels: 3 });
  expect(cutout[X * 4 + 3]).toBe(128); // how solid it is never changes
  return Array.from(cutout.subarray(X * 4, X * 4 + 3));
}
const near = (colour: number[], wanted: number[]) => colour.every((v, c) => Math.abs(v - wanted[c]) <= 2);

describe('cleaning the outline', () => {
  it('takes the wall out of a pixel that is still the one in the photo', () => {
    expect(near(clean(MIXED), COAT)).toBe(true);
  });

  it('also when shrinking the photo has moved it part of the way', () => {
    expect(near(clean([85, 85, 43]), COAT)).toBe(true);
  });

  it('leaves a pixel alone that the background remover gave a colour of its own', () => {
    expect(clean([150, 90, 60])).toEqual([150, 90, 60]);
  });

  it('leaves a pixel alone when there is no bare wall near it to learn from', () => {
    expect(clean(MIXED, false)).toEqual(MIXED);
  });
});
