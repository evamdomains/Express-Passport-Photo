import { describe, it, expect } from 'vitest';
import { BETA_BLOCKING_CHECKS } from '@/config/features';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import type { BiometricData } from '@/types/biometric';
import type { DocumentSpec, DocumentTypeId } from '@/types/document';
import type { EyeGazeResult } from '@/lib/face/EyeGazeEstimator';
import { computeCrop } from '@/lib/face/PassportComplianceEngine';
import { buildGateChecks } from '@/lib/face/compliance-gate';
import { facingLimits } from '@/lib/face/facing';
import { evaluateExposure } from '@/lib/face/image-quality';
import { allGood, instructionFor, speak, SPEAK_EVERY_MS, SPEAK_GOOD_AFTER_MS, STUCK_HINT, TICK_LABELS } from '@/lib/face/live-coach-copy';
import {
  captureDue, COACH_ORDER, COUNT_STEP_MS, guideOval, INITIAL_COACH, MIN_SHOW_FIXED_MS, MIN_SHOW_MS, reviewFrame, sideOnScreen,
  specForFrame, stepCoach, STUCK_MS, timing, type CoachCode, type CoachState, type CoachView, type LiveMeasurement, type Toward,
} from '@/lib/face/live-coach';

const US = DOCUMENT_SPECS.us_passport;
const CANADA = DOCUMENT_SPECS.canadian_passport;
const BABY = DOCUMENT_SPECS.baby_passport;

/** For the simulations: seconds on a busy build server, a fraction of one on a laptop. */
const SLOW = { timeout: 60_000 };

/** What a phone held upright and a laptop deliver. */
const PORTRAIT = { width: 1080, height: 1440 };
const LANDSCAPE = { width: 1280, height: 720 };

const LOOKING_AT_LENS: EyeGazeResult = {
  direction: 'LOOKING_STRAIGHT', confidence: 1, leftEyeHorizontal: 0, rightEyeHorizontal: 0,
  leftEyeVertical: 0, rightEyeVertical: 0, averageHorizontal: 0, averageVertical: 0, calibratedVertical: 0,
};

interface Person {
  /** 1 = the head fills the oval exactly. */
  size?: number;
  /** Away from the middle, in frame px: to the frame's right, and down. */
  dx?: number;
  dy?: number;
  /** Real degrees. */
  yaw?: number;
  pitch?: number;
  roll?: number;
  bio?: Partial<BiometricData>;
  /** Extra light on the person's own right cheek, in stops. Below 0 it is on their own left. */
  lightOnOwnRight?: number;
  mean?: number;
  shadow?: number;
  blown?: number;
  scene?: number;
  faces?: number;
  glasses?: boolean;
}

/** As in exposure-metrics.ts: how far apart two cheeks look when their light differs by so many stops. */
const looksUneven = (stops: number) => {
  const ratio = 2 ** (-Math.abs(stops) / 2.2);
  return (2 * (1 - ratio)) / (1 + ratio);
};

/** A well-placed, straight, evenly lit person looking into the lens, unless told otherwise. */
function person(at: number, p: Person = {}, spec: DocumentSpec = US, { width, height } = PORTRAIT): LiveMeasurement {
  const oval = guideOval(spec, width, height);
  const guideHead = oval.ry / 0.55;
  const head = guideHead * (p.size ?? 1);
  const eyes = oval.cy + oval.ry - guideHead * 0.537 + (p.dy ?? 0);
  const chin = eyes + head * 0.537;
  const cx = width / 2 + (p.dx ?? 0);
  const { yaw = 0, pitch = 0, roll = 0, lightOnOwnRight = 0, mean = 140 } = p;
  // landmarks.ts measures the tilt in 0..1 coordinates, which bends it when the frame isn't square.
  const skewedRoll = (Math.atan(Math.tan((roll * Math.PI) / 180) * (width / height)) * 180) / Math.PI;

  return {
    at,
    frameWidth: width,
    frameHeight: height,
    faceCount: p.faces ?? 1,
    glasses: 'glasses' in p ? p.glasses : false,
    face: {
      roll,
      anchors: [{ x: cx, y: eyes + head * 0.2 }, { x: cx, y: chin }, { x: cx, y: chin - head * 0.77 }],
      light: {
        side: -lightOnOwnRight, // their own right cheek is on the frame's left
        scene: p.scene ?? 130,
        quality: {
          measured: true, meanBrightness: mean, underExposureScore: 0, overExposureScore: p.blown ?? 0, shadowScore: p.shadow ?? 0.03,
          lightingBalanceScore: mean * looksUneven(lightOnOwnRight),
        },
      },
      bio: {
        faceDetected: true, faceCount: p.faces ?? 1, imageWidth: width, imageHeight: height,
        crownY: chin - head, chinY: chin, faceHeight: head, faceWidth: head * 0.642, faceRatio: head / height,
        faceCenterXNorm: cx / width, eyeCenterYNorm: eyes / height, faceHeightNorm: head / height,
        leftEyeY: eyes, rightEyeY: eyes, eyesOpen: true, eyeOpenness: 0.32,
        yaw, pitch, roll: skewedRoll, headTilt: skewedRoll,
        mouthOpen: false, mouthGap: 0.002, smileScore: 0.05, mouthState: 'NEUTRAL', teethVisibilityScore: 0,
        gaze: LOOKING_AT_LENS,
        ...p.bio,
      },
    },
  };
}

const nobody = (at: number): LiveMeasurement => ({ at, frameWidth: 1080, frameHeight: 1440, faceCount: 0, face: null });

/** A camera session: feeds frames at 10 a second and remembers what the coach said. */
class Session {
  now = 0;
  state: CoachState = INITIAL_COACH;
  view!: CoachView;
  constructor(readonly spec: DocumentSpec = US, readonly size = PORTRAIT) {}

  show(p: Person | null, ms = 100): this {
    for (let t = 0; t < ms; t += 100) {
      const m = p ? person(this.now, p, this.spec, this.size) : nobody(this.now);
      ({ state: this.state, view: this.view } = stepCoach(this.state, m, this.spec));
      this.now += 100;
    }
    return this;
  }
  get code() { return this.view.issue?.code ?? null; }
}

const firstWords = (p: Person | null, spec = US, size = PORTRAIT) => {
  const { issue } = new Session(spec, size).show(p).view;
  return { code: issue?.code ?? null, toward: issue?.toward, text: issue ? instructionFor(issue, 'adult').text : null };
};

const lookingAway: Partial<BiometricData> = { gaze: { ...LOOKING_AT_LENS, direction: 'LOOKING_DOWN', calibratedVertical: 0.1 } };

describe('one instruction for each problem', () => {
  it('says nothing to fix when everything is right', () => {
    const { view } = new Session().show({});
    expect(view.issue).toBeNull();
    expect(view.ticks).toEqual({ position: true, straight: true, light: true, eyes: true });
  });

  // Drift to the frame's right is drift to the person's own left, so the way back is their own right.
  const cases: [string, Person | null, CoachCode, Toward | undefined, string][] = [
    ['nobody there', null, 'NO_FACE', undefined, 'Put your face in the oval'],
    ['two people', { faces: 2 }, 'MANY_FACES', undefined, 'Only one person in the picture, please'],
    ['dark', { mean: 50, scene: 40 }, 'TOO_DARK', undefined, 'Too dark. Face a window or a lamp'],
    ['a little dark in a dim room', { mean: 85, scene: 60 }, 'TOO_DARK', undefined, 'Too dark. Face a window or a lamp'],
    ['glaring', { mean: 225 }, 'TOO_BRIGHT', undefined, 'Too bright. Move out of the strong light'],
    ['burnt-out spots on a dark face', { mean: 110, blown: 0.2 }, 'TOO_BRIGHT', undefined, 'Too bright. Move out of the strong light'],
    ['light from their right', { lightOnOwnRight: 1 }, 'SHADOW', 'right', 'Turn your body to your right, toward the light'],
    ['light from their left', { lightOnOwnRight: -1 }, 'SHADOW', 'left', 'Turn your body to your left, toward the light'],
    ['light from above', { shadow: 0.5 }, 'SHADOW', undefined, 'There are shadows on your face. Face a window'],
    ['too close', { size: 1.3 }, 'TOO_CLOSE', undefined, 'Move back a little'],
    ['too far', { size: 0.6 }, 'TOO_FAR', undefined, 'Come a little closer'],
    ['at the frame’s right', { dx: 120 }, 'OFF_CENTRE', 'right', 'Move a little to your right'],
    ['at the frame’s left', { dx: -120 }, 'OFF_CENTRE', 'left', 'Move a little to your left'],
    ['too high', { dy: -140 }, 'OFF_CENTRE', 'down', 'Move down a little'],
    ['too low', { dy: 140 }, 'OFF_CENTRE', 'up', 'Move up a little'],
    ['nose to the frame’s right', { yaw: 9 }, 'TURNED', 'right', 'Turn your head a little to your right'],
    ['nose to the frame’s left', { yaw: -9 }, 'TURNED', 'left', 'Turn your head a little to your left'],
    ['chin down', { pitch: 10 }, 'CHIN', 'up', 'Lift your chin a little'],
    ['chin up', { pitch: -10 }, 'CHIN', 'down', 'Lower your chin a little'],
    ['leaning to the frame’s right', { roll: 9 }, 'TILTED', 'right', 'Tilt your head a little to your right'],
    ['leaning to the frame’s left', { roll: -9 }, 'TILTED', 'left', 'Tilt your head a little to your left'],
    ['eyes shut', { bio: { eyesOpen: false, eyeOpenness: 0.03 } }, 'EYES_CLOSED', undefined, 'Open your eyes'],
    ['looking at the screen', { bio: lookingAway }, 'LOOKING_AWAY', undefined, 'Look into the camera lens'],
    ['mouth open', { bio: { mouthOpen: true, mouthGap: 0.3 } }, 'MOUTH_OPEN', undefined, 'Close your mouth'],
    ['big smile', { bio: { smileScore: 0.8 } }, 'SMILE', undefined, 'Relax your face, no big smile'],
    ['glasses', { glasses: true }, 'GLASSES', undefined, 'Take off your glasses'],
  ];
  it.each(cases)('%s', (_name, p, code, toward, text) => {
    expect(firstWords(p)).toEqual({ code, toward, text });
  });

  it('moving about: hold still', () => {
    const s = new Session().show({}, 500);
    for (let i = 1; i <= 4; i++) s.show({ dx: i % 2 ? 25 : -25 });
    expect(s.code).toBe('MOVING');
    expect(instructionFor(s.view.issue!, 'adult').text).toBe('Hold still');
  });

  it('has words for every problem, for adults and for babies', () => {
    for (const audience of ['adult', 'baby'] as const) {
      for (const code of COACH_ORDER) {
        for (const toward of ['left', 'right', 'up', 'down'] as const) {
          expect(instructionFor({ code, toward }, audience).text.length).toBeGreaterThan(5);
        }
      }
      expect(allGood(audience)).toMatch(/^Perfect/);
    }
    expect(STUCK_HINT).toMatch(/Capture/);
    expect(Object.values(TICK_LABELS)).toEqual(['Position', 'Straight', 'Light', 'Eyes']);
  });

  it('never says left or right to a parent, who would have to work out whose', () => {
    for (const code of COACH_ORDER) {
      for (const toward of ['left', 'right'] as const) {
        const { text, hint } = instructionFor({ code, toward }, 'baby');
        expect(`${text} ${hint ?? ''}`).not.toMatch(/\b(left|right)\b/i);
      }
    }
  });
});

describe('one at a time, the most important first', () => {
  it('works through every problem in order', () => {
    const problems: [CoachCode, Person][] = [
      ['MANY_FACES', { faces: 2 }],
      ['TOO_DARK', { mean: 50, scene: 40 }],
      ['SHADOW', { lightOnOwnRight: 1 }],
      ['TOO_CLOSE', { size: 1.3 }],
      ['OFF_CENTRE', { dx: 150 }],
      ['TURNED', { yaw: 7.5 }],
      ['CHIN', { pitch: 10 }],
      ['TILTED', { roll: 9 }],
      ['EYES_CLOSED', { bio: { eyesOpen: false, eyeOpenness: 0.02 } }],
      ['LOOKING_AWAY', { bio: lookingAway }],
      ['MOUTH_OPEN', { bio: { mouthGap: 0.12 } }], // lips apart; a wide open mouth goes before the eyes
      ['SMILE', { bio: { smileScore: 0.8 } }],
      ['GLASSES', { glasses: true }],
    ];
    const seen: (CoachCode | null)[] = [];
    for (let i = 0; i <= problems.length; i++) {
      // Everything from here down is still wrong; an earlier entry wins where two touch the same value.
      const rest = problems.slice(i).reverse().map(([, p]) => p);
      const p = Object.assign({}, ...rest, { bio: Object.assign({}, ...rest.map((r) => r.bio)) }) as Person;
      seen.push(new Session().show(p).code);
    }
    expect(seen).toEqual([...problems.map(([code]) => code), null]);
  });

  it('keeps the order the brief asked for', () => {
    expect(COACH_ORDER).toEqual([
      'NO_FACE', 'MANY_FACES', 'TOO_DARK', 'TOO_BRIGHT', 'SHADOW', 'TOO_CLOSE', 'TOO_FAR', 'OFF_CENTRE', 'TURNED', 'CHIN', 'TILTED',
      'EYES_CLOSED', 'LOOKING_AWAY', 'MOUTH_OPEN', 'SMILE', 'GLASSES', 'MOVING',
    ]);
  });

  it('ticks off what is already right', () => {
    expect(new Session().show({ yaw: 10 }).view.ticks).toEqual({ position: true, straight: false, light: true, eyes: true });
    expect(new Session().show({ dx: 150, lightOnOwnRight: 1 }).view.ticks).toEqual({ position: false, straight: true, light: false, eyes: true });
    expect(new Session().show(null).view.ticks).toEqual({ position: false, straight: false, light: false, eyes: false });
  });

  it('does not flash the ticks when the face comes back', () => {
    const s = new Session().show(null, 1000).show({ yaw: 20 });
    expect(Object.values(s.view.ticks)).toEqual([false, false, false, false]);
    s.show({ yaw: 20 }, 300);
    expect(s.view.ticks.straight).toBe(false);
  });
});

describe('left and right', () => {
  it('a mirrored preview keeps the person’s own side, a plain one swaps it', () => {
    expect(sideOnScreen('left', true)).toBe('left');
    expect(sideOnScreen('right', true)).toBe('right');
    expect(sideOnScreen('left', false)).toBe('right');
    expect(sideOnScreen('right', false)).toBe('left');
  });

  it.each([['front camera', true], ['back camera', false]])('%s: the arrow leads the face back to the oval', (_name, mirrored) => {
    for (const dx of [150, -150]) {
      const { toward } = firstWords({ dx });
      const arrow = sideOnScreen(toward as 'left' | 'right', mirrored) === 'right' ? 1 : -1;
      const faceOnScreen = mirrored ? -dx : dx; // from the middle, positive = right
      expect(Math.sign(faceOnScreen)).toBe(-arrow);
    }
  });

  /**
   * What people do when they hear the words. Physics, not coach logic: their own right is
   * the frame's left, so turning or moving to their right makes yaw, roll and dx smaller,
   * and turning toward a light evens out the cheeks. Per second, in degrees or head heights.
   */
  const MOVES: [words: RegExp, what: keyof Body, howMuch: number][] = [
    [/^Turn your body to your left/, 'light', 40], [/^Turn your body to your right/, 'light', -40],
    [/^Turn your head a little to your left/, 'yaw', 12], [/^Turn your head a little to your right/, 'yaw', -12],
    [/^Tilt your head a little to your left/, 'roll', 12], [/^Tilt your head a little to your right/, 'roll', -12],
    [/^Move a little to your left/, 'dx', 0.35], [/^Move a little to your right/, 'dx', -0.35],
    [/^Move down/, 'dy', 0.35], [/^Move up/, 'dy', -0.35],
    [/^Lower your chin/, 'pitch', 12], [/^Lift your chin/, 'pitch', -12],
    [/^Come a little closer/, 'size', 0.2], [/^Move back/, 'size', -0.2],
    [/^Perfect|^Hold still/, 'dx', 0],
  ];
  interface Body { dx: number; dy: number; size: number; yaw: number; pitch: number; roll: number; light: number }

  it.each([
    ['quick to react', { reactMs: 300, speed: 1, frameMs: 100, calmer: 1 }],
    // Goes too far each time, then corrects a little less, on a phone that manages 6 looks a second.
    ['clumsy', { reactMs: 700, speed: 1.6, frameMs: 170, calmer: 0.7 }],
  ])('leads people who start out wrong in every way to a photo, by words alone: %s', SLOW, (_name, { reactMs, speed, frameMs, calmer }) => {
    let seed = 7;
    const random = (min: number, max: number) => min + ((seed = (seed * 16807) % 2147483647) / 2147483647) * (max - min);

    for (const spec of [US, CANADA]) {
      for (const size of [PORTRAIT, LANDSCAPE]) {
        const head = guideOval(spec, size.width, size.height).ry / 0.55;
        for (let n = 0; n < 8; n++) {
          const body: Body = { dx: random(-0.5, 0.5), dy: random(-0.3, 0.3), size: random(0.6, 1.4), yaw: random(-25, 25), pitch: random(-20, 20), roll: random(-15, 15), light: random(-30, 30) };
          const start = { ...body };
          const effort: Partial<Record<keyof Body, number>> = {};
          const hearing: [at: number, words: string][] = [];
          let state = INITIAL_COACH, heard = '', photo = false, t = 0;
          for (; t < 40_000 && !photo; t += frameMs) {
            const m = person(t, { ...body, dx: body.dx * head, dy: body.dy * head, lightOnOwnRight: 2.2 * Math.sin((body.light * Math.PI) / 180) }, spec, size);
            const step = stepCoach(state, m, spec);
            state = step.state;
            photo = step.view.capture;
            // People need a moment to react to what they read.
            hearing.push([t + reactMs, step.view.issue ? instructionFor(step.view.issue, 'adult').text : allGood('adult')]);
            while (hearing.length && hearing[0][0] <= t) heard = hearing.shift()![1];
            if (!heard) continue;

            const move = MOVES.find(([words]) => words.test(heard));
            if (!move) throw new Error(`Nobody told me how to: ${heard}`);
            const [, what, howMuch] = move;
            if (!howMuch) continue; // holding still
            const before = effort[what] ?? howMuch * speed;
            effort[what] = howMuch * before < 0 ? -before * calmer : before; // the other way now: went too far
            body[what] += (effort[what]! * frameMs) / 1000;
          }
          expect(photo, `${spec.id} ${size.width}x${size.height} from ${JSON.stringify(start)} ended at ${JSON.stringify(body)}`).toBe(true);
          expect(Math.abs(body.yaw)).toBeLessThan(7);
          expect(Math.abs(body.roll)).toBeLessThan(7);
        }
      }
    }
  });
});

describe('steady instructions', () => {
  it('a value that hovers around the limit does not flicker', () => {
    const s = new Session().show({}, 500);
    for (let i = 0; i < 40; i++) expect(s.show({ yaw: i % 2 ? 4.6 : 5.9 }).code).toBeNull();
    s.show({ yaw: 9 }, 400);
    expect(s.code).toBe('TURNED');
    for (let i = 0; i < 40; i++) expect(s.show({ yaw: i % 2 ? 5.4 : 6.6 }).code).toBe('TURNED');
    expect(s.show({ yaw: 3 }, 400).code).toBeNull();
  });

  it('one odd frame changes nothing', () => {
    const s = new Session().show({}, 500);
    for (const odd of [{ yaw: 30 }, { roll: 20 }, null, { bio: { eyesOpen: false, eyeOpenness: 0.02 } }, { mean: 40, scene: 30 }]) {
      expect(s.show(odd).show({}).code).toBeNull();
    }
  });

  it('a blink is not "Open your eyes", but eyes that stay shut are', () => {
    const shut: Person = { bio: { eyesOpen: false, eyeOpenness: 0.03 } };
    const s = new Session().show({}, 500).show(shut, 400);
    expect(s.code).toBeNull();
    expect(s.show(shut, 500).code).toBe('EYES_CLOSED');
  });

  it('never tells people with narrow eyes to open them, and still takes their photo', () => {
    // 0.12 is "closed" for the final check, yet far more open than any shut eye (under 0.05).
    const s = new Session().show({ bio: { eyesOpen: false, eyeOpenness: 0.12 } }, 3300);
    expect(s.code).toBeNull();
    expect(s.view.ticks.eyes).toBe(true);
  });

  it('an instruction stays up long enough to read before a more important one', () => {
    const s = new Session().show({ yaw: 10 }).show({ yaw: 10, dx: 150 }, MIN_SHOW_MS - 100);
    expect(s.code).toBe('TURNED');
    expect(s.show({ yaw: 10, dx: 150 }).code).toBe('OFF_CENTRE');
  });

  it('gives way sooner once it has been followed', () => {
    const s = new Session().show({ dx: 150, yaw: 10 }).show({ yaw: 10 }, MIN_SHOW_FIXED_MS - 100);
    expect(s.code).toBe('OFF_CENTRE');
    expect(s.show({ yaw: 10 }).code).toBe('TURNED');
  });

  it('never leaves the wrong side up after someone turned too far', () => {
    const s = new Session().show({ yaw: 10 }, 200);
    expect(s.view.issue).toEqual({ code: 'TURNED', toward: 'right' });
    expect(s.show({ yaw: -10 }).view.issue).toEqual({ code: 'TURNED', toward: 'left' });
  });

  it('good news does not wait', () => {
    const s = new Session().show({ yaw: 10 }, 200).show({}, 300);
    expect(s.code).toBeNull();
  });

  it('sideways before up or down, so the two do not take turns', () => {
    const s = new Session();
    for (let i = 0; i < 20; i++) {
      const wobble = i % 2 ? 6 : -6;
      expect(s.show({ dx: 100 + wobble, dy: 120 - wobble }).view.issue).toEqual({ code: 'OFF_CENTRE', toward: 'right' });
    }
  });

  it('offers extra help after a while on the same instruction', () => {
    const s = new Session().show({ yaw: 10 }, STUCK_MS - 200);
    expect(s.view.stuck).toBe(false);
    expect(s.show({ yaw: 10 }, 400).view.stuck).toBe(true);
    expect(s.show({}, 400).view.stuck).toBe(false);
  });

  it('forgets everything about a face that left', () => {
    const s = new Session().show({ glasses: true, yaw: 20 }, 500).show(null, 1500);
    expect(s.view.issue).toEqual({ code: 'NO_FACE', toward: undefined });
    expect(s.show({}, 1500).code).toBeNull();
  });
});

describe('the photo takes itself', () => {
  const { steadyMs } = timing(US);

  it('counts 3, 2, 1 after a good second, then captures once', () => {
    const s = new Session();
    const counts: (number | null)[] = [];
    let taken = -1;
    for (let i = 0; i < 40 && taken < 0; i++) {
      s.show({});
      counts.push(s.view.count);
      if (s.view.capture) taken = s.now - 100;
    }
    expect(counts.indexOf(3) * 100).toBe(steadyMs);
    expect([...new Set(counts)]).toEqual([null, 3, 2, 1]);
    expect(counts.filter((c) => c === 3)).toHaveLength(COUNT_STEP_MS / 100);
    expect(counts.filter((c) => c === 2)).toHaveLength(COUNT_STEP_MS / 100);
    expect(taken).toBe(steadyMs + 3 * COUNT_STEP_MS);
  });

  it('asks for a full-size frame exactly when it may become the photo', () => {
    const s = new Session();
    for (let i = 0; i < 40; i++) {
      const due = captureDue(s.state, s.now, US);
      s.show({});
      expect(s.view.capture).toBe(due);
      if (due) return;
    }
    throw new Error('never took a photo');
  });

  it.each<[string, Person | null]>([
    ['turning away', { yaw: 12 }],
    ['tilting', { roll: 10 }],
    ['coming closer', { size: 1.3 }],
    ['leaving', null],
    ['a second person', { faces: 2 }],
    ['the light going out', { mean: 40, scene: 30 }],
    ['putting glasses on', { glasses: true }],
  ])('%s cancels the count, and it starts over from 3', (_name, change) => {
    const s = new Session().show({}, steadyMs + 900);
    expect(s.view.count).toBe(2);
    s.show(change, 700);
    expect(s.view).toMatchObject({ count: null, capture: false });
    expect(s.view.issue).not.toBeNull();
    s.show({}, 1200);
    expect(s.view.issue).toBeNull();
    let next = s.view.count;
    while (next === null) next = s.show({}).view.count;
    expect(next).toBe(3);
  });

  it('moving cancels the count', () => {
    const s = new Session().show({}, steadyMs + 900);
    expect(s.view.count).toBe(2);
    s.show({ dx: 25 }).show({ dx: -20 }).show({ dx: 25 }).show({ dx: -20 });
    expect(s.view).toMatchObject({ count: null, capture: false, issue: { code: 'MOVING' } });
  });

  it('waits out a blink at zero instead of photographing it', () => {
    const s = new Session().show({}, steadyMs + 3 * COUNT_STEP_MS);
    expect(s.view).toMatchObject({ count: 1, capture: false });
    s.show({ bio: { eyeOpenness: 0.2 } }); // lids on their way down: open enough for the final check, but not for a good photo
    expect(s.view).toMatchObject({ count: 1, capture: false });
    s.show({ bio: { eyesOpen: false, eyeOpenness: 0.04 } }, 200);
    expect(s.view).toMatchObject({ count: 1, capture: false });
    expect(s.show({}).view.capture).toBe(true);
  });

  it('waits a moment for the glasses detector to answer, but not for ever', () => {
    const undecided: Person = { glasses: undefined };
    const s = new Session().show(undecided, steadyMs + 3 * COUNT_STEP_MS + 500);
    expect(s.view).toMatchObject({ issue: null, count: 1, capture: false });
    expect(s.show({ glasses: false }).view.capture).toBe(true);

    const slow = new Session().show(undecided, steadyMs + 3 * COUNT_STEP_MS + 1500);
    expect(slow.view.capture).toBe(false);
    expect(slow.show(undecided).view.capture).toBe(true);

    const found = new Session().show(undecided, steadyMs + 3 * COUNT_STEP_MS + 500).show({ glasses: true }, 400);
    expect(found.view).toMatchObject({ issue: { code: 'GLASSES' }, count: null, capture: false });
  });

  it('starts over when no clean frame comes', () => {
    const s = new Session().show({}, steadyMs + 3 * COUNT_STEP_MS);
    // Lips just apart in every other frame: never long enough to complain, never clean.
    for (let i = 0; i < 40; i++) {
      s.show({ bio: { mouthGap: 0.1 } });
      expect(s.view.capture).toBe(false);
      if (s.view.count === null) return;
    }
    throw new Error('kept waiting at 1');
  });

  it('babies: a shorter wait, wider limits, no countdown to sit through', () => {
    const relaxed: Person = { yaw: 7.5, pitch: -9, roll: 7, bio: { mouthGap: 0.15, eyeOpenness: 0.1, eyesOpen: false, gaze: lookingAway.gaze } };
    const s = new Session(BABY).show(relaxed, 1200);
    expect(s.view).toMatchObject({ issue: null, count: 1, capture: false });
    expect(s.show(relaxed).view.capture).toBe(true);
    expect(new Session(BABY).show({ yaw: 11 }).code).toBe('TURNED');
    expect(new Session(BABY).show({ bio: { mouthGap: 0.6, mouthOpen: true } }).code).toBe('MOUTH_OPEN');
  });

  it('whatever pose it still photographs passes the final check', SLOW, () => {
    for (const spec of [US, CANADA, BABY]) {
      for (const size of [PORTRAIT, LANDSCAPE]) {
        for (const [axis, way] of [['yaw', 1], ['yaw', -1], ['pitch', 1], ['pitch', -1], ['roll', 1], ['roll', -1]] as const) {
          // The worst case: a head that was straight and drifted as far as the coach lets it.
          const accepts = (angle: number) => !new Session(spec, size).show({}, 200).show({ [axis]: way * angle }, 500).view.issue;
          let furthest = 14;
          expect(accepts(furthest)).toBe(false);
          while (furthest > 0 && !accepts(furthest)) furthest -= 0.25;

          const { bio } = person(0, { [axis]: way * furthest }, spec, size).face!;
          const head = (mayBlock?: typeof BETA_BLOCKING_CHECKS) =>
            buildGateChecks(bio, spec, undefined, mayBlock).checks.filter((c) => /^head/.test(c.key)).map((c) => c.status);
          const name = `${spec.id} ${size.width}x${size.height} ${axis} ${way * furthest}`;
          expect(new Set(head(BETA_BLOCKING_CHECKS)), name).toEqual(new Set(['PASS']));
          // The strict gate doesn't level the head, and reads a tilt too large on wide pictures.
          if (axis === 'roll' && size === LANDSCAPE) expect(head(), name).not.toContain('FAIL');
          else expect(new Set(head()), name).toEqual(new Set(['PASS']));
        }
      }
    }
  });

  it('leaves a window people can hold: at least 3.5 degrees either way, on a laptop too', () => {
    for (const spec of Object.values(DOCUMENT_SPECS)) {
      for (const size of [PORTRAIT, LANDSCAPE]) {
        for (const pose of [{ yaw: 3.5 }, { pitch: 3.5 }, { roll: 3.5 }]) expect(new Session(spec, size).show(pose).code).toBeNull();
      }
    }
  });
});

describe('an open mouth and the eyes', () => {
  it('has the mouth closed first, because an open one makes the eyes hard to read', () => {
    const open = { mouthOpen: true, mouthGap: 0.4 };
    expect(new Session().show({ bio: { ...lookingAway, ...open } }).code).toBe('MOUTH_OPEN');
    const s = new Session().show({ bio: lookingAway }, 1500);
    expect(s.code).toBe('LOOKING_AWAY');
    expect(s.show({ bio: { ...lookingAway, ...open } }, 1500).code).toBe('MOUTH_OPEN');
    expect(s.show({ bio: lookingAway }, 1000).code).toBe('LOOKING_AWAY');
    expect(s.show({}, 1000).code).toBeNull();
  });
});

describe('light', () => {
  it('accepts well-lit dark skin in a normal room', () => {
    expect(firstWords({ mean: 75, scene: 120 }).code).toBeNull();
  });

  it('judges the difference between the cheeks the same way on dark and light skin', () => {
    for (const mean of [80, 110, 150, 190]) {
      const at = (stops: number) => firstWords({ mean, lightOnOwnRight: stops });
      expect(at(0.3).code).toBeNull();
      expect(at(0.6)).toMatchObject({ code: 'SHADOW', toward: 'right' });
      expect(at(-0.6)).toMatchObject({ code: 'SHADOW', toward: 'left' });
    }
  });

  it('is only happy with light the final check has nothing to say about', () => {
    for (let stops = 0; stops < 1.5; stops += 0.05) {
      const m = person(0, { lightOnOwnRight: stops });
      const settled = new Session().show({ lightOnOwnRight: stops }, 3000).code;
      const verdict = evaluateExposure(m.face!.light!.quality).status;
      if (settled === null) expect(verdict).toBe('PASS');
      if (verdict === 'FAIL') expect(settled).toBe('SHADOW');
    }
  });

  it('does not mistake a headscarf or a cap for a shadow', () => {
    // Measured on evenly lit faces with beards, fringes, scarves and caps: up to 0.1.
    expect(firstWords({ shadow: 0.1 }).code).toBeNull();
  });

  it('does not judge cheeks that can’t be compared: a turned head is about the head', () => {
    expect(firstWords({ yaw: -48, lightOnOwnRight: -1 })).toMatchObject({ code: 'TURNED', toward: 'left' });
  });

  it('sorts out the head first when that is what keeps the light from being judged', () => {
    // Told to turn toward the light, they turned their head as well.
    const s = new Session().show({ lightOnOwnRight: 1 }, 1500);
    expect(s.code).toBe('SHADOW');
    expect(s.show({ yaw: 12 }, 1500).code).toBe('TURNED');
    // Not back and forth between the two on the way: first the head, then the light.
    expect(s.show({ yaw: 7, lightOnOwnRight: 1 }, 2000).code).toBe('TURNED');
    expect(s.show({ yaw: 2, lightOnOwnRight: 1 }, 1000).code).toBe('SHADOW');
    expect(s.show({ yaw: 2 }, 1000).code).toBeNull();
  });

  it('judges the light on every head that counts as straight, on babies too', () => {
    for (const spec of [US, BABY]) {
      for (let yaw = 0; yaw <= facingLimits(spec === BABY).turn.ok; yaw += 0.5) {
        const dark: Person = { yaw, lightOnOwnRight: 1.2 };
        const name = `${spec.id} turned ${yaw}`;
        expect(reviewFrame(person(0, dark, spec), spec).map((i) => i.code), name).toEqual(['SHADOW']);
        // Evenly lit and straight at first, then the head drifts and the light changes.
        const s = new Session(spec).show({}, 300);
        for (let i = 0; i < 40; i++) expect(s.show(dark).view.capture, name).toBe(false);
      }
    }
  });

  it('does not blame the light for the wall behind a turned head', () => {
    const s = new Session().show({ yaw: 18, blown: 0.2 }, 1500);
    expect(s.code).toBe('TURNED');
    expect(s.show({ yaw: 2, blown: 0.2 }, 1500).code).toBe('TOO_BRIGHT');
    expect(s.show({ yaw: 18, blown: 0.2 }, 1500).code).toBe('TURNED');
  });
});

describe('framing: the finished photo with both shoulders fits the picture', () => {
  const FRAMES = [PORTRAIT, { width: 720, height: 1280 }, { width: 480, height: 640 }, LANDSCAPE, { width: 1440, height: 1080 }, { width: 640, height: 480 }];
  const everyFrame = Object.values(DOCUMENT_SPECS).flatMap((spec) => FRAMES.map((size) => [spec.id, `${size.width}x${size.height}`, spec, size] as const));

  /** The crop the server will make when the real hair is taller than the estimate. */
  const finalCrop = (bio: BiometricData, spec: DocumentSpec, hair: number) => computeCrop({ ...bio, faceHeightNorm: bio.faceHeightNorm * hair }, spec);

  it.each(everyFrame)('%s in %s: filling the oval is right', (_id, _size, spec, size) => {
    const s = new Session(spec, size).show({});
    expect(s.view.issue).toBeNull();
    const oval = guideOval(spec, size.width, size.height);
    expect(oval.cy - oval.ry).toBeGreaterThan(0);
    expect(oval.cy + oval.ry).toBeLessThan(size.height);
    // Even with thick hair, the crop is inside the frame on all sides.
    const crop = finalCrop(person(0, {}, spec, size).face!.bio, spec, 1.14);
    expect(crop.left).toBeGreaterThan(0);
    expect(crop.top).toBeGreaterThan(0);
    expect(crop.left + crop.width).toBeLessThan(1);
    expect(crop.top + crop.height).toBeLessThan(1);
  });

  it.each(everyFrame)('%s in %s: whatever counts as well placed keeps the crop inside the frame', (_id, _size, spec, size) => {
    let accepted = 0;
    for (let grow = 0.6; grow < 1.5; grow += 0.02) {
      for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        for (const off of [0.02, 0.05, 0.08, 0.11, 0.14]) {
          const p = { size: grow, dx: dx * off * size.width, dy: dy * off * size.height };
          if (new Session(spec, size).show(p).view.issue) continue;
          accepted++;
          const crop = finalCrop(person(0, p, spec, size).face!.bio, spec, 1.09); // typical hair
          expect(crop.left).toBeGreaterThanOrEqual(-0.001);
          expect(crop.top).toBeGreaterThanOrEqual(-0.001);
          expect(crop.left + crop.width).toBeLessThanOrEqual(1.001);
          expect(crop.top + crop.height).toBeLessThanOrEqual(1.001);
        }
      }
    }
    expect(accepted).toBeGreaterThan(20); // and it isn't a needle's eye
  });

  it('upright phone: the US square needs the shoulders’ width, so faces must be smaller than for Canada', () => {
    const height = (spec: DocumentSpec) => guideOval(spec, PORTRAIT.width, PORTRAIT.height).ry;
    expect(height(US)).toBeLessThan(height(CANADA));
    const face = person(0, { size: 1.12 }, CANADA).face!.bio;
    expect(stepCoach(INITIAL_COACH, { ...person(0, {}, US), face: { ...person(0, {}, US).face!, bio: { ...face } } }, US).view.issue?.code).toBe('TOO_CLOSE');
    expect(new Session(CANADA).show({}).view.issue).toBeNull();
  });

  it('laptop: the tall Canadian photo needs more room above and below, so faces must be smaller than for the US', () => {
    const height = (spec: DocumentSpec) => guideOval(spec, LANDSCAPE.width, LANDSCAPE.height).ry;
    expect(height(CANADA)).toBeLessThan(height(US));
  });

  it('too close is where the crop stops fitting, not a fixed face size', () => {
    for (const [spec, size] of [[US, PORTRAIT], [US, LANDSCAPE], [CANADA, PORTRAIT], [CANADA, LANDSCAPE]] as const) {
      for (let grow = 1; grow < 1.4; grow += 0.01) {
        const crop = finalCrop(person(0, { size: grow }, spec, size).face!.bio, spec, 1.14);
        const code = new Session(spec, size).show({}, 300).show({ size: grow }, 1500).code;
        if (Math.max(crop.width, crop.height) > 1.001) expect(code).toBe('TOO_CLOSE');
        if (Math.max(crop.width, crop.height) < 0.95) expect(code).toBeNull();
      }
    }
  });

  it('the old oval (70% of the picture’s height) made people come far too close', () => {
    const size = (0.7 * PORTRAIT.height * 0.5) / guideOval(US, PORTRAIT.width, PORTRAIT.height).ry;
    expect(firstWords({ size }).code).toBe('TOO_CLOSE');
  });

  it('a poor camera needs the face closer, but never closer than the shoulders allow', () => {
    const POOR = { width: 480, height: 640 };
    expect(firstWords({ size: 0.72 }, US, PORTRAIT).code).toBeNull();
    expect(firstWords({ size: 0.72 }, US, POOR).code).toBe('TOO_FAR');
    expect(firstWords({}, US, POOR).code).toBeNull();
    expect(firstWords({}, US, { width: 240, height: 320 }).code).toBeNull();
  });

  it('frames for the most demanding document when it isn’t known yet', () => {
    expect(specForFrame(undefined, PORTRAIT.width, PORTRAIT.height).id).toBe('us_passport');
    expect(specForFrame(undefined, LANDSCAPE.width, LANDSCAPE.height).id).toBe('canadian_passport');
    expect(specForFrame('canadian_pr_card', PORTRAIT.width, PORTRAIT.height).id).toBe('canadian_pr_card');
    for (const size of FRAMES) {
      const chosen = specForFrame(undefined, size.width, size.height);
      for (const other of [US, CANADA]) {
        const { bio } = person(0, {}, chosen, size).face!;
        const crop = finalCrop(bio, other, 1.14);
        expect(Math.max(crop.width, crop.height)).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('a note for a photo taken by hand', () => {
  it('lists what is off, most important first', () => {
    const m = person(0, { yaw: 7.5, lightOnOwnRight: 1, bio: { mouthOpen: true } });
    expect(reviewFrame(m, US)).toEqual([{ code: 'SHADOW', toward: 'right' }, { code: 'TURNED', toward: 'right' }, { code: 'MOUTH_OPEN', toward: undefined }]);
    expect(reviewFrame(person(0), US)).toEqual([]);
    expect(reviewFrame(nobody(0), US)).toEqual([{ code: 'NO_FACE', toward: undefined }]);
  });
});

describe('speaking to screen readers', () => {
  it('says something new at most every few seconds, and never repeats itself', () => {
    let last = speak(null, 'Move back a little', 0);
    expect(last).toEqual({ text: 'Move back a little', at: 0 });
    expect(speak(last, 'Move back a little', 60_000)).toBe(last);
    expect(speak(last, 'Hold still', SPEAK_EVERY_MS - 1)).toBe(last);
    last = speak(last, 'Hold still', SPEAK_EVERY_MS);
    expect(last).toEqual({ text: 'Hold still', at: SPEAK_EVERY_MS });
  });

  it('good news comes sooner, so "hold still" is heard before the photo', () => {
    const last = speak(null, 'Move back a little', 0);
    expect(speak(last, allGood('adult'), SPEAK_GOOD_AFTER_MS, true).text).toBe(allGood('adult'));
    expect(SPEAK_GOOD_AFTER_MS).toBeLessThan(timing(US).steadyMs + 3 * COUNT_STEP_MS);
  });

  it('a wobbling reading is not read out over and over', () => {
    let last = speak(null, 'A', 0);
    let said = 1;
    for (let t = 100; t <= 9000; t += 100) {
      const next = speak(last, t % 200 ? 'A' : 'B', t);
      if (next !== last) said++;
      last = next;
    }
    expect(said).toBeLessThanOrEqual(4);
  });
});
