'use client';

import { useCallback, useEffect, useRef } from 'react';
import type { DocumentTypeId } from '@/types/document';

/**
 * Client side of the FREE flow (which documents use it: isFreeCanadianDocument).
 * Sends the photo to /api/free-process-photo and downloads the JPEG that comes
 * back — no order, no checkout, no editor navigation.
 */

export interface FreeCanadianSubmitInput {
  file: File;
  documentTypeId: DocumentTypeId;
  biometric?: unknown;
  quality?: unknown;
  objects?: unknown;
  objectSharpness?: number | null;
  glasses?: unknown;
}

export type FreeCanadianSubmitResult =
  | { ok: true; jpeg: Blob }
  | {
      ok: false;
      /**
       * `rejected`: this photo can't be used. `limited`: no free photos left today.
       * `failed`: nothing is wrong with the photo, so the same one can be tried again.
       */
      outcome: 'rejected' | 'limited' | 'failed';
      message: string;
    };

export const PHOTO_FILENAME = 'passport-photo.jpeg';

const NO_CONNECTION = "We couldn't reach our server, so your photo was not created. Please check your connection and try again.";
const SERVER_PROBLEM = 'Something went wrong on our side and your photo was not created. Please try again in a few minutes.';

/** POST the photo + client-measured signals to the free route and read its answer. */
export async function requestFreePhoto(input: FreeCanadianSubmitInput, signal?: AbortSignal): Promise<FreeCanadianSubmitResult> {
  const form = new FormData();
  form.append('photo', input.file);
  form.append('documentTypeId', input.documentTypeId);
  if (input.biometric) form.append('biometric', JSON.stringify(input.biometric));
  if (input.quality) form.append('quality', JSON.stringify(input.quality));
  if (input.objects) form.append('objects', JSON.stringify(input.objects));
  if (input.objectSharpness != null) form.append('objectSharpness', String(input.objectSharpness));
  if (input.glasses) form.append('glasses', JSON.stringify(input.glasses));

  try {
    const res = await fetch('/api/free-process-photo', { method: 'POST', body: form, signal });
    if (res.ok && res.headers.get('content-type')?.includes('image/')) {
      return { ok: true, jpeg: await res.blob() };
    }
    // The host answers with plain text when it stops a request itself (too big, too slow).
    const data = (await res.json().catch(() => ({}))) as { errors?: string[]; error?: string };
    return {
      ok: false,
      outcome: res.status === 422 ? 'rejected' : res.status === 429 ? 'limited' : 'failed',
      message: data.errors?.join(' ') || data.error || SERVER_PROBLEM,
    };
  } catch {
    return { ok: false, outcome: 'failed', message: NO_CONNECTION };
  }
}

function triggerDownload(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = PHOTO_FILENAME;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // iPhones ask before saving, and the link has to work until the visitor answers.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function useFreeCanadianFlow() {
  const request = useRef<AbortController | null>(null);

  // Leaving the page cancels the request, so no file turns up on another page.
  useEffect(() => () => request.current?.abort(), []);

  /**
   * Create the photo and download it once as `passport-photo.jpeg`. The JPEG is
   * also returned, so the page can show it and offer it again without another request.
   */
  const generateAndDownload = useCallback(async (input: FreeCanadianSubmitInput): Promise<FreeCanadianSubmitResult> => {
    request.current = new AbortController();
    const result = await requestFreePhoto(input, request.current.signal);
    if (result.ok) triggerDownload(result.jpeg);
    return result;
  }, []);

  return { generateAndDownload };
}
