/**
 * Local stand-in for Supabase: the REST API over a SQLite file, and file storage
 * on disk. Speaks the wire format of the unmodified @supabase/supabase-js.
 *
 *   supabase-tables.mjs   schema and value conversion
 *   supabase-rest.mjs     /rest/v1/*
 *   supabase-storage.mjs  /storage/v1/*
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { json } from './http.mjs';
import { ApiError } from './supabase-errors.mjs';
import { createRestHandler } from './supabase-rest.mjs';
import { createStorageHandler } from './supabase-storage.mjs';
import { openDatabase } from './supabase-tables.mjs';

/**
 * @param {object} options
 * @param {string} options.dataDir     where the database, files and signing key live
 * @param {string} [options.serviceKey] the only accepted key; without it any non-empty key works
 * @param {{ error: Function }} [options.log]
 */
export function createSupabaseService({ dataDir, serviceKey, log = console }) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = openDatabase(path.join(dataDir, 'database.sqlite'));
  const handleRest = createRestHandler(db);
  const storage = createStorageHandler({ db, dataDir });

  async function route(request, url) {
    if (storage.isSignedRead(request, url)) return storage.readSigned(url);
    checkKey(request.headers, serviceKey);
    return url.pathname.startsWith('/rest/') ? handleRest(request, url) : storage.handle(request, url);
  }

  return {
    name: 'supabase',
    match: (pathname) => pathname.startsWith('/rest/v1/') || pathname.startsWith('/storage/v1/'),
    async handle(request, url) {
      try {
        return await route(request, url);
      } catch (err) {
        if (err instanceof ApiError) {
          // The answer to a HEAD request has no body, so only the log can say what was wrong.
          if (err.body.code === 'LOCAL_UNSUPPORTED' || request.method === 'HEAD') log.error(`[supabase] ${err.message}`);
          return json(err.body, err.status);
        }
        log.error(`[supabase] ${request.method} ${url.pathname} failed:`, err);
        return json({ code: 'XX000', message: err.message, details: null, hint: null }, 500);
      }
    },
    close() {
      if (db.isOpen) db.close();
    },
  };
}

/** supabase-js sends its key twice, as `apikey` and as a bearer token. Every key sent must be right. */
function checkKey(headers, serviceKey) {
  const bearer = /^Bearer\s+(.+)$/i.exec(headers.get('authorization') ?? '')?.[1];
  const keys = [headers.get('apikey'), bearer].filter(Boolean);
  const message = keys.length ? 'Invalid API key' : 'No API key found in request';
  if (!keys.length || (serviceKey !== undefined && !keys.every((key) => sameText(key, serviceKey)))) {
    throw new ApiError(401, { code: '401', statusCode: '401', error: 'Unauthorized', message, details: null, hint: null });
  }
}

function sameText(a, b) {
  const digest = (text) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(a), digest(b));
}
