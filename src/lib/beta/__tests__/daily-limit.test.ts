import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextResponse } from 'next/server';
import { FakeSupabase } from './fake-supabase';

const { db } = vi.hoisted(() => ({ db: {} as { current: import('./fake-supabase').FakeSupabase } }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => db.current }));

import { takeDailyPhoto } from '@/lib/beta/daily-limit';
import { setTeamCookie } from '@/lib/beta/team';
import { visitorCode } from '@/lib/beta/usage';

// A new address per test, because the fallback count lives as long as the server does.
let lastAddress = 0;
const newVisitor = (extra: Record<string, string> = {}) =>
  new Headers({ 'x-real-ip': `198.51.100.${++lastAddress}`, ...extra });

async function take(headers: Headers, times: number): Promise<boolean[]> {
  const results: boolean[] = [];
  for (let i = 0; i < times; i++) results.push((await takeDailyPhoto(headers)).allowed);
  return results;
}
const allowed = (results: boolean[]) => results.filter(Boolean).length;

beforeEach(() => {
  db.current = new FakeSupabase();
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key');
  vi.stubEnv('REVIEW_LINK_SECRET', 'review-secret');
  vi.stubEnv('ADMIN_PASSWORD', 'admin-password');
  vi.stubEnv('BETA_DAILY_PHOTO_LIMIT', '');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-01T12:00:00Z') });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('daily photo limit', () => {
  it('allows 10 photos a day, then says when to come back', async () => {
    const visitor = newVisitor();
    expect(await take(visitor, 10)).toEqual(Array(10).fill(true));

    vi.setSystemTime(new Date('2026-05-01T20:30:00Z'));
    expect(await takeDailyPhoto(visitor)).toEqual({
      allowed: false,
      message: "You've reached today's limit of 10 free photos. Please try again in about 4 hours.",
    });
    expect((await takeDailyPhoto(newVisitor())).allowed).toBe(true);
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each([
    ['3', 3],
    [' 25 ', 25],
    ['0', 0],
    ['', 10],
    ['ten', 10],
    ['-5', 10],
    ['2.5', 10],
  ])('BETA_DAILY_PHOTO_LIMIT=%j allows %i', async (setting, limit) => {
    vi.stubEnv('BETA_DAILY_PHOTO_LIMIT', setting);
    expect(allowed(await take(newVisitor(), limit + 2))).toBe(limit);
  });

  it('30 requests at the same moment still get exactly 10 photos', async () => {
    const visitor = newVisitor();
    const results = await Promise.all(Array.from({ length: 30 }, () => takeDailyPhoto(visitor)));
    expect(allowed(results.map((result) => result.allowed))).toBe(10);
    expect((await takeDailyPhoto(visitor)).allowed).toBe(false);
  });

  it('keeps no record of refused photos, and still refuses when removing one fails', async () => {
    const visitor = newVisitor();
    expect(allowed(await take(visitor, 25))).toBe(10);
    expect(db.current.tables.beta_usage).toHaveLength(10);

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    db.current.failDeletes = true;
    expect(allowed(await take(visitor, 3))).toBe(0);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('starts again at midnight UTC', async () => {
    const visitor = newVisitor();
    vi.setSystemTime(new Date('2026-05-01T23:59:59Z'));
    expect(allowed(await take(visitor, 12))).toBe(10);
    vi.setSystemTime(new Date('2026-05-02T00:00:00Z'));
    expect(allowed(await take(visitor, 12))).toBe(10);
  });

  it('never applies to the team, and records nothing for them', async () => {
    const res = NextResponse.json({});
    setTeamCookie(res);
    const team = newVisitor({ cookie: `theme=dark; beta_team=${res.cookies.get('beta_team')!.value}` });
    const admin = newVisitor({ cookie: 'admin_session=admin-password' });
    const forged = newVisitor({ cookie: `beta_team=9999999999999.${'0'.repeat(64)}` });
    expect(allowed(await take(team, 30))).toBe(30);
    expect(allowed(await take(admin, 30))).toBe(30);
    expect(db.current.tables.beta_usage).toHaveLength(0);
    expect(allowed(await take(forged, 30))).toBe(10);
  });

  it.each(['down', 'missing'] as const)('with the database %s, visitors get through but not without limit', async (state) => {
    db.current.state = state;
    const visitor = newVisitor();
    expect(allowed(await take(visitor, 15))).toBe(10);
    expect((await takeDailyPhoto(newVisitor())).allowed).toBe(true);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('DAILY PHOTO LIMIT IS NOT WORKING'),
      expect.any(String),
      expect.any(Error),
    );

    vi.setSystemTime(new Date('2026-05-02T00:00:00Z'));
    expect((await takeDailyPhoto(visitor)).allowed).toBe(true);
  });

  it('a database that never answers holds a photo up for 3 seconds at most', async () => {
    db.current.state = 'hanging';
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
    expect(allowed(await take(newVisitor(), 12))).toBe(10);
    expect(timeout).toHaveBeenCalledWith(3000);
  });

  it('works without any Supabase settings, as on a machine with no keys', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', undefined);
    vi.spyOn(db.current, 'from').mockImplementation(() => {
      throw new Error('supabaseKey is required.');
    });
    expect(allowed(await take(newVisitor(), 12))).toBe(10);
  });
});

describe('visitor code', () => {
  const code = (headers: Record<string, string>) => visitorCode(new Headers(headers));

  it('never contains the address, and nothing stored does either', async () => {
    const address = '203.0.113.77';
    expect(code({ 'x-real-ip': address })).toMatch(/^[0-9a-f]{64}$/);
    await takeDailyPhoto(new Headers({ 'x-real-ip': address, 'user-agent': 'Safari' }));
    const [row] = db.current.tables.beta_usage;
    expect(Object.keys(row).sort()).toEqual(['created_at', 'id', 'kind', 'visitor_key']);
    expect(JSON.stringify(row)).not.toContain(address);
    expect(row.visitor_key).toBe(code({ 'x-real-ip': address }));
  });

  it('cannot be linked to another day or recreated without the server key', () => {
    const headers = { 'x-real-ip': '203.0.113.77' };
    const today = code(headers);
    vi.setSystemTime(new Date('2026-05-02T12:00:00Z'));
    expect(code(headers)).not.toBe(today);
    vi.setSystemTime(new Date('2026-05-01T12:00:00Z'));
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'another-key');
    expect(code(headers)).not.toBe(today);
  });

  it('uses the address Vercel saw, however it is passed on', () => {
    const visitor = code({ 'x-real-ip': '203.0.113.5' });
    expect(code({ 'x-forwarded-for': '203.0.113.5, 10.0.0.1' })).toBe(visitor);
    expect(code({ 'x-real-ip': '203.0.113.5', 'x-forwarded-for': '10.0.0.1' })).toBe(visitor);
    expect(code({ 'x-real-ip': '203.0.113.6' })).not.toBe(visitor);
  });
});
