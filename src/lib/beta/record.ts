import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { sendBetaUploadEmail } from '@/lib/resend';
import { createAdminClient } from '@/lib/supabase/admin';
import type { DocumentTypeId } from '@/types/document';
import type { BetaEvent, BetaEventType } from './events';
import { isTeamVisitor } from './team';
import { recordUsage, visitorCode } from './usage';

/** An event that passed the checks in /api/beta-events. */
export interface CheckedEvent extends BetaEvent {
  documentTypeId: DocumentTypeId;
}

/** Far more than a real visitor needs. Keeps one person from flooding the counts and the team's inbox. */
const MAX_UPLOADS_PER_DAY = 50;

const DUPLICATE = '23505'; // Postgres unique_violation

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Repeats (retries, double clicks) are refused by the database's unique rule, which is success here. */
async function insertEvent(event: CheckedEvent, isTeam: boolean): Promise<void> {
  const { error } = await createAdminClient().from('beta_events').insert({
    upload_id: event.uploadId,
    event_type: event.type,
    document_type: event.documentTypeId,
    is_team: isTeam,
  });
  if (error && error.code !== DUPLICATE) throw new Error(`beta_events insert failed: ${error.message}`);
}

async function isOverUploadCap(headers: Headers): Promise<boolean> {
  try {
    return !(await recordUsage(visitorCode(headers), 'upload', MAX_UPLOADS_PER_DAY));
  } catch (err) {
    // The cap only guards against abuse, so losing it is better than losing the count.
    console.error('[beta] upload cap not checked:', err instanceof Error ? err.message : err);
    return false;
  }
}

export async function recordUpload(event: CheckedEvent, headers: Headers): Promise<void> {
  const isTeam = isTeamVisitor(headers);
  if (!isTeam && (await isOverUploadCap(headers))) {
    console.warn('[beta] upload not counted: this visitor is over the daily cap');
    return;
  }
  await insertEvent(event, isTeam);
}

/** The recorded upload, or null if it was never counted. */
async function findUpload(uploadId: string): Promise<{ is_team: boolean } | null> {
  // Someone who leaves right after choosing a photo sends both events at once,
  // and the second can overtake the first. Look again before giving up.
  for (const delay of [0, 1500]) {
    if (delay) await wait(delay);
    const { data, error } = await createAdminClient()
      .from('beta_events')
      .select('is_team')
      .eq('upload_id', uploadId)
      .eq('event_type', 'uploaded')
      .maybeSingle();
    if (error) throw new Error(`beta_events lookup failed: ${error.message}`);
    if (data) return data;
  }
  return null;
}

/** Records what became of an upload. Returns whether the team should hear about it. */
export async function recordOutcome(event: CheckedEvent): Promise<boolean> {
  const upload = await findUpload(event.uploadId);
  if (!upload) return false;
  await insertEvent(event, upload.is_team);
  return !upload.is_team;
}

/**
 * Emails the team about one outside upload, exactly once. Never throws.
 *
 * The 'team_emailed' row is the permission to send: the unique rule lets only
 * one request insert it, even when two outcomes arrive together. If sending
 * fails, the row is removed so a later repeat of the event can try again.
 */
export async function emailTeam(event: CheckedEvent, at: Date): Promise<void> {
  const claim = { upload_id: event.uploadId, event_type: 'team_emailed' };
  try {
    const supabase = createAdminClient();
    const { error } = await supabase
      .from('beta_events')
      .insert({ ...claim, document_type: event.documentTypeId, is_team: false });
    if (error?.code === DUPLICATE) return;
    if (error) throw new Error(`could not claim it: ${error.message}`);

    try {
      await sendWithOneRetry({
        documentTypeName: DOCUMENT_SPECS[event.documentTypeId].name,
        result: event.type as Exclude<BetaEventType, 'uploaded'>,
        reason: event.reason,
        at,
      });
    } catch (err) {
      const { error: releaseError } = await supabase.from('beta_events').delete().match(claim);
      if (releaseError) console.error('[beta] could not release the email claim:', releaseError.message);
      throw err;
    }
  } catch (err) {
    console.error('[beta] team email not sent for upload', event.uploadId, '-', err instanceof Error ? err.message : err);
  }
}

async function sendWithOneRetry(email: Parameters<typeof sendBetaUploadEmail>[0]): Promise<void> {
  try {
    await sendBetaUploadEmail(email);
  } catch (err) {
    console.warn('[beta] team email failed, trying once more:', err instanceof Error ? err.message : err);
    await wait(1000); // Resend refuses bursts of more than a few a second.
    await sendBetaUploadEmail(email);
  }
}
