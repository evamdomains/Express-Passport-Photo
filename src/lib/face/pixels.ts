/** Plain pixels and linear light, shared by everything that measures a face. No DOM, no sharp. */

/** 8-bit sRGB pixels, 3 or 4 bytes each. */
export interface Pixels {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  channels: 3 | 4;
}

/** Linear light (0..1) for each sRGB byte. */
export const LINEAR = Float32Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** Linear light in red, green and blue. */
export type RGB = [number, number, number];

export const luminance = ([r, g, b]: RGB) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** 0 = grey, 1 = pure colour. */
export const tint = (colour: RGB) => 1 - Math.min(...colour) / (Math.max(...colour) + 1e-5);

export const linearAt = ({ data, width, channels }: Pixels, x: number, y: number): RGB => {
  const i = (y * width + x) * channels;
  return [LINEAR[data[i]], LINEAR[data[i + 1]], LINEAR[data[i + 2]]];
};

export const average = (colours: RGB[]): RGB =>
  [0, 1, 2].map((c) => colours.reduce((sum, colour) => sum + colour[c], 0) / colours.length) as RGB;
