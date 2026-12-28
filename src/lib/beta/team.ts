import crypto from 'crypto';
import { NextRequest, type NextResponse } from 'next/server';
import { isAdminRequest } from '@/lib/admin-auth';

/**
 * Tells the team's own test photos apart from real visitors'.
 *
 * There are no accounts, so opening the private link /team/<key> once puts a
 * signed cookie in that browser. The key and the cookie are both made from
 * REVIEW_LINK_SECRET, each under its own label, so one can't stand in for the
 * other or for a review link. Changing that secret cancels the link and every
 * team cookie.
 */
const COOKIE = 'beta_team';
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

function sign(label: string): string | null {
  const secret = process.env.REVIEW_LINK_SECRET;
  return secret ? crypto.createHmac('sha256', secret).update(label).digest('hex') : null;
}

const signLinkKey = () => sign('beta-team-link');
const signCookie = (expiry: string) => sign(`beta-team-cookie.${expiry}`);

/** Constant-time, so response times don't help anyone guess. No secret means no match. */
function matches(given: string, expected: string | null): boolean {
  if (!expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Path of the private team link, or null while REVIEW_LINK_SECRET is not set. */
export function teamLinkPath(): string | null {
  const key = signLinkKey();
  return key && `/team/${key}`;
}

export function isTeamKey(key: string): boolean {
  return matches(key, signLinkKey());
}

/** Marks the browser that receives this response as the team's for one year. */
export function setTeamCookie(res: NextResponse): void {
  const expiry = String(Date.now() + ONE_YEAR_SECONDS * 1000);
  res.cookies.set(COOKIE, `${expiry}.${signCookie(expiry)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: ONE_YEAR_SECONDS,
    path: '/',
  });
}

function isValidCookie(value: string): boolean {
  const [expiry, signature = ''] = value.split('.');
  return Number(expiry) > Date.now() && matches(signature, signCookie(expiry));
}

/** True for a browser that opened the team link, or is signed in to /admin. */
export function isTeamVisitor(headers: Headers): boolean {
  // Callers may only have headers; a request object is what parses the cookies.
  const req = new NextRequest('http://localhost', { headers });
  return isValidCookie(req.cookies.get(COOKIE)?.value ?? '') || isAdminRequest(req);
}
