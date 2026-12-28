import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { FakeSupabase } from './fake-supabase';

const { db, sendEmail, afterTasks } = vi.hoisted(() => ({
  db: {} as { current: import('./fake-supabase').FakeSupabase },
  sendEmail: vi.fn(),
  afterTasks: [] as (() => unknown)[],
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => db.current }));
vi.mock('@/lib/resend', () => ({ sendBetaUploadEmail: sendEmail }));
// after() only works inside a real Next.js request, so collect its tasks and run them by hand.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => void afterTasks.push(task),
}));

import { POST } from '@/app/api/beta-events/route';
import { setTeamCookie } from '@/lib/beta/team';

const IP = '203.0.113.7';

const photo = (over: Record<string, unknown> = {}) => ({
  uploadId: crypto.randomUUID(),
  type: 'uploaded',
  documentTypeId: 'us_passport',
  ...over,
});

function post(body: unknown, headers: Record<string, string | undefined> = {}) {
  const all = { host: 'example.com', 'sec-fetch-site': 'same-origin', 'x-real-ip': IP, ...headers };
  return POST(
    new NextRequest('https://example.com/api/beta-events', {
      method: 'POST',
      headers: Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined),
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
}

const runAfterTasks = () => Promise.all(afterTasks.splice(0).map((task) => task()));
const rows = (type: string) => db.current.tables.beta_events.filter((row) => row.event_type === type);

function teamCookie(): string {
  const res = NextResponse.json({});
  setTeamCookie(res);
  return `beta_team=${res.cookies.get('beta_team')!.value}`;
}

beforeEach(() => {
  db.current = new FakeSupabase();
  afterTasks.length = 0;
  sendEmail.mockReset().mockResolvedValue(undefined);
  vi.stubEnv('REVIEW_LINK_SECRET', 'review-secret');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key');
  vi.stubEnv('ADMIN_PASSWORD', 'admin-password');
  // Only setTimeout: the waits in the code pass instantly, everything else is real.
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('counting', () => {
  it('one test photo adds exactly one upload and one download, whatever is retried', async () => {
    const upload = photo();
    const download = { ...upload, type: 'downloaded' };
    const responses = [
      ...(await Promise.all([post(upload), post(upload), post(upload)])),
      ...(await Promise.all([post(download), post(download)])),
      await post(upload),
      await post(download),
    ];
    expect(responses.map((res) => res.status)).toEqual(Array(7).fill(204));
    expect(rows('uploaded')).toHaveLength(1);
    expect(rows('downloaded')).toHaveLength(1);
  });

  it('a photo that fails and then works counts as one upload, one failure and one download', async () => {
    const upload = photo();
    for (const type of ['uploaded', 'failed', 'uploaded', 'downloaded']) await post({ ...upload, type });
    expect(db.current.tables.beta_events.map((row) => row.event_type)).toEqual(['uploaded', 'failed', 'downloaded']);
  });

  it('an outcome that overtakes its upload is still counted', async () => {
    const upload = photo();
    const early = post({ ...upload, type: 'abandoned' });
    await post(upload);
    await vi.advanceTimersByTimeAsync(1500);
    expect((await early).status).toBe(204);
    expect(rows('abandoned')).toHaveLength(1);
    await runAfterTasks();
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('an outcome for an upload that was never counted is ignored', async () => {
    const res = post(photo({ type: 'downloaded' }));
    await vi.advanceTimersByTimeAsync(1500);
    expect((await res).status).toBe(204);
    await runAfterTasks();
    expect(db.current.tables.beta_events).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('counts at most 50 uploads per visitor per day, but not for the team', async () => {
    for (let i = 0; i < 55; i++) await post(photo());
    expect(rows('uploaded')).toHaveLength(50);
    await post(photo(), { 'x-real-ip': '198.51.100.9' });
    expect(rows('uploaded')).toHaveLength(51);
    for (let i = 0; i < 55; i++) await post(photo(), { cookie: teamCookie() });
    expect(rows('uploaded')).toHaveLength(106);
  });

  it('a flood from one visitor cannot fill the database, which the paid orders share', async () => {
    for (let i = 0; i < 80; i++) await post(photo());
    expect(rows('uploaded')).toHaveLength(50);
    expect(db.current.tables.beta_usage).toHaveLength(50);
  });

  it('keeps counting uploads when the cap cannot be checked', async () => {
    db.current.brokenTable = 'beta_usage';
    expect((await post(photo())).status).toBe(204);
    expect(rows('uploaded')).toHaveLength(1);
  });

  it('answers 503 instead of throwing when the database is down', async () => {
    db.current.state = 'down';
    expect((await post(photo())).status).toBe(503);
  });
});

describe('refusing bad requests', () => {
  it.each<[string, unknown]>([
    ['text that is not JSON', 'uploaded'],
    ['null', null],
    ['a list', [photo()]],
    ['an unknown event', photo({ type: 'viewed' })],
    ['the event only the server may write', photo({ type: 'team_emailed' })],
    ['a missing id', photo({ uploadId: undefined })],
    ['an id that is not a UUID', photo({ uploadId: "x' OR 1=1" })],
    ['an unknown document', photo({ documentTypeId: 'library_card' })],
    ['a document named after an object property', photo({ documentTypeId: 'constructor' })],
    ['a reason that is not text', photo({ type: 'rejected', reason: { text: 'x' } })],
    ['a very long reason', photo({ type: 'rejected', reason: 'x'.repeat(301) })],
    ['a huge body with no declared length', photo({ extra: 'x'.repeat(5000) })],
  ])('%s', async (_name, body) => {
    expect((await post(body)).status).toBe(400);
    expect(db.current.tables).toEqual(new FakeSupabase().tables);
  });

  it('a body that says it is too large', async () => {
    expect((await post(photo(), { 'content-length': '5000' })).status).toBe(413);
  });

  it.each([
    ['another website', { 'sec-fetch-site': 'cross-site' }],
    ['another subdomain', { 'sec-fetch-site': 'same-site' }],
    ['another website, older browser', { 'sec-fetch-site': undefined, origin: 'https://evil.example' }],
    ['a sandboxed page, older browser', { 'sec-fetch-site': undefined, origin: 'null' }],
    ['a script that sends neither header', { 'sec-fetch-site': undefined }],
  ])('requests from %s', async (_name, headers) => {
    expect((await post(photo(), headers)).status).toBe(403);
    expect(db.current.tables.beta_events).toHaveLength(0);
  });

  it('but accepts this site in an older browser that only sends Origin', async () => {
    expect((await post(photo(), { 'sec-fetch-site': undefined, origin: 'https://example.com' })).status).toBe(204);
    expect(rows('uploaded')).toHaveLength(1);
  });
});

describe('team email', () => {
  it('goes out once per outside upload, only after the response', async () => {
    const upload = photo({ documentTypeId: 'canadian_pr_card' });
    await post(upload);
    expect(afterTasks).toHaveLength(0); // nothing to say until it has an outcome
    await post({ ...upload, type: 'rejected', reason: '  Both eyes must be open.  ' });
    expect(sendEmail).not.toHaveBeenCalled();

    await runAfterTasks();
    await post({ ...upload, type: 'rejected' });
    await post({ ...upload, type: 'downloaded' });
    await runAfterTasks();
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith({
      documentTypeName: 'Canadian PR Card',
      result: 'rejected',
      reason: 'Both eyes must be open.',
      at: expect.any(Date),
    });
  });

  it('two outcomes at the same moment still send exactly one', async () => {
    const upload = photo();
    await post(upload);
    await Promise.all([post({ ...upload, type: 'failed' }), post({ ...upload, type: 'abandoned' })]);
    expect(afterTasks).toHaveLength(2);
    await runAfterTasks();
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(rows('team_emailed')).toHaveLength(1);
  });

  it.each([
    ['a browser that opened the team link', teamCookie],
    ['a signed-in admin', () => 'admin_session=admin-password'],
  ])('never goes out for %s, and the photo is marked as the team’s', async (_name, cookie) => {
    const upload = photo();
    await post(upload, { cookie: cookie() });
    // Decided at upload: losing the cookie half-way must not turn a test into a visitor.
    await post({ ...upload, type: 'downloaded' });
    await runAfterTasks();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(db.current.tables.beta_events.map((row) => row.is_team)).toEqual([true, true]);
  });

  it('is tried twice, and a second failure frees it for a later attempt', async () => {
    const upload = photo();
    await post(upload);
    sendEmail.mockRejectedValue(new Error('Resend: Too many requests'));
    const res = await post({ ...upload, type: 'downloaded' });
    const tasks = runAfterTasks();
    await vi.advanceTimersByTimeAsync(1000);
    await tasks;
    expect(res.status).toBe(204);
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(rows('team_emailed')).toHaveLength(0);
    expect(rows('downloaded')).toHaveLength(1);

    sendEmail.mockReset().mockResolvedValue(undefined);
    await post({ ...upload, type: 'downloaded' });
    await runAfterTasks();
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(rows('team_emailed')).toHaveLength(1);
    expect(rows('downloaded')).toHaveLength(1);
  });

  it('one failure followed by success sends once and keeps the claim', async () => {
    const upload = photo();
    await post(upload);
    sendEmail.mockRejectedValueOnce(new Error('timeout'));
    await post({ ...upload, type: 'downloaded' });
    const tasks = runAfterTasks();
    await vi.advanceTimersByTimeAsync(1000);
    await tasks;
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(rows('team_emailed')).toHaveLength(1);
  });

  it('is not sent when the claim cannot be recorded', async () => {
    const upload = photo();
    await post(upload);
    await post({ ...upload, type: 'downloaded' });
    db.current.state = 'down';
    await runAfterTasks();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('privacy', () => {
  it('stores no address, reason or browser details', async () => {
    const upload = photo();
    const headers = { 'user-agent': 'Mozilla/5.0 (Janes iPhone)', referer: 'https://example.com/upload?name=jane' };
    await post({ ...upload, name: 'Jane', email: 'jane@example.com' }, headers);
    await post({ ...upload, type: 'rejected', reason: 'Glasses detected' }, headers);
    await runAfterTasks();

    for (const row of db.current.tables.beta_events) {
      expect(Object.keys(row).sort()).toEqual(['created_at', 'document_type', 'event_type', 'id', 'is_team', 'upload_id']);
    }
    for (const row of db.current.tables.beta_usage) {
      expect(Object.keys(row).sort()).toEqual(['created_at', 'id', 'kind', 'visitor_key']);
    }
    const stored = JSON.stringify(db.current.tables).toLowerCase();
    for (const secret of [IP, 'jane', 'glasses', 'mozilla', 'upload?']) expect(stored).not.toContain(secret);
    expect(JSON.stringify(sendEmail.mock.calls)).not.toContain(IP);
  });
});
