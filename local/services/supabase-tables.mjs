/**
 * The database schema: the end result of every file in supabase/migrations/.
 * When you add a migration, change TABLES too (a test compares the two).
 *
 * Opening an existing database file adds the tables and columns it lacks. A rule
 * that changed (CHECK, UNIQUE, a default) only reaches new files.
 *
 * TABLES is also the only source of identifiers for SQL text, so nothing a
 * request sends can reach a statement except as a bound parameter.
 */
import { chmodSync, closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dbError } from './supabase-errors.mjs';

/** SQLite's clock, which stops at milliseconds. Only for photo files and rows added by hand: requests use now(). */
export const SQL_NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";

/** Random v4 UUID in plain SQL, so the file also works in other SQLite tools. */
const SQL_UUID = `(lower(
  hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' ||
  substr('89ab', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))
))`;

/** column: [Postgres type, constraints]. CHECK names match Postgres, which reports them. */
export const TABLES = {
  orders: {
    id: ['uuid', `NOT NULL PRIMARY KEY DEFAULT ${SQL_UUID}`],
    document_type: ['text', 'NOT NULL'],
    product_sku: ['text', "NOT NULL DEFAULT 'digital_download'"],
    stripe_session_id: ['text'],
    stripe_payment_intent_id: ['text'],
    status: ['text', "NOT NULL DEFAULT 'pending'"],
    email: ['text'],
    photo_original_url: ['text'],
    photo_processed_url: ['text'],
    photo_composite_url: ['text'],
    download_url: ['text'],
    compliance_data: ['jsonb'],
    created_at: ['timestamptz', `DEFAULT ${SQL_NOW}`],
    updated_at: ['timestamptz', `DEFAULT ${SQL_NOW}`],
    pdf_url: ['text'],
    store_name: ['text'],
    store_address: ['text'],
    store_place_id: ['text'],
    store_maps_url: ['text'],
    pickup_time: ['text'],
    review_type: [
      'text',
      "NOT NULL DEFAULT 'ai' CONSTRAINT orders_review_type_check CHECK (review_type IN ('ai', 'human'))",
    ],
    review_status: [
      'text',
      `CONSTRAINT orders_review_status_check CHECK (review_status IS NULL OR review_status IN
        ('awaiting_review', 'in_review', 'approved', 'rejected', 'reupload_approved'))`,
    ],
    reviewer_notes: ['text'],
    reviewed_at: ['timestamptz'],
    customer_name: ['text'],
    customer_phone: ['text'],
    email_status: [
      'text',
      `NOT NULL DEFAULT 'PENDING' CONSTRAINT orders_email_status_check
        CHECK (email_status IN ('PENDING', 'SENDING', 'SENT', 'FAILED'))`,
    ],
    email_retry_count: ['integer', 'NOT NULL DEFAULT 0'],
    last_email_attempt_at: ['timestamptz'],
    email_sent_at: ['timestamptz'],
    last_email_error: ['text'],
  },
  reviews: {
    id: ['uuid', `NOT NULL PRIMARY KEY DEFAULT ${SQL_UUID}`],
    name: ['text', 'NOT NULL'],
    location: ['text'],
    document_type: ['text'],
    rating: ['smallint', 'NOT NULL CONSTRAINT reviews_rating_check CHECK (rating BETWEEN 1 AND 5)'],
    comment: ['text', 'NOT NULL'],
    status: [
      'text',
      `NOT NULL DEFAULT 'pending' CONSTRAINT reviews_status_check
        CHECK (status IN ('pending', 'approved', 'rejected'))`,
    ],
    created_at: ['timestamptz', `DEFAULT ${SQL_NOW}`],
  },
  beta_events: {
    id: ['uuid', `NOT NULL PRIMARY KEY DEFAULT ${SQL_UUID}`],
    upload_id: ['uuid', 'NOT NULL'],
    event_type: [
      'text',
      `NOT NULL CONSTRAINT beta_events_event_type_check CHECK (event_type IN
        ('uploaded', 'rejected', 'failed', 'downloaded', 'abandoned', 'team_emailed'))`,
    ],
    document_type: ['text', 'NOT NULL'],
    is_team: ['boolean', 'NOT NULL DEFAULT FALSE'],
    created_at: ['timestamptz', `NOT NULL DEFAULT ${SQL_NOW}`],
  },
  beta_usage: {
    id: ['uuid', `NOT NULL PRIMARY KEY DEFAULT ${SQL_UUID}`],
    visitor_key: ['text', 'NOT NULL'],
    kind: ['text', "NOT NULL CONSTRAINT beta_usage_kind_check CHECK (kind IN ('photo', 'upload'))"],
    created_at: ['timestamptz', `NOT NULL DEFAULT ${SQL_NOW}`],
  },
};

const TABLE_CONSTRAINTS = { beta_events: ['UNIQUE (upload_id, event_type)'] };

const INTEGER_MAX = { smallint: 32767, integer: 2147483647 };

export function openDatabase(file) {
  // Created by us first, because SQLite would make it readable by other users.
  closeSync(openSync(file, 'a', 0o600));
  chmodSync(file, 0o600);

  const db = new DatabaseSync(file, { timeout: 5000 });
  for (const table of Object.keys(TABLES)) createTable(db, table);
  return db;
}

function createTable(db, table) {
  const definition = (column) => {
    const [type, constraints = ''] = TABLES[table][column];
    return `"${column}" ${INTEGER_MAX[type] || type === 'boolean' ? 'INTEGER' : 'TEXT'} ${constraints}`;
  };
  const columns = Object.keys(TABLES[table]);
  const lines = [...columns.map(definition), ...(TABLE_CONSTRAINTS[table] ?? [])];
  db.exec(`CREATE TABLE IF NOT EXISTS "${table}" (${lines.join(',\n')}) STRICT`);

  // A database from before a column was added to TABLES gets it now, keeping its rows.
  const existing = new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map(({ name }) => name));
  for (const column of columns) {
    if (!existing.has(column)) db.exec(`ALTER TABLE "${table}" ADD COLUMN ${definition(column)}`);
  }

  // Times in milliseconds, from SQL_NOW or from before microseconds were kept, get the stored format.
  for (const column of columns.filter((name) => TABLES[table][name][0] === 'timestamptz')) {
    db.exec(`UPDATE "${table}" SET "${column}" = replace("${column}", 'Z', '000Z') WHERE length("${column}") = 24`);
  }
}

/** The columns an insert has to set to now() when the request leaves them out. */
export function nowColumns(table) {
  return Object.keys(TABLES[table]).filter((column) => TABLES[table][column][1]?.includes(SQL_NOW));
}

/** Convert a JSON value (or the text of a filter) to what SQLite stores, as Postgres would. */
export function encodeValue(type, value) {
  if (value === null) return null;
  if (type === 'jsonb') return JSON.stringify(value);

  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (type === 'uuid') return encodeUuid(text);
  if (type === 'timestamptz') return encodeTimestamp(text);
  if (type === 'boolean') return encodeBoolean(text);
  if (INTEGER_MAX[type]) return encodeInteger(type, text);
  return text;
}

export function decodeRow(table, row) {
  for (const column of Object.keys(row)) {
    if (row[column] === null) continue;
    const [type] = TABLES[table][column];
    if (type === 'jsonb') row[column] = JSON.parse(row[column]);
    if (type === 'boolean') row[column] = row[column] === 1;
    // As PostgREST writes it: no trailing zeros, and an offset instead of Z.
    if (type === 'timestamptz') row[column] = row[column].replace(/\.?0*Z$/, '+00:00');
  }
  return row;
}

function encodeUuid(text) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text)) {
    throw dbError(400, '22P02', `invalid input syntax for type uuid: "${text}"`);
  }
  return text.toLowerCase();
}

function encodeBoolean(text) {
  if (/^(true|t|1)$/i.test(text)) return 1;
  if (/^(false|f|0)$/i.test(text)) return 0;
  throw dbError(400, '22P02', `invalid input syntax for type boolean: "${text}"`);
}

function encodeInteger(type, text) {
  if (!/^\s*[+-]?\d+\s*$/.test(text)) {
    throw dbError(400, '22P02', `invalid input syntax for type ${type}: "${text}"`);
  }
  const number = Number(text);
  if (number > INTEGER_MAX[type] || number < -INTEGER_MAX[type] - 1) {
    throw dbError(400, '22003', `value "${text}" is out of range for type ${type}`);
  }
  return number;
}

// ── Times ──

/** "2026-01-02T03:04:05.678901Z": UTC and always six decimals, so comparing the text compares the times. */
function storedTime(millis, micros) {
  return new Date(millis).toISOString().replace('Z', `${String(micros).padStart(3, '0')}Z`);
}

let lastNow = 0;

/**
 * Postgres's now(), in microseconds. Each call gives a later time than the last,
 * so rows made in the same millisecond keep their order. Never a whole
 * millisecond: on Supabase a created_at that went through a Date is cut short and
 * no longer matches its own row, and code that does that must fail here too.
 */
export function now() {
  lastNow = Math.max(Date.now() * 1000 + 1, lastNow + 1);
  return storedTime(Math.floor(lastNow / 1000), lastNow % 1000);
}

const TIME =
  /^(?<date>\d{4}-\d\d-\d\d)(?:[T ](?<time>\d\d:\d\d)(?::(?<seconds>\d\d)(?:\.(?<fraction>\d+))?)?(?:Z|(?<hours>[+-]\d\d)(?::?(?<minutes>\d\d))?)?)?$/i;

/** Any ISO-8601 time. No offset means UTC, as on Supabase. */
function encodeTimestamp(text) {
  const match = TIME.exec(text);
  const { date, time = '00:00', seconds = '00', fraction = '0', hours = '+00', minutes = '00' } = match?.groups ?? {};
  const millis = Date.parse(`${date}T${time}:${seconds}${hours}:${minutes}`);
  if (!match || Number.isNaN(millis)) {
    throw dbError(400, '22007', `invalid input syntax for type timestamp with time zone: "${text}"`);
  }
  const micros = Math.round(Number(`0.${fraction}`) * 1e6);
  return storedTime(millis + Math.floor(micros / 1000), micros % 1000);
}
