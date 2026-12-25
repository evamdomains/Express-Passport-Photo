import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { FakeSupabase } from './fake-supabase';

const { db, afterTasks } = vi.hoisted(() => ({
  db: {} as { current: import('./fake-supabase').FakeSupabase },
  afterTasks: [] as (() => unknown)[],
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => db.current }));
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => void afterTasks.push(task),
}));

import { GET } from '@/app/api/cron/cleanup/route';

const cleanUp = (secret: string) =>
  GET(new NextRequest('https://example.com/api/cron/cleanup', { headers: { authorization: `Bearer ${secret}` } }));
const HOUR = 60 * 60 * 1000;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const addUsage = (hours: number) =>
  db.current.tables.beta_usage.push({ visitor_key: `${hours}h`, created_at: hoursAgo(hours) });
const addOrder = (id: string, hours: number) =>
  db.current.tables.orders.push({ id, status: 'paid', photo_original_url: 'https://example.com/a.jpg', updated_at: hoursAgo(hours) });

beforeEach(() => {
  db.current = new FakeSupabase();
  afterTasks.length = 0;
  vi.stubEnv('CRON_SECRET', 'cron-secret');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('daily cleanup', () => {
  it('deletes usage rows older than 2 days and keeps the counts', async () => {
    [0, 47, 49, 500].forEach(addUsage);
    db.current.tables.beta_events.push({ event_type: 'uploaded', created_at: '2020-01-01T00:00:00.000Z' });
    expect((await cleanUp('cron-secret')).status).toBe(200);
    await Promise.all(afterTasks.map((task) => task()));
    expect(db.current.tables.beta_usage.map((row) => row.visitor_key)).toEqual(['0h', '47h']);
    expect(db.current.tables.beta_events).toHaveLength(1);
  });

  // The code can go live before the migration has been run.
  it.each([
    ['the beta tables do not exist yet', () => (db.current.state = 'missing')],
    ['the beta tables are not open to the site', () => (db.current.state = 'closed')],
    ['deleting usage rows fails', () => (db.current.brokenTable = 'beta_usage')],
  ])('still deletes expired photos when %s', async (_problem, cause) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    addOrder('expired', 49);
    addOrder('recent', 47);
    cause();

    const res = await cleanUp('cron-secret');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });
    expect(db.current.removedFiles).toContain('orders/expired/original.jpg');
    expect(db.current.removedFiles.filter((file) => file.includes('recent'))).toEqual([]);
    expect(db.current.tables.orders.map((order) => order.photo_original_url)).toEqual([null, 'https://example.com/a.jpg']);

    await expect(Promise.all(afterTasks.map((task) => task()))).resolves.toBeDefined();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('beta_usage'), expect.any(String));
  });

  it('does nothing for callers without the secret', async () => {
    expect((await cleanUp('guess')).status).toBe(401);
    expect(afterTasks).toHaveLength(0);
  });
});
