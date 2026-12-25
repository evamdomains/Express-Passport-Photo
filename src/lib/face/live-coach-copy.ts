import type { CoachCode, Issue, Tick, Toward } from './live-coach';

/**
 * What the live coach says. `text` is the one instruction; `hint` helps when the
 * instruction alone may not. Left and right are the person's own, as in
 * live-coach.ts.
 */
export interface Instruction {
  text: string;
  hint?: string;
}

/** Adults follow the instruction themselves. For a baby, a grown-up does. */
export type Audience = 'adult' | 'baby';

type Line = Instruction | ((toward: Toward | undefined) => Instruction);

const ADULT: Record<CoachCode, Line> = {
  NO_FACE: { text: 'Put your face in the oval' },
  MANY_FACES: { text: 'Only one person in the picture, please', hint: 'A face on a poster or a screen counts too.' },
  TOO_DARK: { text: 'Too dark. Face a window or a lamp' },
  TOO_BRIGHT: { text: 'Too bright. Move out of the strong light' },
  SHADOW: (toward) =>
    toward
      ? { text: `Turn your body to your ${toward}, toward the light`, hint: 'Turn slowly and take the camera with you.' }
      : { text: 'There are shadows on your face. Face a window' },
  TOO_CLOSE: { text: 'Move back a little', hint: 'Both shoulders have to fit in the photo.' },
  TOO_FAR: { text: 'Come a little closer' },
  OFF_CENTRE: (toward) => {
    if (toward === 'up') return { text: 'Move up a little', hint: 'Or lower the camera.' };
    if (toward === 'down') return { text: 'Move down a little', hint: 'Or raise the camera.' };
    return { text: `Move a little to your ${toward}` };
  },
  TURNED: (toward) => ({ text: `Turn your head a little to your ${toward}`, hint: 'Point your nose at the camera.' }),
  CHIN: (toward) =>
    toward === 'up'
      ? { text: 'Lift your chin a little', hint: 'Or lower the camera to eye level.' }
      : { text: 'Lower your chin a little', hint: 'Or raise the camera to eye level.' },
  TILTED: (toward) => ({ text: `Tilt your head a little to your ${toward}`, hint: 'Both eyes should be level.' }),
  EYES_CLOSED: { text: 'Open your eyes' },
  LOOKING_AWAY: { text: 'Look into the camera lens', hint: 'Not at yourself on the screen.' },
  MOUTH_OPEN: { text: 'Close your mouth' },
  SMILE: { text: 'Relax your face, no big smile' },
  GLASSES: { text: 'Take off your glasses', hint: 'Not wearing any? Just tap Capture.' },
  MOVING: { text: 'Hold still' },
};

/** No left or right here: the grown-up would have to work out whose. The arrow on screen shows the way. */
const BABY: Record<CoachCode, Line> = {
  NO_FACE: { text: 'Get your baby’s face in the oval' },
  MANY_FACES: { text: 'Only your baby in the picture, please', hint: 'Keep your own face and hands out of view.' },
  TOO_DARK: { text: 'Too dark. Move closer to a window' },
  TOO_BRIGHT: { text: 'Too bright. Move out of the strong light' },
  SHADOW: { text: 'One side of the face is dark. Turn your baby toward the light' },
  TOO_CLOSE: { text: 'Move the camera back a little', hint: 'Both shoulders have to fit in the photo.' },
  TOO_FAR: { text: 'Move the camera a little closer' },
  OFF_CENTRE: { text: 'Get your baby’s face in the middle of the oval' },
  TURNED: { text: 'Turn your baby’s face to the camera', hint: 'A toy held just above the camera helps.' },
  CHIN: (toward) => ({ text: toward === 'up' ? 'Lift your baby’s chin a little' : 'Lower your baby’s chin a little' }),
  TILTED: { text: 'Straighten your baby’s head' },
  EYES_CLOSED: { text: 'Wait until your baby’s eyes are open' },
  LOOKING_AWAY: { text: 'Get your baby to look at the camera' },
  MOUTH_OPEN: { text: 'Wait until your baby’s mouth is closed' },
  SMILE: { text: 'Wait for a calm face' },
  GLASSES: { text: 'Take off your baby’s glasses', hint: 'Not wearing any? Just tap Capture.' },
  MOVING: { text: 'Hold still' },
};

export function instructionFor({ code, toward }: Issue, audience: Audience): Instruction {
  const line = (audience === 'baby' ? BABY : ADULT)[code];
  return typeof line === 'function' ? line(toward) : line;
}

/** Everything is right. People look at themselves on the screen, so send their eyes to the lens. */
export const allGood = (audience: Audience): string =>
  audience === 'baby' ? 'Perfect. Hold the camera still' : 'Perfect. Look into the lens and hold still';

export const STUCK_HINT = 'Can’t get this right? Tap Capture any time.';

export const TICK_LABELS: Record<Tick, string> = { position: 'Position', straight: 'Straight', light: 'Light', eyes: 'Eyes' };

// ── Speaking it ──────────────────────────────────────────────────────────────

export interface Spoken {
  text: string;
  at: number;
}

/** Screen readers get a new instruction at most this often. */
export const SPEAK_EVERY_MS = 2500;
/** Except good news: "hold still" has to be heard before the photo is taken. */
export const SPEAK_GOOD_AFTER_MS = 1000;

/**
 * What a screen reader should have been told by now. Returns `last` itself while
 * there is nothing new to say or it is too soon, so a wobble isn't read out.
 */
export function speak(last: Spoken | null, text: string, now: number, isGood = false): Spoken {
  if (last && (last.text === text || now - last.at < (isGood ? SPEAK_GOOD_AFTER_MS : SPEAK_EVERY_MS))) return last;
  return { text, at: now };
}
