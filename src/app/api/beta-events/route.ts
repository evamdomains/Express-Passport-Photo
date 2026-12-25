import { after, NextRequest, NextResponse } from 'next/server';
import { DOCUMENT_SPECS } from '@/constants/document-specs';
import { BETA_EVENT_TYPES, MAX_REASON_LENGTH } from '@/lib/beta/events';
import { isSameOrigin } from '@/lib/beta/origin';
import { emailTeam, recordOutcome, recordUpload, type CheckedEvent } from '@/lib/beta/record';

export const dynamic = 'force-dynamic';
export const maxDuration = 15;

const MAX_BODY_CHARS = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Counts what happens to each photo in the free beta. The browser reports it
 * with trackBetaEvent and ignores the answer.
 *
 * Stored: the upload's random id, what happened, the document type and whether
 * it was the team. The reason only goes into the team's email. No photo and
 * nothing about the visitor.
 */
export async function POST(req: NextRequest) {
  if (!isSameOrigin(req.headers)) { // only this site's own pages may report
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  }
  if (Number(req.headers.get('content-length')) > MAX_BODY_CHARS) {
    return NextResponse.json({ error: 'Too large' }, { status: 413 });
  }

  const event = parseEvent(await req.text());
  if (!event) {
    return NextResponse.json({ error: 'Invalid event' }, { status: 400 });
  }

  try {
    if (event.type === 'uploaded') {
      await recordUpload(event, req.headers);
    } else if (await recordOutcome(event)) {
      const at = new Date();
      after(() => emailTeam(event, at));
    }
  } catch (err) {
    console.error('[beta-events]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Not recorded' }, { status: 503 });
  }

  // Repeats and events for unknown uploads get the same answer: nothing for the browser to do.
  return new NextResponse(null, { status: 204 });
}

function parseEvent(text: string): CheckedEvent | null {
  if (text.length > MAX_BODY_CHARS) return null; // sent without a content-length
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof body !== 'object' || body === null) return null;

  const { uploadId, type, documentTypeId, reason } = body as Partial<Record<keyof CheckedEvent, unknown>>;
  const isValid =
    typeof uploadId === 'string' &&
    UUID.test(uploadId) &&
    (BETA_EVENT_TYPES as readonly unknown[]).includes(type) &&
    typeof documentTypeId === 'string' &&
    Object.hasOwn(DOCUMENT_SPECS, documentTypeId) &&
    (reason === undefined || (typeof reason === 'string' && reason.length <= MAX_REASON_LENGTH));
  if (!isValid) return null;

  return {
    uploadId: uploadId.toLowerCase(),
    type: type as CheckedEvent['type'],
    documentTypeId: documentTypeId as CheckedEvent['documentTypeId'],
    reason: reason?.trim() || undefined,
  };
}
