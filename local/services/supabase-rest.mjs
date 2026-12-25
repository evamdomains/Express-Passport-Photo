/**
 * The part of PostgREST the app uses: read, count, insert, update and delete on
 * one table. Everything else is refused by name, see `unsupported`.
 */
import { json } from './http.mjs';
import { dbError, unsupported } from './supabase-errors.mjs';
import { TABLES, decodeRow, encodeValue, now, nowColumns } from './supabase-tables.mjs';

const PREFIX = '/rest/v1/';
const COMPARISONS = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
const IS_VALUES = { null: 'NULL', true: '1', false: '0' };
/** Query parameters that are not filters, with what they are for. */
const UNSUPPORTED_PARAMS = {
  or: '"or" filters',
  and: '"and" filters',
  'not.or': '"or" filters',
  'not.and': '"and" filters',
  offset: 'offset, or range()',
  columns: '"columns" except on an insert',
  on_conflict: 'on_conflict',
};
const PREFERENCES = ['return=representation', 'return=minimal', 'count=exact'];
const SINGLE_OBJECT = 'application/vnd.pgrst.object+json';

/**
 * Supabase's default "Max rows" setting. Longer results are cut here too, so
 * code that counts by reading rows goes wrong locally as it would on the live site.
 */
const MAX_ROWS = 1000;

export function createRestHandler(db) {
  return async function handleRest(request, url) {
    const table = url.pathname.slice(PREFIX.length);
    if (!Object.hasOwn(TABLES, table)) {
      throw dbError(404, 'PGRST205', `Could not find the table 'public.${table}' in the schema cache`);
    }
    const { method } = request;
    const options = parseHeaders(request.headers);
    const query = parseQuery(table, url.searchParams, method);

    // http.mjs leaves the body out of the answer to a HEAD request.
    if (method === 'GET' || method === 'HEAD') return read();
    if (method === 'POST') return write(insertStatement(table, query, await readRows(request, table, query.columns)), 201);
    if (method === 'PATCH') return write(updateStatement(table, query, await readRows(request, table)), 200);
    if (method === 'DELETE') return write(deleteStatement(table, query), 200);
    throw unsupported(`${method} on a table`);

    function read() {
      const rows = select(db, table, query);
      const total = options.count ? count(db, table, query) : null;
      const isPartial = total !== null && rows.length < total; // a limit left some out
      return respond(table, rows, options.single, isPartial ? 206 : 200, total);
    }

    /** Run `sql` once per entry of `runs`, all or nothing. */
    function write({ sql, runs }, status) {
      return transaction(db, table, () => {
        const statement = db.prepare(`${sql} RETURNING ${identifiers(query.select)}`);
        const rows = runs.flatMap((values) => statement.all(...values));
        const total = options.count ? rows.length : null;
        if (!options.returnRows) {
          return new Response(null, { status: status === 201 ? 201 : 204, headers: contentRange(rows, total) });
        }
        // Inside the transaction, so a failed .single() undoes the write as it does in PostgREST.
        return respond(table, rows, options.single, status, total);
      });
    }
  };
}

// ── Reading the request ──

function parseHeaders(headers) {
  const schema = headers.get('accept-profile') ?? headers.get('content-profile') ?? 'public';
  if (schema !== 'public') throw dbError(406, 'PGRST106', `Invalid schema: ${schema}`);

  const accept = headers.get('accept') ?? '*/*';
  if (!['*/*', 'application/json', SINGLE_OBJECT].includes(accept)) throw unsupported(`the response type "${accept}"`);

  // Preferences can change what is written (tx=rollback, max-affected), so none is ignored.
  const preferences = (headers.get('prefer') ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  const unknown = preferences.find((preference) => !PREFERENCES.includes(preference));
  if (unknown) throw unsupported(`the preference "${unknown}"`);

  return {
    single: accept === SINGLE_OBJECT,
    returnRows: preferences.includes('return=representation'),
    count: preferences.includes('count=exact'),
  };
}

function parseQuery(table, params, method) {
  const query = { select: Object.keys(TABLES[table]), where: [], values: [], order: null, limit: null };
  for (const [key, value] of params) {
    if (key === 'select') query.select = parseSelect(table, value);
    else if (key === 'order') query.order = parseOrder(table, value);
    else if (key === 'limit') query.limit = parseLimit(value);
    else if (key === 'columns' && method === 'POST') query.columns = value.split(',').map((name) => name.replace(/^"(.*)"$/, '$1'));
    else if (Object.hasOwn(UNSUPPORTED_PARAMS, key)) throw unsupported(UNSUPPORTED_PARAMS[key]);
    else {
      const filter = parseFilter(table, key, value);
      query.where.push(filter.sql);
      query.values.push(...filter.values);
    }
  }
  return query;
}

function columnType(table, column) {
  if (!Object.hasOwn(TABLES[table], column)) throw dbError(400, '42703', `column ${table}.${column} does not exist`);
  return TABLES[table][column][0];
}

function parseSelect(table, text) {
  if (/[():"]|->/.test(text)) throw unsupported(`embedding, renaming or casting in select "${text}"`);
  return text.split(',').flatMap((column) => {
    if (column === '*') return Object.keys(TABLES[table]);
    columnType(table, column);
    return [column];
  });
}

/** `column.asc|desc[.nullsfirst|.nullslast]`. Postgres sorts nulls as largest, SQLite as smallest. */
function parseOrder(table, text) {
  const terms = text.split(',').map((term) => {
    const [column, direction = 'asc', nulls = direction === 'asc' ? 'nullslast' : 'nullsfirst', ...rest] = term.split('.');
    if (columnType(table, column) === 'jsonb') throw unsupported(`ordering by the JSON column "${column}"`);
    if (!['asc', 'desc'].includes(direction) || !['nullsfirst', 'nullslast'].includes(nulls) || rest.length) {
      throw dbError(400, 'PGRST100', `failed to parse order (${text})`);
    }
    return { sql: `"${column}" ${direction} NULLS ${nulls === 'nullsfirst' ? 'FIRST' : 'LAST'}`, direction };
  });
  // Equal values come in the order they were inserted. Postgres promises no order there.
  return [...terms.map((term) => term.sql), `rowid ${terms[0].direction}`].join(', ');
}

function parseLimit(text) {
  if (!/^\d{1,9}$/.test(text)) throw dbError(400, 'PGRST100', `failed to parse limit (${text})`);
  return Number(text);
}

/** `eq.x` and other comparisons, `in.(x,y)`, `is.null`, each optionally after `not.` */
function parseFilter(table, column, text) {
  const type = columnType(table, column);
  const negated = text.startsWith('not.');
  const expression = negated ? text.slice(4) : text;
  const dot = expression.indexOf('.');
  if (dot === -1) throw dbError(400, 'PGRST100', `failed to parse filter (${column}=${text})`);
  const operator = expression.slice(0, dot);
  const operand = expression.slice(dot + 1);

  let sql;
  let values = [];
  if (operator === 'is' && (operand === 'null' || (type === 'boolean' && Object.hasOwn(IS_VALUES, operand)))) {
    sql = `"${column}" IS ${IS_VALUES[operand]}`;
  } else if (type !== 'jsonb' && Object.hasOwn(COMPARISONS, operator)) {
    sql = `"${column}" ${COMPARISONS[operator]} ?`;
    values = [encodeValue(type, operand)];
  } else if (type !== 'jsonb' && operator === 'in') {
    values = parseList(operand).map((item) => encodeValue(type, item));
    sql = `"${column}" IN (${values.map(() => '?').join(', ')})`;
  } else {
    throw unsupported(`the filter "${operator}" on the ${type} column "${column}"`);
  }
  return { sql: negated ? `NOT (${sql})` : sql, values };
}

/** PostgREST list: `(a,b,"quoted, with comma")`, backslash escapes inside quotes. */
function parseList(text) {
  const invalid = () => dbError(400, 'PGRST100', `failed to parse list (${text})`);
  if (!/^\(.*\)$/s.test(text)) throw invalid();
  const inner = text.slice(1, -1);
  if (inner === '') return [];

  const element = /(?:"((?:[^"\\]|\\.)*)"|([^,)]*))(,|$)/sy;
  const items = [];
  let match;
  do {
    match = element.exec(inner);
    if (!match) throw invalid();
    items.push(match[1] === undefined ? match[2] : match[1].replace(/\\(.)/gs, '$1'));
  } while (match[3] === ',');
  return items;
}

/** The JSON body as { columns, rows }: each row is its storable values, in the order of `columns`. */
async function readRows(request, table, listedColumns) {
  const body = await request.json().catch(() => null);
  if (Array.isArray(body) && request.method === 'PATCH') throw unsupported('an update from an array of rows');
  const objects = Array.isArray(body) ? body : [body];
  if (!objects.every((row) => row && typeof row === 'object' && !Array.isArray(row))) {
    throw dbError(400, 'PGRST102', 'The body must be a JSON object or an array of them');
  }

  // For an array, supabase-js lists the columns of all rows in the URL. A row without one of them
  // gets NULL there, not the column's default. Surprising, but it is what real Supabase does.
  const columns = listedColumns ?? (Array.isArray(body) ? [] : Object.keys(body));
  for (const column of [...columns, ...objects.flatMap((row) => Object.keys(row))]) {
    if (!Object.hasOwn(TABLES[table], column)) {
      throw dbError(400, 'PGRST204', `Could not find the '${column}' column of '${table}' in the schema cache`);
    }
    if (!columns.includes(column)) throw dbError(400, 'PGRST102', `"${column}" is missing from the "columns" parameter`);
  }
  const encode = (row) => columns.map((column) => encodeValue(TABLES[table][column][0], row[column] ?? null));
  return { columns, rows: objects.map(encode) };
}

// ── Running it ──

const identifiers = (columns) => columns.map((column) => `"${column}"`).join(', ');
const whereClause = ({ where }) => (where.length ? ` WHERE ${where.join(' AND ')}` : '');

function select(db, table, query) {
  let sql = `SELECT ${identifiers(query.select)} FROM "${table}"${whereClause(query)}`;
  if (query.order) sql += ` ORDER BY ${query.order}`;
  sql += ` LIMIT ${Math.min(query.limit ?? MAX_ROWS, MAX_ROWS)}`;
  return db.prepare(sql).all(...query.values);
}

/** How many rows match, whatever the limit. */
function count(db, table, query) {
  return db.prepare(`SELECT count(*) AS total FROM "${table}"${whereClause(query)}`).get(...query.values).total;
}

function insertStatement(table, query, { columns, rows }) {
  if (query.where.length || query.order || query.limit !== null) throw unsupported('filters, order or limit on INSERT');
  const timed = nowColumns(table).filter((column) => !columns.includes(column));
  const all = [...columns, ...timed];
  const time = now(); // one for all rows, as in Postgres
  return {
    sql: `INSERT INTO "${table}" (${identifiers(all)}) VALUES (${all.map(() => '?').join(', ')})`,
    runs: rows.map((row) => [...row, ...timed.map(() => time)]),
  };
}

/** One UPDATE statement checks the filters and writes, so only one of two competing claims can match. */
function updateStatement(table, query, { columns, rows: [row] }) {
  requireFilter(query, 'UPDATE');
  if (!columns.length) throw unsupported('an update with no columns');
  const assignments = columns.map((column) => `"${column}" = ?`).join(', ');
  return { sql: `UPDATE "${table}" SET ${assignments}${whereClause(query)}`, runs: [[...row, ...query.values]] };
}

function deleteStatement(table, query) {
  requireFilter(query, 'DELETE');
  return { sql: `DELETE FROM "${table}"${whereClause(query)}`, runs: [query.values] };
}

/** Never change a whole table. Supabase loads pg-safeupdate, which gives this same error. */
function requireFilter(query, command) {
  if (query.order || query.limit !== null) throw unsupported(`order or limit on ${command}`);
  if (!query.where.length) throw dbError(400, '21000', `${command} requires a WHERE clause`);
}

function transaction(db, table, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw toPostgresError(err, table);
  }
}

function toPostgresError(err, table) {
  // Ends in a CHECK's name, or in the columns: "UNIQUE constraint failed: orders.id"
  const subject = String(err.message).split('constraint failed: ')[1] ?? '';
  const columns = subject.split(', ').map((column) => column.split('.').at(-1));
  const duplicate = (constraint) =>
    dbError(409, '23505', `duplicate key value violates unique constraint "${table}_${constraint}"`);
  switch (err.errcode) {
    case 275: // SQLITE_CONSTRAINT_CHECK
      return dbError(400, '23514', `new row for relation "${table}" violates check constraint "${subject}"`);
    case 1299: // SQLITE_CONSTRAINT_NOTNULL
      return dbError(400, '23502', `null value in column "${columns[0]}" of relation "${table}" violates not-null constraint`);
    case 1555: // SQLITE_CONSTRAINT_PRIMARYKEY
      return duplicate('pkey');
    case 2067: // SQLITE_CONSTRAINT_UNIQUE
      return duplicate(`${columns.join('_')}_key`);
    default:
      return err;
  }
}

/** "0-9/42", with "*" for no rows and for a total nobody asked for. supabase-js reads `count` from it. */
function contentRange(rows, total) {
  return { 'content-range': `${rows.length ? `0-${rows.length - 1}` : '*'}/${total ?? '*'}` };
}

function respond(table, rows, single, status, total) {
  if (single && rows.length !== 1) {
    throw dbError(
      406,
      'PGRST116',
      'Cannot coerce the result to a single JSON object',
      `The result contains ${rows.length} rows`,
    );
  }
  const decoded = rows.map((row) => decodeRow(table, row));
  return json(single ? decoded[0] : decoded, status, contentRange(rows, total));
}
