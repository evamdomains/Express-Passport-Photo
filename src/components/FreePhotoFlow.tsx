'use client';

import { useEffect, useRef, useState } from 'react';
import BetaDisclaimer from './BetaDisclaimer';
import CompliancePanel from './CompliancePanel';
import FinishedPhoto from './FinishedPhoto';
import PhotoPicker from './PhotoPicker';
import ProcessingOverlay from './ProcessingOverlay';
import { FEATURES, freeFlowBlockingChecks } from '@/config/features';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { useFreeCanadianFlow, type FreeCanadianSubmitResult } from '@/hooks/useFreeCanadianFlow';
import { useObjectUrl } from '@/hooks/useObjectUrl';
import { useUploadTracker } from '@/hooks/useUploadTracker';
import { buildGateChecks, gateStepLabels, type GateCheck } from '@/lib/face/compliance-gate';
import { measurePhoto } from '@/lib/face/measure-photo';
import { cannotOpenMessage, normalizePhoto } from '@/lib/normalize-photo';
import type { DocumentTypeId } from '@/types/document';

const MAX_BYTES = 10 * 1024 * 1024;

/**
 * Stop waiting for the check after this long, so a stalled download can't leave a
 * visitor on "Analyzing…" forever. A first visit loads about 45 MB of models, and a
 * slow phone connection needs its time for that.
 */
const MEASURE_LIMIT_MS = 3 * 60_000;

const CANT_MEASURE =
  "We couldn't check your face in this browser. Please check your connection and try again, or open this page in an up-to-date Chrome, Safari, Edge or Firefox.";

/** Why the visitor is not getting a photo right now. `unusable` files never became an upload. */
interface Problem {
  kind: 'unusable' | Extract<FreeCanadianSubmitResult, { ok: false }>['outcome'];
  message: string;
}

/**
 * FREE flow, from choosing a photo to the finished JPEG: pick → check in the
 * browser → create on the server → download. No order, payment, email or human
 * review. PhotoUploadFlow gives each document type its own instance, so changing
 * the document starts over with a clean slate.
 */
export default function FreePhotoFlow({ documentTypeId, onBack }: { documentTypeId: DocumentTypeId; onBack: () => void }) {
  const spec = DOCUMENT_SPECS[documentTypeId];

  // idle = choosing a photo · gate = compliance panel · generating = server overlay
  // when there was nothing to show in the panel · free-done = finished photo
  const [phase, setPhase] = useState<'idle' | 'gate' | 'generating' | 'free-done'>('idle');
  const [preparing, setPreparing] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [checks, setChecks] = useState<GateCheck[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [finished, setFinished] = useState<Blob | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const measured = useRef<Awaited<ReturnType<typeof measurePhoto>>>(null);

  const preview = useObjectUrl(file);
  const tracker = useUploadTracker();
  const { generateAndDownload } = useFreeCanadianFlow();

  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = true;
    return () => { onScreen.current = false; };
  }, []);

  // Start each new screen at its top. The button that led to it was often far down
  // the page, which would leave the new heading hidden behind the menu, and the
  // keyboard and screen reader on a button that is gone. A problem is shown further
  // down, so go there instead.
  const top = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const screen = phase === 'idle' && file ? 'chosen' : phase;
  const shownScreen = useRef(screen);
  useEffect(() => {
    if (shownScreen.current !== screen) {
      shownScreen.current = screen;
      top.current?.focus({ preventScroll: true });
      if (!problem) top.current?.scrollIntoView({ block: 'start' });
    }
    if (problem) alert.current?.scrollIntoView({ block: 'center' });
  }, [screen, problem]);

  const choosePhoto = async (picked: File) => {
    // Some browsers don't know the type of a HEIC file, so an empty one is allowed through.
    if (picked.type && !picked.type.startsWith('image/')) {
      setProblem({ kind: 'unusable', message: 'Please choose a JPEG, PNG, WEBP, or HEIC photo.' });
      return;
    }
    if (picked.size > MAX_BYTES) {
      setProblem({ kind: 'unusable', message: 'Photo must be under 10 MB.' });
      return;
    }

    setProblem(null);
    setPreparing(true);
    const photo = await normalizePhoto(picked).catch(() => null);
    if (!onScreen.current) return;
    setPreparing(false);
    if (!photo) {
      setProblem({ kind: 'unusable', message: cannotOpenMessage(picked) });
      return;
    }
    setFile(photo);
    tracker.start(documentTypeId);
  };

  const startOver = () => {
    tracker.finish('abandoned'); // ignored when this photo already has its outcome
    setPhase('idle');
    setFile(null);
    setChecks(null);
    setFinished(null);
    setProblem(null);
  };

  const showProblem = (next: Problem) => {
    tracker.finish(next.kind === 'rejected' ? 'rejected' : 'failed', next.message);
    setProblem(next);
    setPhase('idle');
    setChecks(null);
  };

  const createPhoto = async () => {
    if (!file) return;
    tracker.resume();
    setCreating(true);
    const result = await generateAndDownload({
      file,
      documentTypeId,
      biometric: measured.current?.bio,
      ...measured.current?.extras,
    });
    setCreating(false);
    if (!result.ok) {
      showProblem({ kind: result.outcome, message: result.message });
      return;
    }
    tracker.finish('downloaded');
    setFinished(result.jpeg);
    setPhase('free-done');
  };

  // Check the photo in the browser BEFORE anything is sent to the server.
  const processPhoto = async () => {
    if (!file) return;
    tracker.resume();
    setProblem(null);
    setChecks(null);
    setPhase('gate');

    const timeUp = new Promise<null>((resolve) => setTimeout(resolve, MEASURE_LIMIT_MS, null));
    measured.current = await Promise.race([measurePhoto(file, documentTypeId), timeUp]).catch(() => null);
    if (!measured.current) {
      if (FEATURES.FREE_BETA) {
        showProblem({ kind: 'failed', message: CANT_MEASURE });
        return;
      }
      // Without the beta the server still accepts a photo it has no measurements for.
      setPhase('generating');
      await createPhoto();
      return;
    }

    const { bio, extras } = measured.current;
    const gate = buildGateChecks(bio, spec, extras, freeFlowBlockingChecks());
    const failure = gate.checks.find((c) => c.status === 'FAIL');
    if (failure) tracker.finish('rejected', `${failure.label}: ${failure.message}`);
    setChecks(gate.checks);
  };

  // Only a failure on our side is worth another try with the same photo.
  const canProcess = !!file && (!problem || problem.kind === 'failed');

  return (
    <div ref={top} tabIndex={-1} className="scroll-mt-28 focus:outline-none">
      {phase === 'gate' && !checks && (
        <div role="status" className="py-10 text-center">
          <div aria-hidden="true" className="text-4xl mb-3 animate-pulse">🔍</div>
          <p className="font-semibold text-gray-800 text-lg">Analyzing your photo…</p>
          <p className="text-sm text-gray-500 mt-1">This can take a little longer the first time.</p>
        </div>
      )}
      {phase === 'gate' && checks && (
        <CompliancePanel
          beta={FEATURES.FREE_BETA}
          checks={checks}
          stepLabels={gateStepLabels(spec)}
          generating={creating}
          onResolved={(passed) => { if (passed) createPhoto(); }}
          onRetry={startOver}
        />
      )}

      {phase === 'generating' && <ProcessingOverlay />}

      {phase === 'free-done' && finished && <FinishedPhoto photo={finished} spec={spec} onCreateAnother={startOver} />}

      {phase === 'idle' && (
        <div className="space-y-4">
          <button type="button" onClick={onBack} className="text-sm text-brand-600 hover:underline block">
            ← Back
          </button>

          {/* To be read before choosing a photo. Once there is one, the notice goes below the
              button, so on a phone the button stays in view next to the chosen photo. */}
          {!file && <BetaDisclaimer documentTypeId={documentTypeId} />}

          <div aria-live="polite">
            {preparing && (
              <div className="border-2 border-dashed border-gray-300 rounded-2xl p-8 text-center">
                <span aria-hidden="true" className="w-8 h-8 mx-auto mb-3 border-4 border-brand-600 border-t-transparent rounded-full inline-block animate-spin" />
                <p className="text-sm text-gray-500">Opening your photo…</p>
              </div>
            )}
            {file && preview && (
              <div className="border-2 border-dashed border-gray-300 rounded-2xl p-8 text-center space-y-4">
                {/* A fixed height, so the button below doesn't jump away once the photo has loaded. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={preview} alt="The photo you chose" className="h-52 mx-auto rounded-lg object-contain" />
                <p className="text-sm text-gray-500 truncate max-w-xs mx-auto">{file.name}</p>
                <button type="button" onClick={startOver} className="text-sm text-brand-600 hover:underline">
                  Use a different photo
                </button>
              </div>
            )}
          </div>
          {!preparing && !file && <PhotoPicker onSelect={choosePhoto} documentType={documentTypeId} />}

          {problem && (
            <div ref={alert} role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl">
              {problem.kind === 'rejected' && <p className="mb-1 text-red-800 text-sm font-bold">We can&apos;t use this photo</p>}
              <p className="text-red-700 text-sm font-medium">{problem.message}</p>
              {problem.kind === 'rejected' && (
                <button type="button" onClick={startOver} className="mt-3 text-sm bg-red-600 text-white px-4 py-2 rounded-lg hover:bg-red-700 transition-colors">
                  Try another photo
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            disabled={!canProcess}
            onClick={processPhoto}
            className="w-full bg-brand-600 disabled:bg-gray-200 disabled:text-gray-500 text-white py-4 rounded-xl font-bold text-base transition-colors hover:bg-brand-700"
          >
            {problem?.kind === 'failed' ? 'Try again →' : 'Process My Photo →'}
          </button>

          {file && <BetaDisclaimer documentTypeId={documentTypeId} />}

          <ul className="space-y-1.5 text-sm text-gray-500">
            {['Look directly at the camera with a neutral expression', 'Good lighting — no shadows on your face', 'No glasses, hats, or heavy filters', 'Any background works — we replace it'].map((t) => (
              <li key={t} className="flex items-start gap-2">
                <svg aria-hidden="true" className="w-4 h-4 text-green-500 mt-0.5 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
                {t}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
