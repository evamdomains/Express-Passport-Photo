/** Errors in the JSON shapes that postgrest-js and storage-js parse. */

export class ApiError extends Error {
  constructor(status, body) {
    super(body.message);
    this.status = status;
    this.body = body;
  }
}

/** PostgREST error. `code` is a Postgres SQLSTATE or a PGRSTxxx code. */
export function dbError(status, code, message, details = null, hint = null) {
  return new ApiError(status, { code, message, details, hint });
}

/** Storage error. Real Supabase answers HTTP 400 and puts the real status in the body. */
export function storageError(statusCode, error, message) {
  return new ApiError(400, { statusCode: String(statusCode), error, message });
}

/**
 * Anything real Supabase can do that this stand-in can't. Always an error, never
 * ignored: an ignored filter on an update would change every row.
 */
export function unsupported(what) {
  return new ApiError(400, {
    code: 'LOCAL_UNSUPPORTED',
    statusCode: '400',
    error: 'LOCAL_UNSUPPORTED',
    message: `The local Supabase does not implement ${what}`,
    details: null,
    hint: 'Real Supabase may support this. Add it in local/services/supabase-*.mjs.',
  });
}
