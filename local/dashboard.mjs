/** The start page of the local services server: what is running, and where. */
import { escapeHtml, html } from './services/http.mjs';

export function createDashboardService({ siteUrl, services, adminPasswordHint }) {
  const rows = services
    .map(
      (s) => `<tr><th scope="row">${escapeHtml(s.label)}</th>
        <td>${s.isLocal ? 'On this Mac' : `Real ${escapeHtml(s.provider)}, using your key`}</td></tr>`,
    )
    .join('');

  const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Express Passport Photo: local services</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem; }
  h1 { font-size: 1.4rem; }
  h2 { font-size: 1rem; margin-top: 2rem; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; font-weight: 400; padding: .5rem 0; border-bottom: 1px solid color-mix(in srgb, currentColor 18%, transparent); }
  li { margin: .35rem 0; }
</style>
<h1>Express Passport Photo is running on this Mac</h1>
<ul>
  <li><a href="${escapeHtml(siteUrl)}">Website</a></li>
  <li><a href="/inbox">Inbox</a>: every email the site sends lands here</li>
  <li><a href="${escapeHtml(siteUrl)}/admin">Admin</a>: ${escapeHtml(adminPasswordHint)}</li>
</ul>
<h2>Services</h2>
<table>${rows}</table>
</html>`;

  return {
    name: 'dashboard',
    match: (pathname, method) => pathname === '/' && (method === 'GET' || method === 'HEAD'),
    handle: () => html(page),
  };
}
