/**
 * The part of Supabase Storage the app uses: upload, download, remove and signed
 * URLs. Bytes live in <dataDir>/storage/<bucket>/<path>; the `storage_objects`
 * table holds the rest, and an object exists only if it has a row there.
 *
 * These are passport photos, so directories are 0700 and files 0600.
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { json } from './http.mjs';
import { storageError, unsupported } from './supabase-errors.mjs';
import { SQL_NOW } from './supabase-tables.mjs';

const OBJECT_PREFIX = '/storage/v1/object/';
const SIGN_PREFIX = `${OBJECT_PREFIX}sign/`;

/** Bucket -> allowed types, as described in the first migration. All buckets are private. */
const BUCKETS = { photos: ['image/jpeg', 'image/png', 'application/pdf'] };

/** Other storage endpoints that would otherwise look like a bucket name. */
const OTHER_ENDPOINTS = new Set(['public', 'authenticated', 'info', 'list', 'list-v2', 'upload', 'move', 'copy']);

export function createStorageHandler({ db, dataDir }) {
  const root = path.join(dataDir, 'storage');
  const uploads = path.join(root, '.uploads');
  rmSync(uploads, { recursive: true, force: true }); // left over from a crash
  mkdirSync(uploads, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);

  db.exec(`CREATE TABLE IF NOT EXISTS storage_objects (
    id TEXT NOT NULL, bucket TEXT NOT NULL, key TEXT NOT NULL,
    content_type TEXT NOT NULL, size INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT ${SQL_NOW}, updated_at TEXT NOT NULL DEFAULT ${SQL_NOW},
    PRIMARY KEY (bucket, key)
  ) STRICT`);
  const secret = loadSecret(path.join(dataDir, 'storage-signing.key'));

  const find = ({ bucket, key }) =>
    db.prepare('SELECT * FROM storage_objects WHERE bucket = ? AND key = ?').get(bucket, key);
  const fileOf = ({ bucket, key }) => path.join(root, bucket, ...key.split('/'));
  const notFound = () => storageError(404, 'not_found', 'Object not found');

  async function upload(object, request) {
    const contentType = request.headers.get('content-type') ?? '';
    if (contentType.startsWith('multipart/form-data')) throw unsupported('uploading a Blob, File or FormData (send a Buffer)');
    if (request.headers.has('x-metadata')) throw unsupported('custom file metadata');
    if (!BUCKETS[object.bucket].includes(contentType)) {
      throw storageError(415, 'invalid_mime_type', `mime type ${contentType} is not supported`);
    }

    // Write beside the bucket, then rename, so a reader never sees half a photo.
    const temporary = path.join(uploads, randomUUID());
    try {
      const bytes = Buffer.from(await request.arrayBuffer());
      await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });

      // Synchronous from here on, so two uploads can't both pass the check.
      if (request.headers.get('x-upsert') !== 'true' && find(object)) {
        throw storageError(409, 'Duplicate', 'The resource already exists');
      }
      const file = fileOf(object);
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      renameSync(temporary, file);
      const { id } = db
        .prepare(
          `INSERT INTO storage_objects (id, bucket, key, content_type, size) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (bucket, key) DO UPDATE
             SET content_type = excluded.content_type, size = excluded.size, updated_at = excluded.updated_at
           RETURNING id`,
        )
        .get(randomUUID(), object.bucket, object.key, contentType, bytes.length);
      return json({ Id: id, Key: `${object.bucket}/${object.key}` });
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async function read(object, downloadName = null) {
    const row = find(object);
    if (!row) throw notFound();
    let bytes;
    try {
      bytes = await readFile(fileOf(object));
    } catch (err) {
      if (err.code === 'ENOENT') throw notFound(); // deleted by hand in Finder
      throw err;
    }
    const headers = {
      'content-type': row.content_type,
      'content-length': String(bytes.length),
      // Real Supabase allows caching, but a cached photo would outlive its link.
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    };
    if (downloadName !== null) headers['content-disposition'] = attachment(downloadName);
    return new Response(bytes, { headers });
  }

  async function remove(bucket, request) {
    const { prefixes } = await readJson(request);
    if (!Array.isArray(prefixes)) throw storageError(400, 'InvalidRequest', 'body must have an array "prefixes"');
    // Check every path before deleting any.
    const objects = prefixes.map((key) => parseObject(bucket, key));
    const removed = [];
    for (const object of objects) {
      const row = find(object);
      if (!row) continue; // Supabase skips missing files too
      rmSync(fileOf(object), { force: true }); // file first: a crash here must not leave a hidden photo
      db.prepare('DELETE FROM storage_objects WHERE id = ?').run(row.id);
      removed.push({
        name: row.key,
        bucket_id: row.bucket,
        id: row.id,
        created_at: row.created_at,
        updated_at: row.updated_at,
        metadata: { mimetype: row.content_type, size: row.size },
      });
    }
    return json(removed);
  }

  const signature = (payload) => createHmac('sha256', secret).update(payload).digest('base64url');

  async function sign(object, request) {
    const { expiresIn, ...others } = await readJson(request);
    const [other] = Object.keys(others);
    if (other) throw unsupported(`the signed URL option "${other}"`);
    if (!Number.isSafeInteger(expiresIn) || expiresIn < 1) {
      throw storageError(400, 'InvalidRequest', 'body/expiresIn must be a positive whole number of seconds');
    }
    if (!find(object)) throw notFound();

    const name = `${object.bucket}/${object.key}`;
    const claims = { object: name, expires: Date.now() + expiresIn * 1000 };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    // Not URL-encoded: storage-js encodes the whole URL itself.
    return json({ signedURL: `/object/sign/${name}?token=${payload}.${signature(payload)}` });
  }

  function checkToken({ bucket, key }, token) {
    const [payload, given = '', ...rest] = (token ?? '').split('.');
    const expected = Buffer.from(signature(payload));
    const actual = Buffer.from(given);
    if (rest.length || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw storageError(400, 'InvalidJWT', 'signature verification failed');
    }
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (claims.object !== `${bucket}/${key}`) throw storageError(400, 'InvalidSignature', 'The url do not match the signature');
    if (Date.now() >= claims.expires) throw storageError(400, 'InvalidJWT', '"exp" claim timestamp check failed');
  }

  const isRead = (method) => method === 'GET' || method === 'HEAD';

  return {
    /** The only request that needs no service key: its token is checked instead. */
    isSignedRead: (request, url) => isRead(request.method) && url.pathname.startsWith(SIGN_PREFIX),

    readSigned(url) {
      const object = parseObjectPath(url.pathname.slice(SIGN_PREFIX.length));
      checkToken(object, url.searchParams.get('token'));
      return read(object, url.searchParams.get('download'));
    },

    handle(request, url) {
      const { method } = request;
      if (method === 'POST' && url.pathname.startsWith(SIGN_PREFIX)) {
        const name = url.pathname.slice(SIGN_PREFIX.length);
        if (!name.includes('/')) throw unsupported('signing several files at once');
        return sign(parseObjectPath(name), request);
      }
      const target = url.pathname.startsWith(OBJECT_PREFIX) ? url.pathname.slice(OBJECT_PREFIX.length) : '';
      const endpoint = target.split('/')[0];
      if (!endpoint || endpoint === 'sign' || OTHER_ENDPOINTS.has(endpoint)) {
        throw unsupported(`${method} ${url.pathname}`);
      }
      if (method === 'DELETE' && target === endpoint) return remove(endpoint, request);
      if (method === 'POST') return upload(parseObjectPath(target), request);
      if (isRead(method)) {
        if (url.search) throw unsupported('download options (image transforms, cacheNonce)');
        return read(parseObjectPath(target));
      }
      throw unsupported(`${method} ${url.pathname}`);
    },
  };
}

/** `photos/orders/x.jpg`, URL-encoded, to a checked { bucket, key }. */
function parseObjectPath(encoded) {
  let decoded;
  try {
    decoded = decodeURIComponent(encoded);
  } catch {
    throw storageError(400, 'InvalidKey', 'Invalid key: malformed URL encoding');
  }
  const [bucket, ...segments] = decoded.split('/');
  return parseObject(bucket, segments.join('/'));
}

/**
 * The gate between request text and the file system. Characters are limited to
 * those Supabase allows (no %, backslash or NUL), and `.`/`..`/empty segments
 * are refused, so a key can only name a file below its bucket.
 */
function parseObject(bucket, key) {
  if (!Object.hasOwn(BUCKETS, bucket)) throw storageError(404, 'Bucket not found', 'Bucket not found');
  const valid =
    typeof key === 'string' &&
    key.length <= 1024 &&
    /^[\w/!.*'() &$@=;:+,-]+$/.test(key) &&
    key.split('/').every((segment) => segment && segment !== '.' && segment !== '..' && segment.length <= 255);
  if (!valid) throw storageError(400, 'InvalidKey', `Invalid key: ${key}`);
  return { bucket, key };
}

async function readJson(request) {
  const body = await request.json().catch(() => null);
  if (body === null || typeof body !== 'object') throw storageError(400, 'InvalidRequest', 'body must be a JSON object');
  return body;
}

function attachment(name) {
  if (name === '') return 'attachment';
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename=${encoded}; filename*=UTF-8''${encoded}`;
}

/** Kept on disk so links in emails still work after a restart. */
function loadSecret(file) {
  try {
    const saved = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
    if (saved.length === 32) return saved;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const secret = randomBytes(32);
  writeFileSync(file, secret.toString('hex'), { mode: 0o600 });
  chmodSync(file, 0o600);
  return secret;
}
