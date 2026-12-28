/** What the browser may report about one chosen photo. Shared by both sides. */
export const BETA_EVENT_TYPES = ['uploaded', 'rejected', 'failed', 'downloaded', 'abandoned'] as const;

export type BetaEventType = (typeof BETA_EVENT_TYPES)[number];

/** Longest reason the server accepts. The browser helper shortens to this. */
export const MAX_REASON_LENGTH = 300;

export interface BetaEvent {
  /** Random id for one chosen photo. Repeats of the same event are counted once. */
  uploadId: string;
  type: BetaEventType;
  documentTypeId: string;
  /** Why a photo was rejected or failed. Goes in the team email, never stored. */
  reason?: string;
}
