'use client';

import { MAX_REASON_LENGTH, type BetaEvent } from './events';

const ENDPOINT = '/api/beta-events';

export function newUploadId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // Safari before 15.4, and any page opened over plain http, has no randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/** Fire and forget: counting must never slow down or break a visitor's photo. */
export function trackBetaEvent({ uploadId, type, documentTypeId, reason }: BetaEvent): void {
  try {
    const body = JSON.stringify({
      uploadId,
      type,
      documentTypeId,
      reason: reason?.trim().slice(0, MAX_REASON_LENGTH) || undefined,
    });
    // Both ways still arrive if the page closes right after. The body is a plain
    // string because older Chrome versions refuse to send JSON in a beacon.
    if (navigator.sendBeacon?.(ENDPOINT, body)) return;
    void fetch(ENDPOINT, { method: 'POST', body, keepalive: true }).catch(() => {});
  } catch {
    // Losing one count is better than showing a visitor an error.
  }
}
