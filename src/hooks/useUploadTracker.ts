'use client';

import { useEffect, useState } from 'react';
import type { BetaEventType } from '@/lib/beta/events';
import { newUploadId, trackBetaEvent } from '@/lib/beta/track';

export type UploadOutcome = Exclude<BetaEventType, 'uploaded'>;

export interface UploadTracker {
  /** A photo was chosen: count it, and close the one it replaces. */
  start(documentTypeId: string): void;
  /**
   * The visitor goes on with the same photo, perhaps after it failed or after they
   * left the page and came back. It keeps its id, so it is still one upload.
   */
  resume(): void;
  /** Record how this attempt ended. Ignored if it already has its outcome. */
  finish(outcome: UploadOutcome, reason?: string): void;
}

/**
 * Counts each chosen photo once as `uploaded`, then with one outcome per attempt.
 * The server keeps each outcome once per photo, so a photo that failed twice and
 * then worked is one upload, one failure and one download.
 */
export function createUploadTracker(): UploadTracker {
  let upload: { uploadId: string; documentTypeId: string } | null = null;
  let open = false; // still waiting for an outcome

  const finish = (outcome: UploadOutcome, reason?: string) => {
    if (!upload || !open) return;
    open = false;
    trackBetaEvent({ ...upload, type: outcome, reason });
  };

  const start = (documentTypeId: string) => {
    finish('abandoned');
    upload = { uploadId: newUploadId(), documentTypeId };
    open = true;
    trackBetaEvent({ ...upload, type: 'uploaded' });
  };

  const resume = () => {
    open = true;
  };

  return { start, resume, finish };
}

/** One tracker for as long as the component is on screen. Leaving with a photo open counts as abandoned. */
export function useUploadTracker(): UploadTracker {
  const [tracker] = useState(createUploadTracker);

  useEffect(() => {
    const abandon = () => tracker.finish('abandoned');
    window.addEventListener('pagehide', abandon);
    return () => {
      window.removeEventListener('pagehide', abandon);
      // Clicking a link inside the site removes the component without a pagehide.
      // Safe under StrictMode's extra unmount: no photo is open that early.
      abandon();
    };
  }, [tracker]);

  return tracker;
}
