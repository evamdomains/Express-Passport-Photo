import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { json, listen } from '../services/http.mjs';

const echo = {
  name: 'echo',
  match: () => true,
  handle: async (request, url) =>
    json({ origin: url.origin, pathname: url.pathname, body: await request.text() }),
};

let server;
before(async () => { server = await listen([echo], { log: { error() {} } }); });
after(() => server.close());

/** fetch() normalises addresses, so these tests write the raw request path. */
function send(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('passes method, path and body through', async () => {
  const res = await send('/a/b?c=1', { method: 'POST', body: 'hello' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { origin: server.url, pathname: '/a/b', body: 'hello' });
});

test('a path cannot change which site the request appears to be for', async () => {
  for (const path of ['//evil.example/inbox/clear', '/\\evil.example/inbox/clear']) {
    const res = await send(path);
    assert.equal(res.body.origin, server.url, path);
    assert.equal(res.body.pathname, '//evil.example/inbox/clear', path);
  }
});

test('refuses a full address as the request target', async () => {
  assert.equal((await send('http://evil.example/inbox')).status, 400);
});

test('refuses requests addressed to another host name', async () => {
  for (const host of ['evil.example', '127.0.0.1.evil.example', 'local@evil.example']) {
    assert.equal((await send('/', { headers: { host } })).status, 403, JSON.stringify(host));
  }
  assert.equal((await send('/', { headers: { host: `localhost:${server.port}` } })).status, 200);
});
