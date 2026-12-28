'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import type { DocumentTypeId } from '@/types/document';
import { getBiometricConfig } from '@/lib/face/biometric-config';
import {
  captureDue, INITIAL_COACH, reviewFrame, specForFrame, stepCoach, type CoachView, type Issue, type LiveMeasurement,
} from '@/lib/face/live-coach';
import { LiveFaceTracker } from '@/lib/face/LiveFaceTracker';

/** About 8 looks a second feels live. */
const LOOK_EVERY_MS = 120;
/** Looking blocks the page, so always leave it a moment to react to taps in between. */
const MIN_REST_MS = 45;
/** Advice this late is worse than none: hand over to the button instead. */
const TOO_SLOW_MS = 800;
const GIVE_UP_AFTER = 5;

/** The glasses check is slow and sometimes wrong, so look seldom and believe it only the second time. */
const GLASSES_EVERY_MS = 4000;
/** Once there is a suspicion: to confirm it, and to notice soon when the glasses come off. */
const GLASSES_AGAIN_MS = 800;

/** loading = the guide is on its way · on = guiding · off = it can't run here, so the person captures by hand. */
export type GuideStatus = 'loading' | 'on' | 'off';

/** The full-size picture as the camera sees it, not mirrored. */
export function grabFrame(video: HTMLVideoElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx || !canvas.width) throw new Error('No picture from the camera');
  ctx.drawImage(video, 0, 0);
  return canvas;
}

async function wearsGlasses(picture: HTMLVideoElement | HTMLCanvasElement): Promise<boolean> {
  const { detectGlasses } = await import('@/lib/face/GlassesDetector');
  const bitmap = await createImageBitmap(picture);
  const { detected } = await detectGlasses(bitmap).finally(() => bitmap.close());
  return detected;
}

/** Asks the glasses detector now and then, without holding up the coach. */
function createGlassesWatch() {
  let busy = false;
  let nextAt = 0;
  let suspicion = 0;
  let answered = false;
  return {
    /** Undefined before the first answer, and while a first suspicion waits for the second. */
    get verdict() { return !answered || suspicion === 1 ? undefined : suspicion > 1; },
    async look(video: HTMLVideoElement) {
      if (busy || performance.now() < nextAt) return;
      busy = true;
      // Advice only, so when in doubt say nothing.
      suspicion = (await wearsGlasses(video).catch(() => false)) ? suspicion + 1 : 0;
      answered = true;
      nextAt = performance.now() + (suspicion ? GLASSES_AGAIN_MS : GLASSES_EVERY_MS);
      busy = false;
    },
  };
}

/**
 * Watches the camera and coaches the person in front of it. Starts loading the face
 * model right away, so it is ready by the time the camera is. `onPhoto` gets the very
 * frame that was judged to be good.
 */
export function useLiveCoach({
  videoRef,
  running,
  documentType,
  onPhoto,
}: {
  videoRef: RefObject<HTMLVideoElement>;
  running: boolean;
  documentType?: DocumentTypeId;
  onPhoto: (still: HTMLCanvasElement) => void;
}) {
  const [guide, setGuide] = useState<GuideStatus>('loading');
  const [view, setView] = useState<CoachView | null>(null);
  const tracker = useRef<LiveFaceTracker | null>(null);
  const glassesOn = useRef<boolean | undefined>(false);
  // Babies rarely wear glasses, and a false alarm would cost the one good moment.
  const checkGlasses = !(documentType && getBiometricConfig(DOCUMENT_SPECS[documentType]).infant);

  const takePhoto = useRef(onPhoto);
  useEffect(() => { takePhoto.current = onPhoto; });

  useEffect(() => {
    let closed = false;
    LiveFaceTracker.load().then(
      (loaded) => {
        if (closed) return loaded.close();
        tracker.current = loaded;
        setGuide('on');
        // Have the glasses check load while people read the tips. Later it would freeze
        // the page just when they hold still, and answer after the photo is taken.
        const blank = document.createElement('canvas');
        blank.width = blank.height = 64;
        blank.getContext('2d');
        if (checkGlasses) wearsGlasses(blank).catch(() => {});
      },
      (err) => {
        console.warn('[camera] no live guide, capture by hand:', err);
        if (!closed) setGuide('off');
      },
    );
    return () => {
      closed = true;
      tracker.current?.close();
      tracker.current = null;
    };
  }, [checkGlasses]);

  const measure = useCallback((source: HTMLVideoElement | HTMLCanvasElement, width: number, height: number) => {
    const spec = specForFrame(documentType, width, height);
    const m: LiveMeasurement | undefined = tracker.current?.measure(source, getBiometricConfig(spec));
    return { spec, m: m && { ...m, glasses: glassesOn.current } };
  }, [documentType]);

  useEffect(() => {
    if (!running || guide !== 'on') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let coach = INITIAL_COACH;
    let shown = '';
    let failed = 0;
    let slow = 0;
    const glasses = createGlassesWatch();

    const look = () => {
      const video = videoRef.current;
      const started = performance.now();
      if (video && video.videoWidth && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        try {
          const { videoWidth: width, videoHeight: height } = video;
          const due = captureDue(coach, started, specForFrame(documentType, width, height));
          // The photo is the exact picture that was checked, so a blink can't slip in between.
          const still = due ? grabFrame(video) : null;
          glassesOn.current = checkGlasses ? glasses.verdict : false;
          const { spec, m } = measure(still ?? video, width, height);
          if (!m) return;

          const next = stepCoach(coach, m, spec);
          coach = next.state;
          if (still && next.view.capture) {
            takePhoto.current(still);
            return;
          }
          const key = JSON.stringify(next.view);
          if (key !== shown) setView(next.view);
          shown = key;
          if (checkGlasses && next.view.ticks.position && next.view.ticks.straight) void glasses.look(video);
          failed = 0;
        } catch (err) {
          console.warn('[camera] could not read a frame:', err);
          failed++;
        }
      }
      const took = performance.now() - started;
      slow = took > TOO_SLOW_MS ? slow + 1 : 0;
      if (failed >= GIVE_UP_AFTER || slow >= GIVE_UP_AFTER) return setGuide('off');
      timer = setTimeout(look, Math.max(MIN_REST_MS, LOOK_EVERY_MS - took));
    };

    // Nobody is posing for a hidden tab, and what we knew is out of date afterwards.
    const onVisibility = () => {
      clearTimeout(timer);
      coach = INITIAL_COACH;
      if (!document.hidden) look();
    };
    document.addEventListener('visibilitychange', onVisibility);
    if (!document.hidden) look();

    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      setView(null);
    };
  }, [running, guide, documentType, checkGlasses, measure, videoRef]);

  /** What is off in a photo taken by hand. Null when we can't tell. */
  const review = useCallback((still: HTMLCanvasElement): Issue[] | null => {
    try {
      const { spec, m } = measure(still, still.width, still.height);
      return m ? reviewFrame(m, spec) : null;
    } catch {
      return null;
    }
  }, [measure]);

  return { guide, view, review };
}
