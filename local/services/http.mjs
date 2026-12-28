/**
 * Shared HTTP layer for the local services server.
 *
 * Every stand-in (Supabase, PhotoRoom, Rekognition, Stripe, Resend, Google) is a
 * plain object that speaks web-standard Request/Response:
 *
 *   {
 *     name: string,
 *     match(pathname: string, method: string): boolean,
 *     handle(request: Request, url: URL): Promise<Response> | Response,
 *     close?(): Promise<void> | void,
 *   }
 *
 * This file only adapts those to node:http, so a service can be tested with
 * `handle(new Request(...))` or mounted on a real port with `listen([service])`.
 */
import http from 'node:http';
import { Readable } from 'node:stream';

/** Bodies above this are refused, so a runaway upload can't exhaust memory. */
const MAX_BODY_BYTES = 60 * 1024 * 1024;

/** Only this Mac may talk to the server: it holds passport photos and emails. */
const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

export function html(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  });
}

export function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

/**
 * This server's origin as the request addressed it, or null when the Host is
 * not this machine (blocks DNS-rebinding pages).
 */
function localOrigin(hostHeader) {
  try {
    const url = new URL(`http://${hostHeader}`);
    return LOCAL_HOSTNAMES.has(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function toHeaders(rawHeaders) {
  const headers = new Headers();
  for (let i = 0; i < rawHeaders.length; i += 2) headers.append(rawHeaders[i], rawHeaders[i + 1]);
  return headers;
}

async function dispatch(services, req) {
  const origin = localOrigin(req.headers.host ?? '');
  if (!origin) return json({ error: 'Local requests only' }, 403);
  if (!req.url.startsWith('/')) return json({ error: 'Unsupported request target' }, 400);

  // Joined as text on purpose: resolving "//evil.example/x" against a base would
  // swap the host, and services trust url.origin to be this server.
  const url = new URL(origin + req.url);
  const service = services.find((s) => s.match(url.pathname, req.method));
  if (!service) return json({ error: `No local service for ${req.method} ${url.pathname}` }, 404);

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const request = new Request(url, {
    method: req.method,
    headers: toHeaders(req.rawHeaders),
    body: hasBody ? await readBody(req) : undefined,
  });
  return service.handle(request, url);
}

async function send(res, response, method) {
  res.statusCode = response.status;
  for (const [key, value] of response.headers) {
    if (key !== 'set-cookie') res.setHeader(key, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length) res.setHeader('set-cookie', cookies);
  if (!response.body || method === 'HEAD') return void res.end();
  Readable.fromWeb(response.body).on('error', () => res.destroy()).pipe(res);
}

/**
 * Serve `services` on 127.0.0.1. Port 0 picks a free one (used by tests).
 * Resolves to { server, port, url, close }.
 */
export async function listen(services, { port = 0, log = console } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      await send(res, await dispatch(services, req), req.method);
    } catch (err) {
      log.error(`[local] ${req.method} ${req.url} failed:`, err);
      if (res.headersSent) return void res.destroy();
      await send(res, json({ error: err.message ?? 'Local service error' }, err.status ?? 500), req.method);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  const actualPort = server.address().port;
  return {
    server,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      for (const service of services) await service.close?.();
    },
  };
}
