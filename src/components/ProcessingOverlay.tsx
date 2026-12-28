'use client';

import { useState, useEffect } from 'react';

const PROCESSING_STEPS = [
  { label: 'Removing background…', pct: 35 },
  { label: 'Analyzing face & compliance…', pct: 70 },
  { label: 'Generating print-ready files…', pct: 95 },
];

/** Shown while the server works on a photo the browser could not measure first. */
export default function ProcessingOverlay() {
  const [stepIndex, setStepIndex] = useState(0);
  const [pct, setPct] = useState(0);

  useEffect(() => {
    // Animate to the current step's percentage
    const target = PROCESSING_STEPS[stepIndex].pct;
    const timer = setInterval(() => {
      setPct((p) => {
        if (p >= target) {
          clearInterval(timer);
          return p;
        }
        return p + 1;
      });
    }, 20);
    return () => clearInterval(timer);
  }, [stepIndex]);

  useEffect(() => {
    if (stepIndex >= PROCESSING_STEPS.length - 1) return;
    const delay = stepIndex === 0 ? 12000 : 18000;
    const t = setTimeout(() => setStepIndex((i) => i + 1), delay);
    return () => clearTimeout(t);
  }, [stepIndex]);

  return (
    <div className="py-8 text-center space-y-6">
      <div className="text-5xl animate-pulse">⚡</div>
      <div>
        <p className="font-semibold text-gray-800 text-lg">{PROCESSING_STEPS[stepIndex].label}</p>
        <p className="text-sm text-gray-400 mt-1">Your photo will be ready in ~45 seconds</p>
      </div>
      {/* Progress bar */}
      <div className="mx-auto max-w-xs">
        <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
          <div
            className="h-full bg-brand-600 rounded-full transition-all duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div className="flex justify-between mt-1.5 text-xs text-gray-400">
          {PROCESSING_STEPS.map((s, i) => (
            <span key={s.label} className={i <= stepIndex ? 'text-brand-600 font-medium' : ''}>
              {s.pct}%
            </span>
          ))}
        </div>
      </div>
      {/* Step checklist */}
      <ul className="text-sm space-y-2 inline-block text-left">
        {PROCESSING_STEPS.map((s, i) => (
          <li key={s.label} className={`flex items-center gap-2 ${i < stepIndex ? 'text-green-600' : i === stepIndex ? 'text-brand-600' : 'text-gray-300'}`}>
            {i < stepIndex ? (
              <svg className="w-4 h-4 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/></svg>
            ) : i === stepIndex ? (
              <span className="w-4 h-4 border-2 border-brand-600 rounded-full shrink-0 inline-block animate-spin border-t-transparent"/>
            ) : (
              <span className="w-4 h-4 border-2 border-gray-200 rounded-full shrink-0 inline-block"/>
            )}
            {s.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
