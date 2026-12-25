'use client';

import { useEffect, useRef, useState } from 'react';
import { GATE_STEP_LABELS, type GateCheck } from '@/lib/face/compliance-gate';

interface Props {
  /** Evaluated prefix of checks (stops at the first failure). */
  checks: GateCheck[];
  /** True once the gate passed and the server is generating the photo. */
  generating: boolean;
  /** Fires once after all rows have been revealed. */
  onResolved: (passed: boolean) => void;
  /** User chose to upload a new image after a failure. */
  onRetry: () => void;
  /** Ordered step labels for this document (defaults to the standard 6). */
  stepLabels?: { key: string; label: string }[];
  /** Free beta wording: warnings are advice, and nothing sounds like official approval. */
  beta?: boolean;
}

const REVEAL_MS = 520;

const BUTTON = 'w-full py-3.5 rounded-xl font-bold text-base transition-colors';
const FIRST_CHOICE = `${BUTTON} bg-brand-600 text-white hover:bg-brand-700`;
const SECOND_CHOICE = `${BUTTON} bg-sky-100 text-sky-700 border border-sky-300 hover:bg-sky-200`;

function Spinner() {
  return <span className="w-5 h-5 border-2 border-brand-600 border-t-transparent rounded-full inline-block animate-spin shrink-0" />;
}
function Tick() {
  return (
    <span className="w-5 h-5 rounded-full bg-green-500 flex items-center justify-center shrink-0">
      <svg aria-hidden="true" className="w-3 h-3 text-white" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
      <span className="sr-only">OK</span>
    </span>
  );
}
function Cross() {
  return (
    <span className="w-5 h-5 rounded-full bg-red-500 flex items-center justify-center shrink-0">
      <svg aria-hidden="true" className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M6 18L18 6M6 6l12 12" /></svg>
      <span className="sr-only">Problem</span>
    </span>
  );
}
function WarnMark() {
  return (
    <span className="w-5 h-5 rounded-full bg-amber-400 flex items-center justify-center shrink-0 text-white text-xs font-bold">
      <span aria-hidden="true">!</span>
      <span className="sr-only">Warning</span>
    </span>
  );
}
function Pending() {
  return <span className="w-5 h-5 rounded-full border-2 border-gray-200 inline-block shrink-0" />;
}

/** Beta heading once every check is shown. It never says that the photo is approved or accepted. */
function betaHeading(passed: boolean, warned: boolean) {
  if (!passed) return { icon: '⚠️', title: "We can't use this photo", text: 'Please fix this and try another photo.' };
  if (warned) return { icon: '⚠️', title: 'Worth fixing first', text: 'Your photo may be refused because of this. You can still continue.' };
  return { icon: '✅', title: 'No problems found', text: 'You can create your photo now.' };
}

function Advice({ title, items }: { title?: string; items: string[] }) {
  return (
    <div className="mt-6 max-w-sm mx-auto p-4 bg-amber-50 border border-amber-200 rounded-xl text-sm text-amber-900">
      {title && <p className="mb-2 font-semibold">{title}</p>}
      <ul className="list-disc space-y-1.5 pl-5">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export default function CompliancePanel({ checks, generating, onResolved, onRetry, stepLabels = GATE_STEP_LABELS, beta = false }: Props) {
  const [revealed, setRevealed] = useState(0);
  const resolvedRef = useRef(false);

  // Reveal one row at a time for the passport-photo.online "live check" feel.
  useEffect(() => {
    if (revealed >= checks.length) return;
    const t = setTimeout(() => setRevealed((n) => n + 1), REVEAL_MS);
    return () => clearTimeout(t);
  }, [revealed, checks.length]);

  const done = revealed >= checks.length;
  const failed = checks.some((c) => c.status === 'FAIL');
  const passed = !failed;
  const failure = checks.find((c) => c.status === 'FAIL');
  const warnings = checks.filter((c) => c.status === 'WARNING');
  const heading = betaHeading(passed, warnings.length > 0);
  const retakeFirst = beta && warnings.length > 0;
  // Two checks can notice the same problem and give the same advice. Say it once.
  const advice = [...new Set(warnings.map((c) => c.message))].filter((message) => message !== failure?.message);

  // On FAILURE we resolve immediately (the parent does nothing on a fail — the
  // failure reason + retry render below). On PASS we intentionally do NOT
  // auto-proceed: the customer clicks "Generate Passport Photo" to start
  // PhotoRoom + generation. That click calls handleGenerate().
  useEffect(() => {
    if (done && failed && !resolvedRef.current) {
      resolvedRef.current = true;
      onResolved(false);
    }
  }, [done, failed, onResolved]);

  const handleGenerate = () => {
    if (resolvedRef.current) return;
    resolvedRef.current = true;
    onResolved(true);
  };

  return (
    <div className="py-6">
      {/* Header */}
      <div className="text-center mb-6" aria-live="polite">
        {!done ? (
          <>
            <div className="text-4xl mb-3 animate-pulse">🔍</div>
            <p className="font-semibold text-gray-800 text-lg">Analyzing your photo…</p>
            <p className="text-sm text-gray-500 mt-1">Checking passport compliance before processing</p>
          </>
        ) : beta ? (
          <>
            <div aria-hidden="true" className="text-4xl mb-3">{heading.icon}</div>
            <p className="font-semibold text-gray-800 text-lg">{heading.title}</p>
            <p className="text-sm text-gray-500 mt-1">{heading.text}</p>
          </>
        ) : passed ? (
          <>
            <div className="text-4xl mb-3">{generating ? '⚡' : '✅'}</div>
            <p className="font-semibold text-gray-800 text-lg">Photo approved</p>
            <p className="text-sm text-gray-400 mt-1">
              {generating ? 'Generating your passport photo…' : 'All checks passed — generate your passport photo below'}
            </p>
          </>
        ) : (
          <>
            <div className="text-4xl mb-3">⚠️</div>
            <p className="font-semibold text-gray-800 text-lg">Photo not accepted</p>
            <p className="text-sm text-gray-400 mt-1">Please fix the issue below and upload a new photo</p>
          </>
        )}
      </div>

      {/* Checklist (all six steps; unreached rows stay pending) */}
      <ul className="max-w-sm mx-auto space-y-3">
        {stepLabels.map(({ key, label }, i) => {
          const check = checks[i];
          const isRevealed = i < revealed && !!check;
          const isAnalyzing = i === revealed && i < checks.length;
          const textTone = isRevealed
            ? check.status === 'FAIL'
              ? 'text-red-700 font-medium'
              : check.status === 'WARNING'
                ? 'text-amber-700'
                : 'text-gray-800'
            : 'text-gray-400';
          return (
            <li key={key} className="flex items-center justify-between gap-3">
              <span className={`text-sm ${textTone}`}>{label}</span>
              {isRevealed ? (
                check.status === 'PASS' ? <Tick /> : check.status === 'WARNING' ? <WarnMark /> : <Cross />
              ) : isAnalyzing ? (
                <Spinner />
              ) : (
                <Pending />
              )}
            </li>
          );
        })}
      </ul>

      {/* Failure reason + retry */}
      {done && failed && failure && (
        <div className="mt-6 max-w-sm mx-auto">
          <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">
            {failure.message}
          </div>
          {beta && advice.length > 0 && <Advice title="Also worth fixing in your next photo:" items={advice} />}
          <button
            onClick={onRetry}
            className="mt-4 w-full bg-brand-600 text-white py-3.5 rounded-xl font-bold text-base hover:bg-brand-700 transition-colors"
          >
            {beta ? 'Try another photo' : 'Upload a new image'}
          </button>
        </div>
      )}

      {/* Non-blocking warnings (e.g. uncertain baby-object detection) */}
      {beta && done && passed && advice.length > 0 && <Advice items={advice} />}
      {!beta && done && passed && warnings.length > 0 && (
        <div className="mt-6 max-w-sm mx-auto p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-700 space-y-1">
          {warnings.map((w) => (
            <p key={w.key}>{w.message}</p>
          ))}
        </div>
      )}

      {/* Passed: explicit "Generate" button — the customer triggers PhotoRoom.
          When there are non-blocking warnings, also offer another image. In the beta
          most photos with a warning are better taken again, so there that comes first. */}
      {done && passed && !generating && (
        <div className="mt-6 max-w-sm mx-auto space-y-3">
          {retakeFirst && <button onClick={onRetry} className={FIRST_CHOICE}>Try another photo</button>}
          <button onClick={handleGenerate} className={retakeFirst ? SECOND_CHOICE : FIRST_CHOICE}>
            {!beta ? 'Generate Passport Photo →' : retakeFirst ? 'Continue anyway →' : 'Create my photo →'}
          </button>
          {!beta && warnings.length > 0 && <button onClick={onRetry} className={SECOND_CHOICE}>Try another image</button>}
          {beta ? (
            // Only the finished cut-out shows whether something is cut off, so the server may still refuse the photo.
            <p className="text-center text-xs text-gray-500">
              We&apos;ll remove the background, size the photo and check that the head and shoulders aren&apos;t cut off.
            </p>
          ) : (
            <p className="text-center text-xs text-gray-400">
              We&apos;ll remove the background and size your photo to spec.
            </p>
          )}
        </div>
      )}

      {/* Generating spinner (after the customer clicks Generate) */}
      {done && passed && generating && (
        <div role="status" className="mt-6 flex flex-col items-center text-center">
          <Spinner />
          {/* Down here, because on a phone the heading is out of sight by now. */}
          {beta && (
            <>
              <p className="mt-3 font-semibold text-gray-800">Creating your photo…</p>
              <p className="mt-1 text-sm text-gray-500">This can take up to a minute. Please keep this page open.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
