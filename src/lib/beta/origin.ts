/**
 * Whether one of this site's own pages sent the request, or null when the browser
 * doesn't say. Browsers set these headers themselves, so another website can't
 * fake them from a visitor's browser.
 */
export function isSameOrigin(headers: Headers): boolean | null {
  const site = headers.get('sec-fetch-site');
  if (site) return site === 'same-origin';
  // Safari before 16.4 doesn't send Sec-Fetch-Site, but every browser sends Origin on a POST.
  const origin = headers.get('origin');
  if (!origin) return null;
  const host = headers.get('x-forwarded-host') ?? headers.get('host');
  return origin.replace(/^https?:\/\//, '') === host;
}
