import type { BiometricData } from '@/types/biometric';

/**
 * Where the face is, in pixels of any upright copy of the photo (the cut-out may
 * have another size than the upload), measured along the face's own axes so that
 * a tilted head can be measured and levelled.
 */
export interface FaceAxes {
  /** Midpoint between the eyes. */
  eyeX: number;
  eyeY: number;
  /** Head tilt in radians. Positive = the eye on the right of the picture is lower. */
  tilt: number;
  /** Eyes to chin, eyes to forehead landmark, and half of cheek to cheek. */
  toChin: number;
  toForehead: number;
  halfWidth: number;
}

/** buildBiometrics() puts the crown this many forehead-to-chin spans above the chin. */
const CROWN_TO_CHIN_SPANS = 1.3;

export function faceAxes(bio: BiometricData, width: number, height: number): FaceAxes {
  // `bio.roll` is measured on 0..1 coordinates, which squash a portrait photo and
  // make its tilt look smaller than it is: 6 degrees reads as 4.5 on a 3:4 photo.
  const tilt = Math.atan((Math.tan((bio.roll * Math.PI) / 180) * bio.imageHeight) / bio.imageWidth);
  const upright = Math.cos(tilt);

  const scaleX = width / bio.imageWidth;
  const scaleY = height / bio.imageHeight;
  const eyeY = bio.eyeCenterYNorm * height;
  const chinY = bio.chinY * scaleY;
  const foreheadY = chinY - (bio.faceHeight * scaleY) / CROWN_TO_CHIN_SPANS;

  return {
    eyeX: bio.faceCenterXNorm * width,
    eyeY,
    tilt,
    toChin: (chinY - eyeY) / upright,
    toForehead: (eyeY - foreheadY) / upright,
    halfWidth: (bio.faceWidth * scaleX) / 2 / upright,
  };
}
