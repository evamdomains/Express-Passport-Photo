'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import CameraPreview from './CameraPreview';
import CameraStage, { type Tone } from './CameraStage';
import styles from './CameraCapture.module.css';
import { FEATURES } from '@/config/features';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { useCamera } from '@/hooks/useCamera';
import { grabFrame, useLiveCoach } from '@/hooks/useLiveCoach';
import { getBiometricConfig } from '@/lib/face/biometric-config';
import { TICKS, type Issue } from '@/lib/face/live-coach';
import { allGood, instructionFor, speak, STUCK_HINT, TICK_LABELS, type Audience, type Instruction, type Spoken } from '@/lib/face/live-coach-copy';
import type { DocumentTypeId } from '@/types/document';

const icon = (d: string) => (
  <svg aria-hidden="true" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
    <path d={d} />
  </svg>
);
const WINDOW = icon('M4 3h16v18H4zM12 3v18M4 12h16');
const PHONE = icon('M8 2h8a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 5h2');
const DISTANCE = icon('M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4');

const TIPS: Record<Audience, { icon: ReactNode; title: string; text: string }[]> = {
  adult: [
    { icon: WINDOW, title: 'Face a window', text: 'Daylight from the front. No bright light behind you.' },
    { icon: PHONE, title: 'Camera at eye level', text: 'Not from below or above.' },
    { icon: DISTANCE, title: 'At arm’s length, or prop it up', text: 'Your shoulders have to fit in the picture.' },
  ],
  baby: [
    { icon: WINDOW, title: 'Go near a window', text: 'Daylight on your baby’s face, not from behind.' },
    { icon: PHONE, title: 'Lay your baby on a plain white sheet', text: 'Or put the sheet over a car seat.' },
    { icon: DISTANCE, title: 'Camera straight above the face', text: 'Keep your hands and shadow out of the picture.' },
  ],
};

/** Shown while there is no live guide: it is still loading, or can't run in this browser. */
const BY_HAND: Record<Audience, string> = {
  adult: 'Fill the oval and look into the lens',
  baby: 'Get your baby’s face in the oval',
};

/** For the keyboard and screen readers: the button that led here is gone. */
const focusOnMount = (el: HTMLElement | null) => el?.focus();

/** What a screen reader hears: every new instruction, but never more than one every few seconds. */
function useSpoken(text: string, isGood: boolean): string {
  const [spoken, setSpoken] = useState<Spoken | null>(null);
  useEffect(() => {
    const say = () => setSpoken((last) => speak(last, text, performance.now(), isGood));
    // Not at once: what is gone again in a moment only takes the turn of what matters.
    const timer = setInterval(say, 400);
    return () => clearInterval(timer);
  }, [text, isGood]);
  return spoken?.text ?? '';
}

/**
 * Full-screen live camera that coaches the person to a straight, evenly lit, well
 * framed photo and then takes it. Its ONLY output is a standard `File` (Camera →
 * Canvas → Blob → File), identical to a file-picker selection, handed to
 * `onCapture`. Nothing is altered here, and the downstream pipeline doesn't know
 * the photo came from the camera.
 *
 * The guide is a bonus: the Capture button works without it, whatever it says.
 */
export default function CameraCapture({
  onCapture,
  onClose,
  onUpload = onClose,
  documentType,
}: {
  onCapture: (file: File) => void;
  onClose: () => void;
  /** "Upload a photo instead". */
  onUpload?: () => void;
  /** Sets the framing and the limits. Without it, the most demanding document counts. */
  documentType?: DocumentTypeId;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [step, setStep] = useState<'tips' | 'camera' | 'photo'>('tips');
  const [photo, setPhoto] = useState<{ file: File; issues: Issue[] | null } | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);

  const audience: Audience = documentType && getBiometricConfig(DOCUMENT_SPECS[documentType]).infant ? 'baby' : 'adult';
  const camera = useCamera(videoRef, step === 'camera', audience === 'baby' ? 'environment' : 'user');

  const keep = useCallback((still: HTMLCanvasElement, issues: Issue[] | null) => {
    still.toBlob(
      (blob) => {
        if (!blob) return setCaptureError('Could not capture the photo. Please try again.');
        setPhoto({ file: new File([blob], `selfie-${Date.now()}.jpg`, { type: 'image/jpeg' }), issues });
        setStep('photo'); // this also switches the camera off
      },
      'image/jpeg',
      0.95,
    );
  }, []);

  const { guide, view, review } = useLiveCoach({
    videoRef,
    running: step === 'camera' && !!camera.size && !camera.error,
    documentType,
    onPhoto: (still) => keep(still, []),
  });

  const captureNow = () => {
    try {
      const still = grabFrame(videoRef.current!);
      keep(still, review(still));
    } catch {
      setCaptureError('Could not capture the photo. Please try again.');
    }
  };

  // A modal <dialog> keeps the keyboard and screen readers inside, sits above
  // everything else (the chat bubble too) and puts the focus back when it closes.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    const page = document.documentElement.style;
    const { overflow } = page;
    page.overflow = 'hidden';
    return () => {
      page.overflow = overflow;
      dialog.close?.();
    };
  }, []);

  const issue = view?.issue ?? null;
  const good = !!view && !issue;
  const tone: Tone = !view ? 'wait' : issue ? 'fix' : view.count ? 'count' : 'good';
  const instruction: Instruction = captureError
    ? { text: captureError }
    : !camera.size
      ? { text: 'Starting the camera…' }
      : issue
        ? instructionFor(issue, audience)
        : good
          ? { text: allGood(audience) }
          : { text: BY_HAND[audience], hint: guide === 'off' ? 'Then tap Capture.' : 'One moment, the guide is starting…' };
  const hint = view?.stuck ? STUCK_HINT : instruction.hint;
  const spoken = useSpoken(step !== 'camera' || camera.error ? '' : [instruction.text, hint].filter(Boolean).join('. '), good);

  // Before the beta, glasses always blocked the button. Now they are only advice.
  const glassesBlock = !FEATURES.FREE_BETA && issue?.code === 'GLASSES';

  return (
    <dialog
      ref={dialogRef}
      aria-label="Take a live selfie"
      className={styles.dialog}
      data-step={step}
      data-guide={guide}
      data-coach={issue ? [issue.code, issue.toward].filter(Boolean).join(':') : good ? 'GOOD' : ''}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <p className="sr-only" aria-live="polite">{spoken}</p>

      {step === 'tips' && (
        <div className={styles.card}>
          <div>
            <h2 className="text-2xl font-bold text-gray-900">Get ready for your photo</h2>
            <ul className="mt-5 space-y-4">
              {TIPS[audience].map((tip) => (
                <li key={tip.title} className="flex items-start gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">{tip.icon}</span>
                  <span>
                    <span className="block font-semibold text-gray-900">{tip.title}</span>
                    <span className="block text-sm text-gray-600">{tip.text}</span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="my-5 rounded-xl bg-gray-50 p-3 text-sm text-gray-700">
              We tell you what to change, one step at a time. When everything is right, the photo takes itself.
            </p>
          </div>
          <div className="space-y-2">
            <button type="button" autoFocus onClick={() => setStep('camera')} className={styles.primary}>Start camera</button>
            <button type="button" onClick={onUpload} className={styles.secondary}>Upload a photo instead</button>
            <button type="button" onClick={onClose} className={styles.quiet}>Cancel</button>
          </div>
        </div>
      )}

      {step === 'camera' && camera.error && (
        <div className={styles.card}>
          <div role="alert">
            <h2 className="text-2xl font-bold text-gray-900">The camera didn’t start</h2>
            <p className="mb-5 mt-3 text-gray-700">{camera.error}</p>
          </div>
          <div className="space-y-2">
            <button type="button" autoFocus onClick={onUpload} className={styles.primary}>Upload a photo instead</button>
            <button type="button" onClick={camera.retry} className={styles.secondary}>Try the camera again</button>
            <button type="button" onClick={onClose} className={styles.quiet}>Cancel</button>
          </div>
        </div>
      )}

      {step === 'camera' && (
        // Stays in the page behind an error, because the camera needs its <video> to start again.
        <div ref={focusOnMount} role="group" aria-label="Camera" tabIndex={-1} className={styles.live} hidden={!!camera.error}>
          {/* At the top of the screen on purpose: that is where the lens is. */}
          <div className={styles.say}>
            {view?.count && <p className={styles.count} key={view.count}>{view.count}</p>}
            <p className={styles.instruction} data-small={view?.count ? '' : undefined}>{instruction.text}</p>
            {hint && !view?.count && <p className={styles.hint}>{hint}</p>}
          </div>

          <CameraStage videoRef={videoRef} size={camera.size} mirrored={camera.mirrored} documentType={documentType} tone={tone} issue={issue} />

          <div className={styles.controls}>
            <ul className={styles.ticks} aria-label="What is right already">
              {TICKS.map((tick) => {
                const ok = !!view?.ticks[tick];
                return (
                  <li key={tick} data-ok={ok}>
                    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
                      {ok ? <path d="M4.5 10.5l3.5 3.5 7.5-8" /> : <circle cx="10" cy="10" r="6" strokeWidth={2} />}
                    </svg>
                    {TICK_LABELS[tick]}
                    <span className="sr-only">{ok ? ': right' : ': not yet'}</span>
                  </li>
                );
              })}
            </ul>
            {!camera.mirrored && audience === 'adult' && (
              <p className={styles.aloud}>Read the steps out loud. Left and right are theirs, not yours.</p>
            )}
            <div className={styles.buttons}>
              <button type="button" onClick={onClose} className={styles.secondary}>Cancel</button>
              <button type="button" onClick={captureNow} disabled={!camera.size || glassesBlock} className={styles.primary}>
                Capture
              </button>
              {camera.canSwitch && (
                <button type="button" onClick={camera.switchCamera} aria-label="Switch camera" className={styles.iconButton}>
                  <svg aria-hidden="true" className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h5M20 20v-5h-5M4 9a8 8 0 0 1 14-3m2 8a8 8 0 0 1-14 3" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {step === 'photo' && photo && (
        <CameraPreview
          file={photo.file}
          issues={photo.issues}
          audience={audience}
          onRetake={() => {
            setPhoto(null);
            setCaptureError(null);
            setStep('camera');
          }}
          onUse={() => onCapture(photo.file)} // → identical to a file-picker selection
        />
      )}
    </dialog>
  );
}
