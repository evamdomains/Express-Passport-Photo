'use client';

import { useCallback, useEffect, useState, type RefObject } from 'react';

export type FacingMode = 'user' | 'environment';

const friendlyError = (err: unknown): string => {
  switch (err instanceof Error ? err.name : '') {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera access was denied. Please allow camera access in your browser settings, or upload a photo instead.';
    case 'NotSupportedError':
      return 'This browser can’t use the camera here. Open this page in Chrome or Safari, or upload a photo instead.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera detected. Please upload a photo instead.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Your camera is in use by another app. Close it and try again, or upload a photo instead.';
    default:
      return 'Could not start the camera. Please try again, or upload a photo instead.';
  }
};

const stop = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop());
const cameraId = (stream: MediaStream) => stream.getVideoTracks()[0]?.getSettings().deviceId;
const listCameras = async () => (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');

/** 4:3 is the whole sensor of a phone camera. 16:9 would cut off the sides, where the shoulders are. */
const QUALITY = { width: { ideal: 1920 }, height: { ideal: 1440 }, aspectRatio: { ideal: 4 / 3 } } satisfies MediaTrackConstraints;

/** `notThis` is the camera to switch away from. */
async function openCamera(facingMode: FacingMode, notThis?: string): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('No camera support'), { name: 'NotSupportedError' });
  const open = (video: MediaTrackConstraints) => navigator.mediaDevices.getUserMedia({ video, audio: false });

  const stream = await open({ facingMode, ...QUALITY }).catch((err: unknown) => {
    // Some webcams fail on a size they don't have instead of picking the nearest one.
    if (err instanceof Error && /NotAllowed|Security|NotFound/.test(err.name)) throw err;
    return open({ facingMode });
  });

  // Two webcams on a computer: neither faces "the back", so we got the same one again.
  if (notThis && cameraId(stream) === notThis) {
    const ids = (await listCameras()).map((d) => d.deviceId);
    const next = ids[(ids.indexOf(notThis) + 1) % ids.length];
    if (next && next !== notThis) {
      stop(stream);
      return open({ deviceId: { exact: next }, ...QUALITY });
    }
  }
  return stream;
}

/**
 * Runs the camera in `videoRef` while `active`, and always switches it off again.
 */
export function useCamera(videoRef: RefObject<HTMLVideoElement>, active: boolean, first: FacingMode) {
  const [request, setRequest] = useState<{ facing: FacingMode; notThis?: string }>({ facing: first });
  const [error, setError] = useState<string | null>(null);
  /** Size of the real picture, known once the camera runs. Changes when a phone is turned. */
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  /** People expect a mirror when they look at themselves. Only the preview is flipped, never the photo. */
  const [mirrored, setMirrored] = useState(first === 'user');
  const [canSwitch, setCanSwitch] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!active || !video) return;
    let wanted = true;
    let stream: MediaStream | null = null;
    let wakeLock: WakeLockSentinel | undefined;
    setError(null);
    setSize(null);

    const onSize = () => {
      if (video.videoWidth) setSize({ width: video.videoWidth, height: video.videoHeight });
    };
    video.addEventListener('loadedmetadata', onSize);
    video.addEventListener('resize', onSize);
    // The browser may pause the picture while another app is open. Without this it would stay
    // frozen, and the live guide would judge that old picture.
    const onVisibility = () => {
      if (!document.hidden) video.play().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisibility);

    (async () => {
      try {
        const opened = await openCamera(request.facing, request.notThis);
        // Closed while the browser was still asking for permission: without this the
        // camera would stay on with nothing on the screen.
        if (!wanted) return stop(opened);
        stream = opened;

        const [track] = stream.getVideoTracks();
        track.addEventListener('ended', () => {
          if (wanted) setError('Your camera stopped. Please try again, or upload a photo instead.');
        });
        setMirrored(track.getSettings().facingMode !== 'environment');
        video.srcObject = stream;
        await video.play().catch(() => {});
      } catch (err) {
        console.error('[camera] could not start', err);
        if (wanted) setError(friendlyError(err));
        return;
      }

      // Nice to have, so failures don't matter: a "Switch camera" button, and a screen
      // that stays on for someone who propped up the phone and stepped back.
      const cameras = await listCameras().catch(() => []);
      if (wanted) setCanSwitch(cameras.length > 1);
      const lock = await navigator.wakeLock?.request('screen').catch(() => undefined);
      if (wanted) wakeLock = lock;
      else void lock?.release();
    })();

    return () => {
      wanted = false;
      stop(stream);
      void wakeLock?.release();
      video.removeEventListener('loadedmetadata', onSize);
      video.removeEventListener('resize', onSize);
      document.removeEventListener('visibilitychange', onVisibility);
      video.srcObject = null;
    };
  }, [active, request, videoRef]);

  const switchCamera = useCallback(() => {
    const current = videoRef.current?.srcObject;
    const notThis = current instanceof MediaStream ? cameraId(current) : undefined;
    setRequest(({ facing }) => ({ facing: facing === 'user' ? 'environment' : 'user', notThis }));
  }, [videoRef]);

  const retry = useCallback(() => setRequest(({ facing }) => ({ facing })), []);

  return { error, size, mirrored, canSwitch, switchCamera, retry };
}
