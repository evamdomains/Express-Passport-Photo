import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { listen } from '../services/http.mjs';
import { createResendService } from '../services/resend.mjs';

const quiet = { info() {}, error() {} };
let dataDir, server, resend;

before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'local-resend-'));
  server = await listen([createResendService({ dataDir, log: quiet })], { log: quiet });
  // The package reads this once, when it is imported.
  process.env.RESEND_BASE_URL = `${server.url}/resend`;
  const { Resend } = await import('resend');
  resend = new Resend('re_local_test');
});

after(async () => {
  await server.close();
  await rm(dataDir, { recursive: true, force: true });
});

beforeEach(() => rm(path.join(dataDir, 'emails'), { recursive: true, force: true }));

const basic = { from: 'Express <noreply@example.com>', to: 'ana@example.com', subject: 'Hello', html: '<p>Hi</p>' };

async function send(overrides) {
  const { data, error } = await resend.emails.send({ ...basic, ...overrides });
  assert.equal(error, null);
  return data.id;
}

const get = (pathname, options) => fetch(server.url + pathname, { redirect: 'manual', ...options });
const getText = async (pathname) => (await get(pathname)).text();

/** Raw request, because fetch tidies up `..` before sending it. */
function rawRequest(method, rawPath, headers = {}) {
  return new Promise((resolve, reject) => {
    http
      .request({ host: '127.0.0.1', port: server.port, method, path: rawPath, headers }, (res) => {
        res.resume().on('end', () => resolve(res.statusCode));
      })
      .on('error', reject)
      .end();
  });
}

test('attachments come back byte for byte, with the right type', async () => {
  const jpeg = randomBytes(300_000);
  const pdf = randomBytes(5_000);
  const id = await send({
    attachments: [
      { filename: 'passport-photo.jpg', content: jpeg.toString('base64'), contentType: 'image/jpeg' },
      { filename: 'order.pdf', content: pdf.toString('base64') }, // No type, like the admin email.
      { filename: 'raw.bin', content: pdf }, // A Buffer, which the SDK sends as JSON.
    ],
  });

  const first = await get(`/inbox/${id}/attachments/0`);
  assert.equal(first.headers.get('content-type'), 'image/jpeg');
  assert.match(first.headers.get('content-disposition'), /^inline; filename="passport-photo.jpg"/);
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), jpeg);

  const second = await get(`/inbox/${id}/attachments/1?download`);
  assert.equal(second.headers.get('content-type'), 'application/pdf');
  assert.match(second.headers.get('content-disposition'), /^attachment; filename="order.pdf"/);
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), pdf);

  const third = await get(`/inbox/${id}/attachments/2`);
  assert.match(third.headers.get('content-disposition'), /^attachment/);
  assert.deepEqual(Buffer.from(await third.arrayBuffer()), pdf);

  assert.match(await getText('/inbox'), /3 attachments/);
});

test('emails and photos are readable by this user only', async () => {
  const id = await send({ attachments: [{ filename: 'a.jpg', content: 'aGk=' }] });
  const mode = async (...parts) => (await stat(path.join(dataDir, 'emails', ...parts))).mode & 0o777;
  assert.equal(await mode(), 0o700);
  assert.equal(await mode(id), 0o700);
  assert.equal(await mode(id, 'email.json'), 0o600);
  assert.equal(await mode(id, '0'), 0o600);
});

test('bad emails and unknown endpoints get errors the SDK understands', async () => {
  for (const field of ['from', 'to', 'subject']) {
    const { data, error } = await resend.emails.send({ ...basic, [field]: undefined });
    assert.equal(data, null);
    assert.deepEqual(error, { statusCode: 422, name: 'missing_required_field', message: `Missing \`${field}\` field.` });
  }
  assert.equal((await resend.emails.send({ ...basic, html: undefined })).error.name, 'missing_required_field');
  assert.equal((await resend.emails.send({ ...basic, to: 'not an address' })).error.name, 'validation_error');
  assert.equal(
    (await resend.emails.send({ ...basic, attachments: [{ filename: 'a', path: 'https://example.com/a' }] })).error.name,
    'invalid_attachment',
  );
  assert.equal((await resend.domains.list()).error.name, 'not_found');
  assert.equal((await get('/resend/emails')).status, 405);
  assert.equal((await get('/resend/emails', { method: 'POST', body: '{}' })).status, 401);
  assert.match(await getText('/inbox'), /No emails yet/);
});

test('everything outside the message is escaped, and the message cannot run scripts', async () => {
  const attack = '"><script>alert(1)</script>';
  const id = await send({
    subject: attack,
    from: `${attack.replace(/[<>]/g, '')} <x@example.com>`,
    replyTo: `"<b>"@example.com`.replace(/[<>]/g, ''),
    html: `<p>Body</p>${attack}`,
    attachments: [{ filename: '<img src=x onerror=alert(1)>.png', content: 'aGk=' }],
  });

  for (const pathname of ['/inbox', '/inbox/list', `/inbox/${id}`]) {
    const text = await getText(pathname);
    assert.ok(!text.includes('<script>alert'), pathname);
    assert.ok(!text.includes('<img src=x'), pathname);
    assert.ok(text.includes('&lt;script&gt;alert(1)'), pathname);
  }

  const page = await getText(`/inbox/${id}`);
  assert.match(page, /sandbox="allow-popups allow-popups-to-escape-sandbox"/);

  const body = await get(`/inbox/${id}/body`);
  assert.match(body.headers.get('content-security-policy'), /^sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'/);
  assert.match(await body.text(), /<base target="_blank">[^]*<p>Body<\/p>/);

  const plain = await send({ html: undefined, text: '<b>plain</b>' });
  assert.match(await getText(`/inbox/${plain}/body`), /&lt;b&gt;plain/);
});

test('the inbox lists newest first and marks the open email', async () => {
  const older = await send({ subject: 'Older', to: ['a@example.com', 'b@example.com'] });
  const newer = await send({ subject: 'Newer' });
  const list = await getText(`/inbox/list?open=${older}`);
  assert.ok(list.indexOf(newer) < list.indexOf(older));
  assert.match(list, /To a@example\.com, b@example\.com/);
  assert.ok(list.includes(`href="/inbox/${older}" aria-current="page"`));
});

test('only the inbox page itself can clear the inbox', async () => {
  const id = await send({ attachments: [{ filename: 'a.jpg', content: 'aGk=' }] });
  const { host } = new URL(server.url);

  const refused = [undefined, 'null', 'https://evil.example', 'http://localhost:3000', `https://${host}`];
  for (const origin of refused) {
    const status = await rawRequest('POST', '/inbox/clear', origin && { origin });
    assert.equal(status, 403, `Origin ${origin}`);
  }
  // A path like this makes the parsed URL claim to be evil.example.
  assert.notEqual(await rawRequest('POST', '//evil.example/inbox/clear', { origin: 'http://evil.example' }), 303);
  assert.equal((await get('/inbox/clear')).status, 404);
  assert.equal((await get(`/inbox/${id}`)).status, 200);

  const cleared = await get('/inbox/clear', { method: 'POST', headers: { origin: server.url } });
  assert.equal(cleared.status, 303);
  assert.equal(cleared.headers.get('location'), '/inbox');
  assert.deepEqual(await readdir(path.join(dataDir, 'emails')), []);
});

test('ids and filenames cannot reach other files', async () => {
  const id = await send({
    attachments: [
      { filename: '../../../etc/pass"wd\r\nX-Bad: 1', content: 'aGk=' },
      { filename: '..', content: 'aGk=' },
      { filename: 'pasfoto ñ 😀.jpg', content: 'aGk=' },
    ],
  });
  assert.deepEqual((await readdir(path.join(dataDir, 'emails', id))).sort(), ['0', '1', '2', 'email.json']);

  for (const bad of ['/inbox/..', '/inbox/../../package.json', '/inbox/..%2f..%2fpackage.json', `/inbox/${id}/attachments/email.json`,
    `/inbox/${id}/attachments/..%2femail.json`, `/inbox/${id}/attachments/../email.json`, `/inbox/${id}/attachments/9`]) {
    assert.equal(await rawRequest('GET', bad), 404, bad);
  }

  const disposition = async (index) => (await get(`/inbox/${id}/attachments/${index}`)).headers.get('content-disposition');
  assert.equal(await disposition(0), `attachment; filename="passwdX-Bad 1"; filename*=UTF-8''passwdX-Bad%201`);
  assert.match(await disposition(1), /filename="attachment-2"/);
  assert.equal(await disposition(2), `inline; filename="pasfoto _ __.jpg"; filename*=UTF-8''pasfoto%20%C3%B1%20%F0%9F%98%80.jpg`);
});
