/** HTML for the local inbox: emails on the left, the open one on the right. */
import { escapeHtml } from './http.mjs';

const POLL_MS = 3000;

const CSS = `
  :root {
    color-scheme: light dark;
    --bg: #f4f6f8; --panel: #fff; --text: #141a22; --muted: #5a6573; --line: #dfe4ea;
    --accent: #1d4ed8; --selected: #e8effd;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f1318; --panel: #171c23; --text: #e8ebef; --muted: #9da7b4; --line: #2b323c;
      --accent: #8ab0ff; --selected: #202c44;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; height: 100dvh; display: flex; flex-direction: column;
    background: var(--bg); color: var(--text); font: 15px/1.45 system-ui, sans-serif;
  }
  a { color: var(--accent); }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  header {
    display: flex; align-items: center; gap: 12px; padding: 12px 20px;
    background: var(--panel); border-bottom: 1px solid var(--line);
  }
  header h1 { margin: 0; font-size: 17px; }
  header h1 a { color: inherit; text-decoration: none; }
  header p { margin: 0; flex: 1; color: var(--muted); font-size: 13px; }
  button {
    font: inherit; font-size: 13px; padding: 7px 12px; white-space: nowrap; cursor: pointer;
    color: var(--text); background: var(--panel); border: 1px solid var(--line); border-radius: 7px;
  }
  button:hover { border-color: var(--muted); }
  main { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(260px, 340px) 1fr; }
  #list { overflow-y: auto; background: var(--panel); border-right: 1px solid var(--line); }
  #list ul { list-style: none; margin: 0; padding: 0; }
  #list a {
    display: grid; grid-template-columns: 1fr auto; gap: 2px 10px; padding: 12px 20px;
    color: inherit; text-decoration: none; border-bottom: 1px solid var(--line);
  }
  #list a:hover { background: var(--bg); }
  #list a[aria-current] { background: var(--selected); }
  #list .to { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--muted); }
  #list time, #list .files { font-size: 12px; color: var(--muted); white-space: nowrap; }
  #list .subject { grid-column: 1 / -1; font-weight: 600; overflow-wrap: anywhere; }
  .count { margin: 0; padding: 10px 20px; font-size: 12px; color: var(--muted); border-bottom: 1px solid var(--line); }
  .empty { max-width: 440px; margin: 0 auto; padding: 64px 24px; text-align: center; }
  .empty h2 { margin: 0 0 8px; font-size: 18px; }
  .empty p { margin: 0; color: var(--muted); }
  #reader { min-width: 0; overflow-y: auto; display: flex; flex-direction: column; }
  .placeholder { margin: auto; padding: 24px; color: var(--muted); }
  .back { display: none; }
  .details { padding: 18px 24px; border-bottom: 1px solid var(--line); }
  .details h2 { margin: 0 0 10px; font-size: 19px; overflow-wrap: anywhere; }
  dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 3px 12px; font-size: 13px; }
  dt { color: var(--muted); }
  dd { margin: 0; overflow-wrap: anywhere; }
  .attachments { list-style: none; margin: 14px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 10px; }
  .attachments li {
    display: flex; align-items: center; gap: 10px; max-width: 100%; padding: 8px 12px 8px 8px; font-size: 13px;
    background: var(--panel); border: 1px solid var(--line); border-radius: 8px;
  }
  .attachments img, .attachments .kind { width: 48px; height: 48px; flex: none; border-radius: 5px; background: var(--bg); }
  .attachments img { object-fit: contain; display: block; }
  .attachments .kind { display: grid; place-items: center; font-size: 11px; font-weight: 700; color: var(--muted); }
  .attachments .name { overflow-wrap: anywhere; font-weight: 600; }
  .attachments .size { color: var(--muted); font-weight: 400; }
  .attachments .actions { display: flex; gap: 12px; }
  iframe { flex: 1 0 420px; width: 100%; border: 0; background: #fff; }

  /* Nothing to read yet: let the empty message use the whole window. */
  body:has(.empty) header form { visibility: hidden; }
  body:not(.reading) main:has(.empty) { display: block; }
  body:not(.reading) main:has(.empty) #list { height: 100%; border: 0; background: none; }
  body:not(.reading) main:has(.empty) #reader { display: none; }

  /* Narrow window: show the list or the email, not both. */
  @media (max-width: 720px) {
    main { display: block; overflow-y: auto; }
    #list { border-right: 0; }
    body.reading #list, body:not(.reading) #reader { display: none; }
    #reader { min-height: 100%; }
    header { padding: 10px 16px; }
    #list a, .count { padding-left: 16px; padding-right: 16px; }
    .back { display: block; padding: 12px 16px 0; }
    .details { padding: 12px 16px 16px; }
  }
`;

// Only the list is replaced, so the open email keeps its place while mail arrives.
const POLL_SCRIPT = `
  const list = document.getElementById('list');
  let shown = null;
  async function refresh() {
    if (document.hidden) return;
    const response = await fetch('/inbox/list?open=' + document.body.dataset.open).catch(() => null);
    if (!response || !response.ok) return; // Server restarting: try again next time.
    const latest = await response.text();
    if (latest === shown) return;
    shown = latest;
    const focused = list.contains(document.activeElement) && document.activeElement.getAttribute('href');
    list.innerHTML = latest;
    if (focused) list.querySelector('a[href="' + focused + '"]')?.focus({ preventScroll: true });
  }
  setInterval(refresh, ${POLL_MS});
  document.addEventListener('visibilitychange', refresh);
  document.querySelector('header form').addEventListener('submit', (event) => {
    if (!confirm('Delete every email and attachment in this local inbox? This cannot be undone.')) event.preventDefault();
  });
`;

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function fileSize(bytes) {
  if (bytes < 1024) return plural(bytes, 'byte');
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Formatted here rather than in the browser: both are the same Mac, same clock. */
function timeTag(iso, options) {
  return `<time datetime="${escapeHtml(iso)}">${escapeHtml(new Date(iso).toLocaleString('en-US', options))}</time>`;
}

function listTime(iso) {
  const isToday = new Date(iso).toDateString() === new Date().toDateString();
  return timeTag(iso, { ...(!isToday && { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' });
}

/** The list alone. The page polls for this, so it must hold no per-request values. */
export function renderList(emails, openId) {
  if (!emails.length) {
    return `<div class="empty">
      <h2>No emails yet</h2>
      <p>When the website sends an email, such as an order confirmation or a review request,
      it appears here within a few seconds.</p>
    </div>`;
  }
  const items = emails.map(
    (email) => `<li><a href="/inbox/${escapeHtml(email.id)}"${email.id === openId ? ' aria-current="page"' : ''}>
      <span class="to">To ${escapeHtml(email.to.join(', '))}</span>
      ${listTime(email.createdAt)}
      <span class="subject">${escapeHtml(email.subject)}</span>
      ${email.attachments.length ? `<span class="files">${plural(email.attachments.length, 'attachment')}</span>` : ''}
    </a></li>`,
  );
  return `<p class="count">${plural(emails.length, 'email')}, newest first</p><ul>${items.join('')}</ul>`;
}

function renderAttachment(email, file, index) {
  const href = `/inbox/${escapeHtml(email.id)}/attachments/${index}`;
  const kind = file.filename.includes('.') ? file.filename.split('.').pop().slice(0, 4).toUpperCase() : 'FILE';
  const thumbnail = file.type.startsWith('image/')
    ? `<img src="${href}" alt="Preview of ${escapeHtml(file.filename)}">`
    : `<span class="kind" aria-hidden="true">${escapeHtml(kind)}</span>`;
  return `<li>
    ${thumbnail}
    <div>
      <div class="name">${escapeHtml(file.filename)} <span class="size">${fileSize(file.size)}</span></div>
      <div class="actions">
        ${file.previewable ? `<a href="${href}" target="_blank" rel="noopener">Open</a>` : ''}
        <a href="${href}?download">Download</a>
      </div>
    </div>
  </li>`;
}

function renderEmail(email) {
  const rows = [
    ['From', email.from],
    ['To', email.to.join(', ')],
    ['Cc', email.cc.join(', ')],
    ['Bcc', email.bcc.join(', ')],
    ['Reply to', email.replyTo.join(', ')],
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`);

  return `<div class="details">
      <h2>${escapeHtml(email.subject)}</h2>
      <dl>${rows.join('')}<dt>Date</dt><dd>${timeTag(email.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</dd></dl>
      ${
        email.attachments.length
          ? `<ul class="attachments">${email.attachments.map((file, i) => renderAttachment(email, file, i)).join('')}</ul>`
          : ''
      }
    </div>
    <iframe title="Email message" src="/inbox/${escapeHtml(email.id)}/body"
      sandbox="allow-popups allow-popups-to-escape-sandbox"></iframe>`;
}

/** The whole page. `email` is the open one; `missing` means its address no longer exists. */
export function renderPage({ emails, email, missing = false, nonce }) {
  const reader = email
    ? renderEmail(email)
    : `<p class="placeholder">${missing ? 'That email is no longer in the inbox.' : 'Choose an email to read it.'}</p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${email ? `${escapeHtml(email.subject)} | ` : ''}Local inbox</title>
<style>${CSS}</style>
</head>
<body class="${email || missing ? 'reading' : ''}" data-open="${escapeHtml(email?.id ?? '')}">
<header>
  <h1><a href="/inbox">Local inbox</a></h1>
  <p>Emails stay on this Mac. None were really sent.</p>
  <form method="post" action="/inbox/clear"><button>Clear inbox</button></form>
</header>
<main>
  <nav id="list" aria-label="Emails">${renderList(emails, email?.id)}</nav>
  <section id="reader" aria-label="Email"><a class="back" href="/inbox">Back to all emails</a>${reader}</section>
</main>
<script nonce="${nonce}">${POLL_SCRIPT}</script>
</body>
</html>`;
}

/**
 * The email itself, for the sandboxed iframe. The sender's HTML goes in as is:
 * the sandbox is what stops scripts. `<base>` makes links open in a new tab.
 */
export function renderBody(email) {
  const content = email.html || `<pre style="white-space:pre-wrap;font:inherit;margin:24px">${escapeHtml(email.text)}</pre>`;
  return `<!doctype html><meta charset="utf-8"><base target="_blank">
<style>:root{color-scheme:light}body{margin:0;background:#fff;color:#111;font-family:system-ui,sans-serif}</style>
${content}`;
}
