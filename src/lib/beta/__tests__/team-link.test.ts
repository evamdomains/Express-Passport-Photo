import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { NextRequest } from 'next/server';
import { GET } from '@/app/team/[key]/route';
import { isTeamVisitor, teamLinkPath } from '@/lib/beta/team';

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

const open = (key: string) =>
  GET(new NextRequest(`https://example.com/team/${key}`), { params: Promise.resolve({ key }) });
const linkKey = () => teamLinkPath()!.replace('/team/', '');
const visitorWith = (cookie: string) => new Headers({ cookie });

beforeEach(() => {
  vi.stubEnv('REVIEW_LINK_SECRET', 'review-secret');
  vi.stubEnv('ADMIN_PASSWORD', 'admin-password');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('private team link', () => {
  it('marks the browser for a year and goes to the homepage', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = await open(linkKey());
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://example.com/');

    const setCookie = res.headers.get('set-cookie')!;
    expect(setCookie).toMatch(/^beta_team=[^;]+; Path=\/; /);
    expect(setCookie).toContain(`Max-Age=${ONE_YEAR_SECONDS}`);
    expect(setCookie).toMatch(/; Secure/);
    expect(setCookie).toMatch(/; HttpOnly/);
    expect(setCookie).toMatch(/; SameSite=lax/i);

    expect(isTeamVisitor(visitorWith(setCookie.split(';')[0]))).toBe(true);
    expect(isTeamVisitor(visitorWith('theme=dark'))).toBe(false);
  });

  it('works on plain http outside production', async () => {
    expect((await open(linkKey())).headers.get('set-cookie')).not.toContain('Secure');
  });

  it('answers 404 to a wrong key and sets nothing', async () => {
    const right = linkKey();
    const almost = `${right.slice(0, -1)}${right.endsWith('0') ? '1' : '0'}`;
    for (const key of ['x', almost, `${right}0`, right.toUpperCase(), '%00', 'é'.repeat(32)]) {
      const res = await open(key);
      expect(res.status, key).toBe(404);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('does not exist while REVIEW_LINK_SECRET is unset', async () => {
    vi.stubEnv('REVIEW_LINK_SECRET', '');
    expect(teamLinkPath()).toBeNull();
    const madeWithoutSecret = crypto.createHmac('sha256', '').update('beta-team-link').digest('hex');
    expect((await open(madeWithoutSecret)).status).toBe(404);
    expect((await open('null')).status).toBe(404);
  });
});

describe('team cookie', () => {
  const teamCookie = async () => (await open(linkKey())).headers.get('set-cookie')!.split(';')[0];

  it('cannot be made up, altered, or swapped for the link key', async () => {
    const [name, value] = (await teamCookie()).split('=');
    const [expiry, signature] = value.split('.');
    const fakes = [
      '1',
      `${Number(expiry) + 1}.${signature}`,
      `${expiry}.${linkKey()}`,
      `${expiry}.`,
      expiry,
      `.${signature}`,
    ];
    for (const fake of fakes) expect(isTeamVisitor(visitorWith(`${name}=${fake}`)), fake).toBe(false);
  });

  it('stops working after a year, or once REVIEW_LINK_SECRET changes', async () => {
    const cookie = await teamCookie();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + (ONE_YEAR_SECONDS - 60) * 1000 });
    expect(isTeamVisitor(visitorWith(cookie))).toBe(true);
    vi.setSystemTime(Date.now() + 120 * 1000);
    expect(isTeamVisitor(visitorWith(cookie))).toBe(false);

    vi.useRealTimers();
    expect(isTeamVisitor(visitorWith(cookie))).toBe(true);
    vi.stubEnv('REVIEW_LINK_SECRET', 'new-secret');
    expect(isTeamVisitor(visitorWith(cookie))).toBe(false);
  });
});

describe('admin session', () => {
  it('also counts as the team, but only with the right password', () => {
    expect(isTeamVisitor(visitorWith('admin_session=admin-password'))).toBe(true);
    expect(isTeamVisitor(visitorWith('admin_session=guess'))).toBe(false);
    vi.stubEnv('ADMIN_PASSWORD', '');
    expect(isTeamVisitor(visitorWith('admin_session='))).toBe(false);
  });
});
