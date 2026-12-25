/**
 * Stand-in for Resend, plus the inbox page that shows what it was given.
 *
 * Emails are written to `<dataDir>/emails/<id>/` and never leave this Mac:
 *   email.json   everything except the attachments
 *   0, 1, ...    attachment bytes. Numbered, so a sender's filename is never a path.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { html, json } from './http.mjs';
import { renderBody, renderList, renderPage } from './inbox-page.mjs';

/** Ids become folder names, so anything that isn't exactly a UUID is refused. */
const EMAIL_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** `a@b` or `Name <a@b>`, the two forms Resend accepts. */
const ADDRESS = /^(?:[^<>]*<[^\s@<>]+@[^\s@<>]+>|[^\s@<>]+@[^\s@<>]+)$/;

const TYPES_BY_EXTENSION = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf',
};
/** Types a browser can show without running any code from the file. */
const PREVIEWABLE = new Set(Object.values(TYPES_BY_EXTENSION));

const PRIVATE_HEADERS = {
  'cache-control': 'no-store',
  'cross-origin-resource-policy': 'same-origin',
  // Not `no-referrer`: that makes browsers send `Origin: null` on the Clear form.
  'referrer-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
};

const asList = (value) => [value ?? []].flat();

function resendError(statusCode, name, message) {
  return json({ statusCode, name, message }, statusCode);
}

/** Returns the error response Resend would give, or null when the email is fine. */
function validate(email) {
  const missing = (field) => resendError(422, 'missing_required_field', `Missing ${field} field.`);
  if (!asList(email.from).length || !email.from) return missing('`from`');
  if (!asList(email.to).filter(Boolean).length) return missing('`to`');
  if (typeof email.subject !== 'string' || !email.subject) return missing('`subject`');
  if (!email.html && !email.text) return missing('`html` or `text`');

  for (const field of ['from', 'to', 'cc', 'bcc', 'reply_to']) {
    if (asList(email[field]).every((address) => ADDRESS.test(address))) continue;
    return resendError(
      422,
      'validation_error',
      `Invalid \`${field}\` field. The email address needs to follow the \`email@example.com\` or \`Name <email@example.com>\` format.`,
    );
  }
  // Resend would download `path` attachments; this server never goes online.
  const hasContent = ({ content } = {}) => typeof content === 'string' || content?.type === 'Buffer';
  if (!asList(email.attachments).every((attachment) => hasContent(attachment ?? {}))) {
    return resendError(422, 'invalid_attachment', 'Attachments need `content`. The local inbox cannot fetch them by `path`.');
  }
  return null;
}

/** Keep only the last path segment and drop characters that could mislead or break a header. */
function safeFilename(name, index) {
  const cleaned = String(name ?? '')
    .toWellFormed()
    .split(/[/\\]/)
    .pop()
    .replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, '')
    .replace(/^[.\s]+/, '')
    .slice(-120)
    .toWellFormed();
  return cleaned || `attachment-${index + 1}`;
}

function contentType(attachment, filename) {
  const declared = String(attachment.content_type ?? '').split(';')[0].trim().toLowerCase();
  const type = declared || TYPES_BY_EXTENSION[filename.split('.').pop().toLowerCase()];
  return PREVIEWABLE.has(type) ? type : 'application/octet-stream';
}

function contentDisposition(kind, filename) {
  const ascii = filename.replace(/[^\x20-\x7e]|[%\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function createResendService({ dataDir, log = console }) {
  const root = path.join(dataDir, 'emails');
  let lastTime = 0;

  async function store(email) {
    const id = randomUUID();
    const folder = path.join(root, id);
    await mkdir(folder, { recursive: true, mode: 0o700 });

    const attachments = [];
    for (const [index, attachment] of asList(email.attachments).entries()) {
      // Base64 text, or a Buffer that JSON.stringify turned into { type, data }.
      const { content } = attachment;
      const bytes = typeof content === 'string' ? Buffer.from(content, 'base64') : Buffer.from(content);
      await writeFile(path.join(folder, String(index)), bytes, { mode: 0o600 });
      const filename = safeFilename(attachment.filename, index);
      const type = contentType(attachment, filename);
      attachments.push({ filename, type, size: bytes.length, previewable: PREVIEWABLE.has(type) });
    }

    // Two emails can arrive in the same millisecond; keep their order anyway.
    lastTime = Math.max(Date.now(), lastTime + 1);
    const record = {
      id,
      createdAt: new Date(lastTime).toISOString(),
      from: email.from,
      to: asList(email.to),
      cc: asList(email.cc),
      bcc: asList(email.bcc),
      replyTo: asList(email.reply_to),
      subject: email.subject,
      html: email.html,
      text: email.text,
      attachments,
    };
    // Written last: a folder without email.json is still arriving, so it isn't listed.
    await writeFile(path.join(folder, 'email.json'), JSON.stringify(record, null, 2), { mode: 0o600 });
    return record;
  }

  async function load(id) {
    if (!EMAIL_ID.test(id)) return null;
    try {
      return JSON.parse(await readFile(path.join(root, id, 'email.json'), 'utf8'));
    } catch {
      return null; // Cleared, or still being written.
    }
  }

  async function storedIds() {
    const names = await readdir(root).catch((err) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    return names.filter((name) => EMAIL_ID.test(name));
  }

  async function list() {
    const emails = await Promise.all((await storedIds()).map(load));
    return emails.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** The Resend API. */
  async function handleApi(request, route) {
    if (route !== 'emails') {
      return resendError(404, 'not_found', `/${route} is not available locally. Only POST /emails is.`);
    }
    if (request.method !== 'POST') {
      return resendError(405, 'method_not_allowed', `${request.method} /emails is not available locally. Only POST is.`);
    }
    // Requiring this header also stops other websites from posting fake mail here.
    if (!/^Bearer \S/.test(request.headers.get('authorization') ?? '')) {
      return resendError(401, 'missing_api_key', 'Missing API Key');
    }

    const email = await request.json().catch(() => null);
    if (!email || typeof email !== 'object') {
      return resendError(400, 'validation_error', 'The request body must be a JSON object.');
    }
    const problem = validate(email);
    if (problem) return problem;

    const { id, subject } = await store(email);
    log.info?.(`[inbox] New email ${JSON.stringify(subject)}: ${new URL(request.url).origin}/inbox/${id}`);
    return json({ id });
  }

  /** The inbox page and the pieces it loads. */
  async function handleInbox(request, url, [id = '', part, index]) {
    if (request.method === 'POST' && id === 'clear' && !part) return clear(request);
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });

    if (!id) return page({ emails: await list() });
    if (id === 'list' && !part) {
      return html(renderList(await list(), url.searchParams.get('open')), 200, PRIVATE_HEADERS);
    }

    const email = await load(id);
    if (!email) return page({ emails: await list(), missing: true }, 404);
    if (!part) return page({ emails: await list(), email });
    if (part === 'body') return body(email);
    if (part === 'attachments') return attachment(email, index, url.searchParams.has('download'));
    return new Response('Not found', { status: 404 });
  }

  function page(view, status = 200) {
    const nonce = randomBytes(16).toString('base64');
    return html(renderPage({ ...view, nonce }), status, {
      ...PRIVATE_HEADERS,
      'content-security-policy':
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self'; ` +
        `connect-src 'self'; frame-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    });
  }

  function body(email) {
    return html(renderBody(email), 200, {
      ...PRIVATE_HEADERS,
      // Repeats the iframe's sandbox, so opening this address directly is just as
      // safe. Images may only come from this Mac: nothing is fetched from the web.
      'content-security-policy':
        `sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline'; ` +
        `img-src http://127.0.0.1:* http://localhost:* data:; frame-ancestors 'self'`,
    });
  }

  async function attachment(email, index, download) {
    // Looked up in the stored list, so only this email's own numbers can match.
    const details = /^\d{1,3}$/.test(index ?? '') ? email.attachments[Number(index)] : undefined;
    if (!details) return new Response('No such attachment', { status: 404 });
    const kind = details.previewable && !download ? 'inline' : 'attachment';
    return new Response(await readFile(path.join(root, email.id, String(Number(index)))), {
      headers: {
        ...PRIVATE_HEADERS,
        'content-type': details.type,
        'content-disposition': contentDisposition(kind, details.filename),
      },
    });
  }

  async function clear(request) {
    // Compared with the Host header, which the server has already checked is this
    // Mac. Any website can submit a form here; only the inbox page may clear it.
    if (request.headers.get('origin') !== `http://${request.headers.get('host')}`) {
      return new Response('Only the inbox page can clear the inbox.', { status: 403 });
    }
    for (const id of await storedIds()) await rm(path.join(root, id), { recursive: true, force: true });
    return new Response(null, { status: 303, headers: { location: '/inbox' } });
  }

  return {
    name: 'resend',
    match: (pathname) => /^\/(resend|inbox)(\/|$)/.test(pathname),
    handle(request, url) {
      const [, area, ...rest] = url.pathname.split('/');
      return area === 'resend' ? handleApi(request, rest.join('/')) : handleInbox(request, url, rest);
    },
  };
}
