import { describe, it, expect } from 'vitest';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { getBiometricConfig } from '@/lib/face/biometric-config';
import type { DocumentSpec } from '@/types/document';
import { chooseCrop, type CutPoint } from '../framing';

const HEAD = { toCrown: 250, toChin: 200, halfWidth: 144 };

/** The same "random" numbers on every run. */
function numbers(seed: number) {
  return (from: number, to: number) => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return from + ((to - from) * seed) / 4294967296;
  };
}

/** The same document with four times the pixels on the same paper, like the larger Canadian photos. */
const finer = (spec: DocumentSpec): DocumentSpec => ({ ...spec, widthPx: spec.widthPx * 2, heightPx: spec.heightPx * 2, dpi: spec.dpi * 2 });

/** A body cut by the sides and the bottom of a photo, given the distance from the eyes to each edge. */
function cutBody(left: number, right: number, bottom: number, shoulders: number): CutPoint[] {
  const cuts: CutPoint[] = [];
  for (let x = -left; x < right; x++) cuts.push({ x, y: bottom, edge: 'bottom' });
  for (let y = shoulders; y < bottom; y++) cuts.push({ x: -left, y, edge: 'side' }, { x: right, y, edge: 'side' });
  return cuts;
}

describe.each(Object.values(DOCUMENT_SPECS))('framing for $id', (spec) => {
  const cfg = getBiometricConfig(spec);

  it('stays inside the official ranges and never shows a cut, whatever the photo looks like', () => {
    const random = numbers(7);
    let accepted = 0;
    for (let i = 0; i < 60; i++) {
      const toChin = 70;
      const head = { toCrown: toChin * random(0.9, 3.4), toChin, halfWidth: toChin * 0.72 };
      const cuts = cutBody(toChin * random(1, 4), toChin * random(1, 4), toChin * random(1.3, 5), toChin * random(1.2, 2));
      const result = chooseCrop(head, cuts, spec, cfg);
      if ('cutOff' in result) continue;
      accepted++;
      const { left, top, width, height } = result.crop;

      expect(width / height).toBeCloseTo(spec.widthPx / spec.heightPx, 6);
      const size = (head.toCrown + head.toChin) / height;
      expect(size).toBeGreaterThanOrEqual(cfg.faceRatioMin + 0.0199);
      expect(size).toBeLessThanOrEqual(cfg.faceRatioMax - 0.0199);
      const eyeLine = -top / height;
      expect(eyeLine).toBeGreaterThanOrEqual(cfg.eyeLineFromTopMin);
      expect(eyeLine).toBeLessThanOrEqual(cfg.eyeLineFromTopMax);
      expect(-top - head.toCrown).toBeGreaterThan(0.029 * height); // white above the hair
      expect(Math.abs(left + width / 2) / width).toBeLessThanOrEqual(0.0201); // centred

      const mm = height / spec.heightMm; // on paper
      const visible = cuts.filter(
        (c) => c.x > left + 0.25 * mm && c.x < left + width - 0.25 * mm && c.y > top + 0.25 * mm && c.y < top + height - 0.25 * mm,
      );
      expect(visible.length).toBeLessThanOrEqual(0.7 * mm);

      expect(chooseCrop(head, cuts, finer(spec), cfg)).toEqual(result); // same paper, same framing
    }
    expect(accepted).toBeGreaterThan(10);
  });

  it('lets the end of a strand of hair be cut off, but nothing wider, at any resolution', () => {
    const cutAtTheSide = (length: number): CutPoint[] => Array.from({ length }, (_, y) => ({ x: 200, y, edge: 'side' }));
    for (const sharpness of [spec, finer(spec)]) {
      expect(chooseCrop(HEAD, cutAtTheSide(5), sharpness, cfg)).toHaveProperty('crop');
      expect(chooseCrop(HEAD, cutAtTheSide(15), sharpness, cfg)).toHaveProperty('cutOff');
    }
  });

  it('uses the ideal head size when nothing is cut off', () => {
    const result = chooseCrop(HEAD, [], spec, cfg);
    if ('cutOff' in result) throw new Error(result.cutOff);
    expect(450 / result.crop.height).toBeCloseTo(cfg.targetRatio, 6);
    expect(result.crop.left + result.crop.width / 2).toBeCloseTo(0, 6);
  });
});

it('makes the head smaller, but not too small, to fit a high bun', () => {
  const spec = DOCUMENT_SPECS.us_passport, cfg = getBiometricConfig(spec);
  const result = chooseCrop({ ...HEAD, toCrown: 560 }, [], spec, cfg);
  if ('cutOff' in result) throw new Error(result.cutOff);
  const size = 760 / result.crop.height;
  expect(size).toBeLessThan(cfg.targetRatio);
  expect(size).toBeGreaterThanOrEqual(0.52);
});
