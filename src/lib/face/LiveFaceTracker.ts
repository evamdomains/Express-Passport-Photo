'use client';

// Types only: MediaPipe itself is loaded in load(), when the camera opens.
import type { FaceLandmarker, FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import type { BiometricConfig, BiometricData } from '@/types/biometric';
import { estimateEyeGaze } from './EyeGazeEstimator';
import { faceAxes } from './face-axes';
import { buildBiometrics, IDX, type LM } from './landmarks';
import type { LiveMeasurement } from './live-coach';
import { measureFaceLight, type FaceLight } from './live-light';
import { suppressMediapipeConsoleNoise } from './suppress-mediapipe-logs';

const WASM_PATH = '/models/wasm';
const MODEL_PATH = '/models/face_landmarker.task';

/** Longest side of the copy we analyse. The model shrinks the face to 256 px anyway, so more only costs time. */
const ANALYSE_PX = 640;

interface Frame {
  width: number;
  height: number;
  at: number;
}

/**
 * MediaPipe's answer for one frame, as the coach wants it. Uses the same
 * buildBiometrics() as the final check, so both judge a face by the same numbers.
 */
export function toMeasurement(
  result: Pick<FaceLandmarkerResult, 'faceLandmarks' | 'faceBlendshapes' | 'facialTransformationMatrixes'>,
  { width, height, at }: Frame,
  cfg: BiometricConfig,
  lightOn: (bio: BiometricData) => FaceLight | undefined = () => undefined,
): LiveMeasurement {
  const faces: LM[][] = result.faceLandmarks;
  const none: LiveMeasurement = { at, frameWidth: width, frameHeight: height, faceCount: faces.length, face: null };
  if (!faces.length) return none;

  // Guide the person in front, not somebody walking past behind them.
  const size = (lm: LM[]) => lm[IDX.chin].y - lm[IDX.foreheadTop].y;
  const nearest = faces.reduce((best, lm, i) => (size(lm) > size(faces[best]) ? i : best), 0);
  const lm = faces[nearest];
  const matrix = result.facialTransformationMatrixes?.[nearest]?.data;

  const bio = buildBiometrics(
    lm,
    result.faceBlendshapes?.[nearest]?.categories,
    matrix && Array.from(matrix),
    width,
    height,
    faces.length,
    cfg,
  );
  bio.gaze = estimateEyeGaze(lm, { headPitchDeg: bio.pitch, headYawDeg: bio.yaw });

  // `bio.roll` is skewed unless the frame is square. This is the real angle.
  const roll = (faceAxes(bio, width, height).tilt * 180) / Math.PI;

  const anchors = [IDX.noseTip, IDX.chin, IDX.foreheadTop].map((i) => ({ x: lm[i].x * width, y: lm[i].y * height }));
  return { ...none, face: { bio, roll, anchors, light: lightOn(bio) } };
}

/**
 * The live camera's own Face Landmarker. VIDEO mode follows the face from frame to
 * frame, which is faster than searching for it each time, and can't share the
 * instance that checks finished photos (IMAGE mode). Create one when the camera
 * opens and close() it with the camera.
 */
export class LiveFaceTracker {
  private lastAt = 0;

  private constructor(
    private readonly landmarker: FaceLandmarker,
    private readonly canvas: HTMLCanvasElement,
    private readonly ctx: CanvasRenderingContext2D,
  ) {}

  static async load(): Promise<LiveFaceTracker> {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('No 2D canvas in this browser');

    suppressMediapipeConsoleNoise();
    const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
    const landmarker = await FaceLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(WASM_PATH), {
      // CPU on purpose. On a computer the GPU was no faster, and its first frame once took 13 seconds.
      baseOptions: { modelAssetPath: MODEL_PATH, delegate: 'CPU' },
      runningMode: 'VIDEO',
      numFaces: 2, // enough to notice a second person
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
    // The first frame takes several times as long as the rest. Get it over with before anyone is looking.
    landmarker.detectForVideo(canvas, 0);
    return new LiveFaceTracker(landmarker, canvas, ctx);
  }

  /** Blocks until the frame is measured, so two can never overlap. */
  measure(source: HTMLVideoElement | HTMLCanvasElement, cfg: BiometricConfig): LiveMeasurement {
    const isVideo = source instanceof HTMLVideoElement;
    const width = isVideo ? source.videoWidth : source.width;
    const height = isVideo ? source.videoHeight : source.height;

    const scale = Math.min(1, ANALYSE_PX / Math.max(width, height));
    const w = Math.round(width * scale), h = Math.round(height * scale);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx.drawImage(source, 0, 0, w, h);

    // MediaPipe refuses a frame that isn't newer than the one before.
    const at = Math.max(performance.now(), this.lastAt + 1);
    this.lastAt = at;
    const result = this.landmarker.detectForVideo(this.canvas, at);

    return toMeasurement(result, { width, height, at }, cfg, (bio) =>
      measureFaceLight({ data: this.ctx.getImageData(0, 0, w, h).data, width: w, height: h, channels: 4 }, bio),
    );
  }

  close(): void {
    this.landmarker.close();
  }
}
