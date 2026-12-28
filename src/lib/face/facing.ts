import type { AxisResult, BiometricData } from '@/types/biometric';

/**
 * Does the face look straight into the camera? The software can't turn a head, so in the
 * free beta a photo at an angle is refused. The live camera coach uses the same limits.
 *
 * The limits are in degrees of the face model, which are not real ones. Straight test
 * faces turned by a known angle show that it reads only about 70% of a turn, so 8.5 is a
 * head really turned by 11 to 14 degrees. A nod has an offset as well: straight adults read
 * -5 to +10 (the low end with an open mouth) and babies, with their high foreheads, -16 to +2.
 */
interface Limits {
  /** Turned to a side: straight up to `ok`, refused from `refuse`. */
  turn: { ok: number; refuse: number };
  /** Above 0 the chin is down. Straight inside `ok`, refused outside `refuse`. */
  nod: { ok: readonly [number, number]; refuse: readonly [number, number] };
}

const ADULT: Limits = { turn: { ok: 6.5, refuse: 8.5 }, nod: { ok: [-6.5, 10], refuse: [-9, 14] } };
const INFANT: Limits = { turn: { ok: 10, refuse: 13 }, nod: { ok: [-17, 7], refuse: [-22, 11] } };

export const facingLimits = (infant?: boolean): Limits => (infant ? INFANT : ADULT);

export function evaluateFacing({ yaw, pitch }: Pick<BiometricData, 'yaw' | 'pitch'>, infant = false): AxisResult {
  const { turn, nod } = facingLimits(infant);
  const face = infant ? "Your baby's face" : 'Your face';
  const chin = infant ? "Your baby's chin" : 'Your chin';
  const low = pitch > 0;

  // Left and right are left out: they mean the opposite on a mirrored picture.
  if (!(Math.abs(yaw) <= turn.refuse)) {
    return { status: 'FAIL', value: yaw, message: `${face} is turned to one side. Look straight into the camera and take the photo again.` };
  }
  if (!(pitch >= nod.refuse[0] && pitch <= nod.refuse[1])) {
    return { status: 'FAIL', value: pitch, message: `${chin} is too ${low ? 'low. Raise' : 'high. Lower'} it, look straight into the camera and take the photo again.` };
  }
  if (Math.abs(yaw) > turn.ok) {
    return { status: 'WARNING', value: yaw, message: `${face} is turned a little to one side. A photo looking straight into the camera is safer.` };
  }
  if (pitch < nod.ok[0] || pitch > nod.ok[1]) {
    return { status: 'WARNING', value: pitch, message: `${chin} is a little ${low ? 'low' : 'high'}. A photo looking straight into the camera is safer.` };
  }
  return { status: 'PASS', message: 'Facing the camera directly.' };
}
