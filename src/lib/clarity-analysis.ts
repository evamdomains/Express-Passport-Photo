import sharp from 'sharp';
import type { BiometricData } from '@/types/biometric';
import { clarityBox, clarityScale, evaluateClarity, measureClarity } from './face/face-clarity';

/**
 * Repeats the browser's focus and cover check on the uploaded file, before PhotoRoom.
 * `measured: false` means that the face could not be read.
 */
export async function analyzeClarity(
  photo: Buffer,
  bio: BiometricData,
  infant: boolean,
): Promise<{ measured: boolean; problem: string | null }> {
  const metrics = await measure(photo, bio);
  if (!metrics) return { measured: false, problem: null };
  const { focus, covered } = evaluateClarity(metrics, infant);
  return { measured: true, problem: focus.status === 'FAIL' ? focus.message : covered };
}

async function measure(photo: Buffer, bio: BiometricData) {
  const box = clarityBox(bio);
  if (!box) return null;
  const scale = clarityScale(bio);
  try {
    const { data, info } = await sharp(photo)
      .rotate() // the face was measured on the upright photo
      .extract(box)
      .resize(Math.round(box.width * scale), Math.round(box.height * scale), { fit: 'fill' })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    return measureClarity({ data, width: info.width, height: info.height, channels: 3 }, bio);
  } catch {
    return null; // a file sharp can't read, or a box outside it
  }
}
