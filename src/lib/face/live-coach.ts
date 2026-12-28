import type { AxisStatus, BiometricConfig, BiometricData, CropRect } from '@/types/biometric';
import type { DocumentSpec, DocumentTypeId } from '@/types/document';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { evaluateBabyExpression, evaluateBabyEyes, evaluateBabyMouth } from './baby-compliance';
import { getBiometricConfig, targetEyeLineFromTop, targetFaceRatio } from './biometric-config';
import { facingLimits } from './facing';
import { evaluateEyeGaze } from './gaze-rules';
import { evaluateExposure, EXPOSURE } from './image-quality';
import type { FaceLight } from './live-light';
import { computeCrop } from './PassportComplianceEngine';

/**
 * Live camera coach — pure logic, no DOM and no MediaPipe. Measured video frames
 * go in, ONE instruction comes out, until the photo can take itself. A turned head
 * or a dark cheek can't be repaired afterwards (passport offices reject altered
 * faces), so both have to be right before the shutter. The words live in
 * live-coach-copy.ts.
 *
 * LEFT AND RIGHT always mean the person's OWN left and right, because that is how
 * people read an instruction. The camera frame is not mirrored, so their own left
 * is on the right-hand side of the frame. Signs, checked against real photos in
 * __tests__/live-coach-real-faces.test.ts:
 *   yaw   > 0   nose points to the frame's right  → turned to their own left
 *   roll  > 0   head leans to the frame's right   → leaning to their own left
 *   pitch > 0   chin is down
 */

// ── What goes in ─────────────────────────────────────────────────────────────

export interface Point {
  x: number;
  y: number;
}

export interface LiveMeasurement {
  /** When the frame was measured, in ms. Any clock, as long as it only goes up. */
  at: number;
  /** Size of the real video frame in px (not of the small copy we analyse). */
  frameWidth: number;
  frameHeight: number;
  faceCount: number;
  /** Null when no face is visible. */
  face: {
    /** From buildBiometrics(), with `gaze` attached. */
    bio: BiometricData;
    /** Head tilt in real degrees. `bio.roll` is skewed when the frame isn't square. */
    roll: number;
    /** Nose tip, chin and forehead in frame px, to notice movement. */
    anchors: Point[];
    light?: FaceLight;
  } | null;
  /** Verdict of the glasses detector. Undefined while it is still making up its mind. */
  glasses?: boolean;
}

// ── What comes out ───────────────────────────────────────────────────────────

export type Side = 'left' | 'right';
export type Toward = Side | 'up' | 'down';

/** Everything the coach can ask for, in the order it asks. */
export const COACH_ORDER = [
  'NO_FACE', 'MANY_FACES',
  'TOO_DARK', 'TOO_BRIGHT', 'SHADOW',
  'TOO_CLOSE', 'TOO_FAR', 'OFF_CENTRE',
  'TURNED', 'CHIN', 'TILTED',
  'EYES_CLOSED', 'LOOKING_AWAY',
  'MOUTH_OPEN', 'SMILE', 'GLASSES',
  'MOVING',
] as const;
export type CoachCode = (typeof COACH_ORDER)[number];

export interface Issue {
  code: CoachCode;
  /** Which way to go to FIX it: the person's own left/right, or up/down. */
  toward?: Toward;
}

export const TICKS = ['position', 'straight', 'light', 'eyes'] as const;
export type Tick = (typeof TICKS)[number];

const TICK_OF: Partial<Record<CoachCode, Tick>> = {
  TOO_CLOSE: 'position', TOO_FAR: 'position', OFF_CENTRE: 'position',
  TURNED: 'straight', CHIN: 'straight', TILTED: 'straight',
  TOO_DARK: 'light', TOO_BRIGHT: 'light', SHADOW: 'light',
  EYES_CLOSED: 'eyes', LOOKING_AWAY: 'eyes',
};

export interface CoachView {
  /** The one thing to fix now. Null when everything is good. */
  issue: Issue | null;
  /** 3, 2, 1 while the photo is about to take itself. */
  count: number | null;
  ticks: Record<Tick, boolean>;
  /** The same instruction has been up for a while, so offer extra help. */
  stuck: boolean;
  /** This very frame is the photo. */
  capture: boolean;
}

// ── Left and right ───────────────────────────────────────────────────────────

/**
 * The way back for anything that drifted sideways in the frame: a turned nose, a
 * leaning head, an off-centre face, a dark cheek. The frame's right is the person's
 * own left, so what drifted to the frame's right goes back to their own right.
 */
const wayBack = (towardFrameRight: number): Side => (towardFrameRight > 0 ? 'right' : 'left');

/** Where the person's own side is on screen. A mirrored preview works like a mirror: left stays left. */
export function sideOnScreen(side: Side, mirrored: boolean): Side {
  if (mirrored) return side;
  return side === 'left' ? 'right' : 'left';
}

// ── Framing ──────────────────────────────────────────────────────────────────

/**
 * Extra head height kept free for hair. The server measures the top of the real
 * hair, which sat 9% (typical) to 14% (thick hair) above the landmark estimate on
 * our test photos. Without this room the finished crop could still cut a shoulder.
 */
const HAIR_ROOM = 1.14;
const TYPICAL_HAIR = 1.09;

/** How much of the frame the finished crop (with hair room) takes when the oval is filled. */
const GUIDE_FILL = 0.88;

/** Averaged over 13 straight faces, as a fraction of the estimated head height. */
const EYES_BELOW_CROWN = 0.463;

/** The most demanding shapes: US needs the widest crop for a head, Canada the tallest. */
const UNKNOWN_DOCUMENT: DocumentTypeId[] = ['us_passport', 'canadian_passport'];

/** Tallest finished crop that still fits the frame, in px. */
const tallestCrop = (spec: DocumentSpec, frameWidth: number, frameHeight: number) =>
  Math.min(frameHeight, frameWidth * (spec.heightPx / spec.widthPx));

/** The document to frame for. When it isn't known: whichever needs the most room around the head in this frame. */
export function specForFrame(documentType: DocumentTypeId | undefined, frameWidth: number, frameHeight: number): DocumentSpec {
  if (documentType) return DOCUMENT_SPECS[documentType];
  const headLimit = (spec: DocumentSpec) => tallestCrop(spec, frameWidth, frameHeight) * targetFaceRatio(getBiometricConfig(spec));
  return UNKNOWN_DOCUMENT.map((id) => DOCUMENT_SPECS[id]).reduce((a, b) => (headLimit(b) < headLimit(a) ? b : a));
}

/** The oval to fill, in frame px. A head that fits it leaves both shoulders inside the finished crop. */
export function guideOval(spec: DocumentSpec, frameWidth: number, frameHeight: number): { cx: number; cy: number; rx: number; ry: number } {
  const cfg = getBiometricConfig(spec);
  const crop = GUIDE_FILL * tallestCrop(spec, frameWidth, frameHeight);
  const head = (crop * targetFaceRatio(cfg)) / HAIR_ROOM;
  const eyes = (frameHeight - crop) / 2 + crop * targetEyeLineFromTop(cfg);
  const chin = eyes + head * (1 - EYES_BELOW_CROWN);
  const ry = head * 0.55; // from the chin to the top of typical hair
  return { cx: frameWidth / 2, cy: chin - ry, rx: ry * 0.76, ry };
}

/** The finished crop for this face, with room for hair. The same maths as the server. */
const cropWithHair = (bio: BiometricData, spec: DocumentSpec): CropRect =>
  computeCrop({ ...bio, faceHeightNorm: bio.faceHeightNorm * HAIR_ROOM }, spec);

// ── Reading one frame ────────────────────────────────────────────────────────

/**
 * `unsure` lies between the two limits and keeps whatever was decided before, so a
 * value that hovers around a limit can't make the message flicker.
 */
type Grade = 'good' | 'unsure' | 'bad';

const rate = (value: number, tight: number, loose: number): Grade => (value <= tight ? 'good' : value > loose ? 'bad' : 'unsure');

const worst = (...grades: Grade[]): Grade => (grades.includes('bad') ? 'bad' : grades.includes('unsure') ? 'unsure' : 'good');

const GRADE_OF: Record<AxisStatus, Grade> = { PASS: 'good', WARNING: 'unsure', FAIL: 'bad' };

interface Reading extends Issue {
  grade: Grade;
}

/**
 * On a face turned further than this, one cheek is seen from the side and the wall behind it
 * gets measured too. Babies count as straight up to 10 degrees, so their light is judged up to there.
 */
const lightNeedsYaw = (infant?: boolean) => Math.max(8, facingLimits(infant).turn.ok);

function readLight({ quality, side, scene }: FaceLight, yaw: number, infant?: boolean): Reading[] {
  // Put one question at a time to the final check, so that its limits are the only
  // ones: first the average brightness, then the highlights, then everything.
  const even = { ...quality, lightingBalanceScore: 0, shadowScore: 0 };
  const average = GRADE_OF[evaluateExposure({ ...even, overExposureScore: 0 }).status];
  const highlights = GRADE_OF[evaluateExposure(even).status];
  const failsUnevenness = highlights !== 'bad' && evaluateExposure(quality).status === 'FAIL';
  const isDark = quality.meanBrightness < 128;

  // Dark skin in a bright room is well lit. Only a dim room makes a mild "too dark" believable.
  const dark: Reading = { code: 'TOO_DARK', grade: !isDark || (average === 'unsure' && scene >= 80) ? 'good' : average };
  if (Math.abs(yaw) > lightNeedsYaw(infant)) return [dark];

  // Even enough that the final check has nothing to say about it. On our evenly lit
  // photos this stays under 6%.
  const uneven = quality.lightingBalanceScore / Math.max(1, quality.meanBrightness);
  return [
    dark,
    { code: 'TOO_BRIGHT', grade: isDark && highlights === average ? 'good' : highlights },
    {
      code: 'SHADOW',
      grade: failsUnevenness ? 'bad' : rate(uneven, EXPOSURE.balanceWarn * 0.8, EXPOSURE.balanceWarn),
      // The way to turn is the way back for the dark cheek. Deep shadows that are the
      // same on both sides come from above, so there is no way to turn.
      toward: uneven > 0.06 ? wayBack(-side) : undefined,
    },
  ];
}

/** How far a face may be off the middle, in head heights: about 3 cm, which people can manage. */
const OFF_CENTRE = { tight: 0.13, loose: 0.175 };

function readPosition(bio: BiometricData, spec: DocumentSpec): Reading[] {
  const crop = cropWithHair(bio, spec);
  const fill = Math.max(crop.width, crop.height); // 1 = the finished crop is as big as the frame
  const head = bio.faceHeightNorm * bio.imageHeight;
  const offX = (crop.left + crop.width / 2 - 0.5) * bio.imageWidth;
  const offY = (crop.top + crop.height / 2 - 0.5) * bio.imageHeight;

  // Too close = the finished crop, shoulders and all, no longer fits the frame: with
  // thick hair in the middle, or with typical hair where the face is now. Counting the
  // offset here means a big face is sent back once, not left and right for ever.
  const reach = (allowed: number) => {
    const typical = TYPICAL_HAIR / HAIR_ROOM;
    const x = (2 * Math.min(Math.abs(offX), allowed * head)) / bio.imageWidth + crop.width * typical;
    const y = (2 * Math.min(Math.abs(offY), allowed * head)) / bio.imageHeight + crop.height * typical;
    return Math.max(fill, x, y);
  };
  const close: Grade = reach(OFF_CENTRE.tight) <= 0.96 ? 'good' : reach(OFF_CENTRE.loose) > 1 ? 'bad' : 'unsure';

  // Too far also depends on the camera: a poor one needs the face closer for a sharp print.
  const far: Grade =
    fill < 0.57 || (crop.upscale > 1.9 && fill < 0.76) ? 'bad' : fill >= 0.62 && (crop.upscale <= 1.7 || fill >= 0.8) ? 'good' : 'unsure';

  const off = Math.max(Math.abs(offX), Math.abs(offY)) / head;
  return [
    { code: 'TOO_CLOSE', grade: close },
    { code: 'TOO_FAR', grade: far },
    {
      code: 'OFF_CENTRE',
      grade: rate(off, OFF_CENTRE.tight, OFF_CENTRE.loose),
      // Sideways first, then up or down, so the two don't take turns.
      toward: Math.abs(offX) > OFF_CENTRE.tight * head ? wayBack(offX) : offY < 0 ? 'down' : 'up',
    },
  ];
}

/**
 * The limits are those of the final check, with room to spare: what facing.ts calls straight,
 * and without the free beta what the document's own rules let pass without a warning.
 */
const within = (away: number, limit: number): Grade => rate(Math.abs(away), limit * 0.8, limit);

/** A lean is levelled later, but levelling costs a little sharpness. */
const UPRIGHT = 6.25;

function readPose(bio: BiometricData, realRoll: number, cfg: BiometricConfig): Reading[] {
  const { turn, nod } = facingLimits(cfg.infant);
  const strict = (tolerance: number) => tolerance * cfg.poseWarnMultiplier;
  const highest = Math.max(nod.ok[0], -strict(cfg.pitchTol));
  const lowest = Math.min(nod.ok[1], strict(cfg.pitchTol));
  const level = (highest + lowest) / 2;
  // Coach by the real angle. Without the free beta the final check judges `bio.roll`,
  // which reads a tilt 1.8 times too large on a wide laptop picture: stay clear of a FAIL there.
  const roll = worst(
    within(realRoll, cfg.infant ? strict(cfg.rollTol) : Math.min(UPRIGHT, strict(cfg.rollTol))),
    rate(Math.abs(bio.roll), cfg.rollTol * 0.8, cfg.rollTol * 0.95),
  );
  return [
    { code: 'TURNED', grade: within(bio.yaw, Math.min(turn.ok, strict(cfg.yawTol))), toward: wayBack(bio.yaw) },
    { code: 'CHIN', grade: within(bio.pitch - level, lowest - level), toward: bio.pitch > level ? 'up' : 'down' },
    { code: 'TILTED', grade: roll, toward: wayBack(realRoll) },
  ];
}

function readExpression(bio: BiometricData, spec: DocumentSpec, cfg: BiometricConfig): Reading[] {
  const badIf = (isBad: boolean): Grade => (isBad ? 'bad' : 'good');
  if (cfg.infant) {
    return [
      { code: 'EYES_CLOSED', grade: badIf(evaluateBabyEyes(bio).status === 'FAIL') },
      { code: 'MOUTH_OPEN', grade: badIf(evaluateBabyMouth(bio).status === 'FAIL') },
      { code: 'SMILE', grade: badIf(evaluateBabyExpression(bio).status === 'FAIL') },
    ];
  }

  // Really shut eyes measure under 0.05 and open ones 0.26 or more. The final check
  // draws its line at 0.15, but telling someone with narrow eyes to open them is both
  // wrong and insulting, so only speak up when there is no doubt.
  const shut = (bio.eyeOpenness ?? (bio.eyesOpen ? 1 : 0)) < 0.1;

  // How far the eyes are outside the document's own gaze limits. Below 0 is inside.
  const { gaze } = evaluateEyeGaze(bio.gaze, spec, cfg);
  const beyond = (v: number, [min, max]: [number, number]) => Math.max(min - v, v - max);
  const outside = gaze ? Math.max(beyond(gaze.averageHorizontal, gaze.allowedHorizontal), beyond(gaze.averageVertical, gaze.allowedVertical)) : -1;
  const lookingAway: Reading = { code: 'LOOKING_AWAY', grade: rate(outside, -0.01, 0) };

  return [
    { code: 'EYES_CLOSED', grade: badIf(shut) },
    // Shut eyes have no gaze to judge, and a wide open mouth pulls the lids along.
    ...(shut || bio.mouthOpen ? [] : [lookingAway]),
    // Lips this far apart can already show teeth, which the final check rejects.
    { code: 'MOUTH_OPEN', grade: bio.mouthOpen ? 'bad' : rate(bio.mouthGap, 0.05, 0.08) },
    { code: 'SMILE', grade: rate(bio.smileScore, cfg.smileSlightMax * 0.9, cfg.smileSlightMax) },
  ];
}

/** Every check on one frame. A check that can't be made on this frame is left out. */
function readFrame(m: LiveMeasurement, spec: DocumentSpec): Reading[] {
  if (!m.face) return [{ code: 'NO_FACE', grade: 'bad' }];
  const cfg = getBiometricConfig(spec);
  const { bio, light, roll } = m.face;
  return [
    { code: 'NO_FACE', grade: 'good' },
    { code: 'MANY_FACES', grade: m.faceCount > 1 ? 'bad' : 'good' },
    ...(light ? readLight(light, bio.yaw, cfg.infant) : []),
    ...readPosition(bio, spec),
    ...readPose(bio, roll, cfg),
    ...readExpression(bio, spec, cfg),
    { code: 'GLASSES', grade: m.glasses ? 'bad' : 'good' },
  ];
}

/** What is wrong with one finished frame, most important first: a note for a photo taken by hand. */
export function reviewFrame(m: LiveMeasurement, spec: DocumentSpec): Issue[] {
  return readFrame(m, spec)
    .filter((r) => r.grade === 'bad')
    .map(({ code, toward }) => ({ code, toward }));
}

// ── From frames to one steady instruction ────────────────────────────────────

export const COUNT_STEP_MS = 700;

/**
 * How long everything must stay good before the count starts, and where it starts.
 * A baby won't wait for a countdown, so take the good moment while it lasts.
 */
export const timing = (spec: DocumentSpec) =>
  getBiometricConfig(spec).infant ? { steadyMs: 500, countFrom: 1 } : { steadyMs: 1000, countFrom: 3 };

const takeAfterMs = (spec: DocumentSpec) => timing(spec).steadyMs + timing(spec).countFrom * COUNT_STEP_MS;

/** At zero, wait at most this long for a frame without a blink, and for the glasses detector to answer. */
const GRACE_MS = 1500;
/** An instruction stays up at least this long before another one replaces it. */
export const MIN_SHOW_MS = 1000;
/** Less once it has been followed: people who keep going overshoot. */
export const MIN_SHOW_FIXED_MS = 500;
/** After this long on the same instruction, offer extra help. */
export const STUCK_MS = 6000;

/** A problem has to last this long before we mention it: one odd frame or a blink isn't one. */
const PATIENCE_MS: Partial<Record<CoachCode, number>> = {
  NO_FACE: 300, MANY_FACES: 400,
  TOO_DARK: 500, TOO_BRIGHT: 500, SHADOW: 500,
  EYES_CLOSED: 600, LOOKING_AWAY: 500, MOUTH_OPEN: 300, SMILE: 400,
};
const DEFAULT_PATIENCE_MS = 200;
/** And it has to be gone this long before we believe it is fixed. */
const RELIEF_MS = 150;
/** Not for what people correct by moving, though: they go on until we say stop, and then went too far. */
const FIXED_AT_ONCE: ReadonlySet<CoachCode> = new Set(['SHADOW', 'TOO_CLOSE', 'TOO_FAR', 'OFF_CENTRE', 'TURNED', 'CHIN', 'TILTED']);

interface Problem {
  on: boolean;
  /** Since when the frames have been disagreeing with `on`. */
  changingSince: number | null;
  toward?: Toward;
}

/**
 * Checks that can't be made, and so never clear, until another problem is out of the way.
 * That one then goes first, and is finished before we come back to the check.
 */
const NEEDS: Partial<Record<CoachCode, CoachCode>> = { TOO_BRIGHT: 'TURNED', SHADOW: 'TURNED', LOOKING_AWAY: 'MOUTH_OPEN' };

export interface CoachState {
  problems: Partial<Record<CoachCode, Problem>>;
  shown: { issue: Issue | null; since: number } | null;
  goodSince: number | null;
  last: { at: number; anchors: Point[] } | null;
  /** How open this person's eyes normally are. */
  openness: number | null;
}

export const INITIAL_COACH: CoachState = { problems: {}, shown: null, goodSince: null, last: null, openness: null };

function settle(before: Problem | undefined, reading: Reading, now: number): Problem {
  const toward = reading.grade === 'good' ? before?.toward : reading.toward;
  // First look: be strict, so nothing counts as good before it has been.
  if (!before) return { on: reading.grade !== 'good', changingSince: null, toward };

  const disagrees = before.on ? reading.grade === 'good' : reading.grade === 'bad';
  if (!disagrees) return { on: before.on, changingSince: null, toward };

  const since = before.changingSince ?? now;
  const relief = FIXED_AT_ONCE.has(reading.code) ? 0 : RELIEF_MS;
  const wait = before.on ? relief : PATIENCE_MS[reading.code] ?? DEFAULT_PATIENCE_MS;
  return now - since >= wait ? { on: !before.on, changingSince: null, toward } : { on: before.on, changingSince: since, toward };
}

/** Movement that would smear the photo, in head heights per second. Babies never hold quite still. */
function readMovement(m: LiveMeasurement, last: CoachState['last'], infant = false): Reading {
  const seconds = last ? (m.at - last.at) / 1000 : 0;
  if (!m.face || !last || seconds <= 0 || seconds > 1) return { code: 'MOVING', grade: 'good' };
  const head = m.face.bio.faceHeightNorm * m.frameHeight || 1;
  const moved = Math.max(...m.face.anchors.map((p, i) => Math.hypot(p.x - last.anchors[i].x, p.y - last.anchors[i].y)));
  return { code: 'MOVING', grade: infant ? rate(moved / head / seconds, 0.5, 0.7) : rate(moved / head / seconds, 0.25, 0.35) };
}

/** True when the next measured frame may become the photo, so it should be a full-size one. */
export function captureDue(state: CoachState, now: number, spec: DocumentSpec): boolean {
  return state.goodSince !== null && now - state.goodSince >= takeAfterMs(spec);
}

/** Whether the instruction on screen may give way to `next` (null = all good) already. */
function mayReplace({ issue, since }: NonNullable<CoachState['shown']>, next: Issue | null, problems: CoachState['problems'], now: number): boolean {
  if (issue?.code === next?.code) return issue?.toward !== next?.toward; // the way back changed sides: never leave the wrong one up
  if (!issue || !next) return true; // good news shows at once, so the person stops moving
  return now - since >= (problems[issue.code]?.on ? MIN_SHOW_MS : MIN_SHOW_FIXED_MS);
}

/** Feed one measured frame to the coach. Keep the returned state for the next frame. */
export function stepCoach(state: CoachState, m: LiveMeasurement, spec: DocumentSpec): { state: CoachState; view: CoachView } {
  const now = m.at;
  const readings = readFrame(m, spec);
  if (m.face) readings.push(readMovement(m, state.last, getBiometricConfig(spec).infant));

  // Checks that were left out of this frame keep their last answer.
  let problems = { ...state.problems };
  for (const r of readings) problems[r.code] = settle(problems[r.code], r, now);
  // Once the face is really gone, everything we knew about it is out of date.
  if (problems.NO_FACE?.on) problems = { NO_FACE: problems.NO_FACE };

  const mustWait = (code: CoachCode) => {
    const first = NEEDS[code];
    return first && problems[first]?.on && (state.shown?.issue?.code === first || !readings.some((r) => r.code === code));
  };
  const top = COACH_ORDER.find((code) => problems[code]?.on && !mustWait(code));
  const wanted: Issue | null = top ? { code: top, toward: problems[top]?.toward } : null;

  let shown = state.shown;
  if (!shown || mayReplace(shown, wanted, problems, now)) shown = { issue: wanted, since: now };

  // A blink, judged against this person's own eyes.
  const eyes = m.face?.bio.eyeOpenness ?? null;
  const openness = eyes === null ? state.openness : state.openness === null ? eyes : state.openness * 0.9 + eyes * 0.1;
  const blinking = eyes !== null && openness !== null && eyes < openness * 0.8;

  const { steadyMs, countFrom } = timing(spec);
  let goodSince = wanted ? null : state.goodSince ?? now;
  let count: number | null = null;
  let capture = false;
  if (goodSince !== null && now - goodSince >= steadyMs) {
    const overdue = now - goodSince - takeAfterMs(spec);
    count = Math.max(1, countFrom - Math.floor((now - goodSince - steadyMs) / COUNT_STEP_MS));
    const clean = !blinking && readings.every((r) => r.grade !== 'bad');
    capture = overdue >= 0 && clean && (m.glasses !== undefined || overdue >= GRACE_MS);
    if (!capture && overdue >= GRACE_MS) {
      goodSince = now; // no clean frame came: start the wait again
      count = null;
    }
  }

  const ticks = Object.fromEntries(
    TICKS.map((tick) => [tick, !problems.NO_FACE?.on && !COACH_ORDER.some((code) => TICK_OF[code] === tick && problems[code]?.on)]),
  ) as Record<Tick, boolean>;

  return {
    state: { problems, shown, goodSince, last: m.face ? { at: now, anchors: m.face.anchors } : state.last, openness },
    view: { issue: shown.issue, count, ticks, stuck: !!shown.issue && now - shown.since >= STUCK_MS, capture },
  };
}
