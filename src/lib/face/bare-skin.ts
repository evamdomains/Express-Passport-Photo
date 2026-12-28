import type { FaceAxes } from './face-axes';
import { average, linearAt, luminance, tint, type Pixels, type RGB } from './pixels';

/**
 * Shadows on the parts of a face that are bare skin on nearly everybody. Everything a
 * beard, brows, eyes, glasses or lips can darken is left out.
 */

interface Area {
  /** Down the face (-1 = forehead, 0 = eyes, 1 = chin) and across it (±1 = edges of the cheeks). */
  from: number;
  to: number;
  left: number;
  right: number;
  /** How much it counts. By size alone the forehead would decide everything. */
  weight: number;
}

const FOREHEAD: Area = { from: -0.95, to: -0.5, left: -0.6, right: 0.6, weight: 25 };
const CENTRE: Area[] = [
  // Between the eyes. A lamp above or below the face shows here first.
  { from: -0.25, to: 0.05, left: -0.1, right: 0.1, weight: 25 },
  // Along the nose.
  { from: 0.1, to: 0.4, left: -0.1, right: 0.1, weight: 15 },
  // Under the eyes, above where beards begin.
  { from: 0.2, to: 0.4, left: -0.72, right: -0.32, weight: 17.5 },
  { from: 0.2, to: 0.4, left: 0.32, right: 0.72, weight: 17.5 },
];
const STEP = 0.05;

/**
 * What counts as skin: the colour of the rest of the face within this many stops, in red
 * and in blue against green, and not darker than this many stops. A shadow leaves the
 * colour as it is. Hair and cloth are greyer, redder or much darker than skin.
 */
const SAME_COLOUR = 0.27;
const DARKEST_SKIN = 2.4;
/** Light this many stops below the well-lit part of the face makes a deep shadow: half as much. */
const DEEP = 1;

interface Spot {
  stops: number;
  red: number;
  blue: number;
}

/** The share of the bare skin that lies in deep shadow, 0..1. */
export function deepShadow(px: Pixels, face: FaceAxes): number {
  const centre = CENTRE.map((area) => spotsIn(px, face, area));
  const all = centre.flat();
  if (!all.length) return 0;
  const red = middle(all.map((s) => s.red));
  const blue = middle(all.map((s) => s.blue));
  const lit = percentile(all.map((s) => s.stops), 0.75);
  const isSkin = (s: Spot) =>
    Math.abs(s.red - red) < SAME_COLOUR && Math.abs(s.blue - blue) < SAME_COLOUR && s.stops > lit - DARKEST_SKIN;

  const skin: { stops: number; weight: number }[] = [];
  const add = (area: Area, spots: Spot[], enough: number) => {
    const bare = spots.filter(isSkin);
    if (!spots.length || bare.length < spots.length * enough) return;
    for (const { stops } of bare) skin.push({ stops, weight: area.weight / bare.length });
  };
  CENTRE.forEach((area, i) => add(area, centre[i], 0.3));
  // A forehead that is a quarter hair or cloth also has their edges and strands on the rest of it.
  add(FOREHEAD, spotsIn(px, face, FOREHEAD), 0.75);
  if (!skin.length) return 0;

  // The well-lit part is what three quarters of the skin don't exceed, so that a shiny nose doesn't set it.
  skin.sort((a, b) => a.stops - b.stops);
  const total = skin.reduce((sum, s) => sum + s.weight, 0);
  let below = 0;
  const wellLit = skin.find((s) => (below += s.weight) >= total * 0.75)!.stops;
  return skin.reduce((sum, s) => sum + (s.stops < wellLit - DEEP ? s.weight : 0), 0) / total;
}

/** How coloured the skin is, from 0 = grey. Undefined when the face is outside the picture. */
export function skinTint(px: Pixels, face: FaceAxes): number | undefined {
  const tints = CENTRE.slice(1).flatMap((area) => coloursIn(px, face, area).map(tint));
  return tints.length ? middle(tints) : undefined;
}

const spotsIn = (px: Pixels, face: FaceAxes, area: Area): Spot[] =>
  coloursIn(px, face, area).map(([r, g, b]) => ({
    stops: Math.log2(luminance([r, g, b]) + 1e-4),
    red: Math.log2((r + 1e-4) / (g + 1e-4)),
    blue: Math.log2((b + 1e-4) / (g + 1e-4)),
  }));

/** The colour of small patches spread evenly over an area of the face. */
function coloursIn(px: Pixels, face: FaceAxes, { from, to, left, right }: Area): RGB[] {
  const cos = Math.cos(face.tilt), sin = Math.sin(face.tilt);
  const radius = Math.max(1, Math.round(face.halfWidth / 40));
  const found: RGB[] = [];
  for (let v = from; v <= to + 1e-6; v += STEP) {
    const down = v * (v < 0 ? face.toForehead : face.toChin);
    for (let u = left; u <= right + 1e-6; u += STEP) {
      const across = u * face.halfWidth;
      const x = Math.round(face.eyeX + across * cos - down * sin);
      const y = Math.round(face.eyeY + across * sin + down * cos);
      if (x < radius || y < radius || x >= px.width - radius || y >= px.height - radius) continue;
      const patch: RGB[] = [];
      for (let yy = y - radius; yy <= y + radius; yy++) for (let xx = x - radius; xx <= x + radius; xx++) patch.push(linearAt(px, xx, yy));
      found.push(average(patch));
    }
  }
  return found;
}

function percentile(values: number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

const middle = (values: number[]) => percentile(values, 0.5);
