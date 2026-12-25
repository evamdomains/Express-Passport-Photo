import { randomUUID } from 'node:crypto';

export type Row = Record<string, unknown>;
interface Result {
  data: unknown;
  error: { code: string; message: string } | null;
  count: number | null;
}

/** PostgREST never returns more rows than this, whatever is asked for. */
const MAX_ROWS = 1000;

/**
 * The Supabase calls the beta code makes, on arrays. Includes the unique rule on
 * beta_events and what supabase-js really returns when something is wrong.
 */
export class FakeSupabase {
  tables: Record<string, Row[]> = { beta_events: [], beta_usage: [], orders: [], reviews: [] };
  removedFiles: string[] = [];
  /**
   * 'down': the server can't be reached. 'hanging': it never answers.
   * 'missing': the beta migration hasn't been run. 'closed': it has, but
   * nothing has granted the service role access to the new tables.
   */
  state: 'ok' | 'down' | 'hanging' | 'missing' | 'closed' = 'ok';
  /** One table that fails while the others work. */
  brokenTable = '';
  /** Reading and adding rows works, removing them doesn't. */
  failDeletes = false;
  private lastMicros = 0;

  from(table: string) {
    return new FakeQuery(this, table);
  }

  storage = {
    from: (_bucket: string) => ({
      remove: async (paths: string[]) => {
        this.removedFiles.push(...paths);
        return { data: [], error: null };
      },
    }),
  };

  /** Like NOW() in Postgres: microseconds, so rows made in the same millisecond keep their order. */
  now(): string {
    this.lastMicros = Math.max(Date.now() * 1000, this.lastMicros + 1);
    const millis = new Date(Math.floor(this.lastMicros / 1000)).toISOString().slice(0, -1);
    return `${millis}${String(this.lastMicros % 1000).padStart(3, '0')}+00:00`;
  }
}

/** Timestamps compare as times, to the microsecond; everything else as is. */
function comparable(value: unknown): unknown {
  const [, millis, micros = '0', zone] = /^(\d{4}-\d\d-\d\dT[\d:]+\.\d{3})(\d{3})?(.+)$/.exec(String(value)) ?? [];
  return millis ? Date.parse(millis + zone) * 1000 + Number(micros) : value;
}

class FakeQuery implements PromiseLike<Result> {
  private action: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private values: Row = {};
  private columns = '*';
  private options: { count?: 'exact'; head?: boolean } = {};
  private filters: ((row: Row) => boolean)[] = [];
  private max = MAX_ROWS;
  private rows: 'many' | 'one' | 'maybe-one' = 'many';
  private signal?: AbortSignal;

  constructor(
    private db: FakeSupabase,
    private table: string,
  ) {}

  insert(row: Row) {
    this.action = 'insert';
    this.values = row;
    return this;
  }
  update(changes: Row) {
    this.action = 'update';
    this.values = changes;
    return this;
  }
  delete() {
    this.action = 'delete';
    return this;
  }
  select(columns = '*', options: { count?: 'exact'; head?: boolean } = {}) {
    this.columns = columns;
    this.options = options;
    return this;
  }

  private where(column: string, test: (value: never, wanted: never) => boolean, wanted: unknown) {
    this.filters.push((row) => test(comparable(row[column]) as never, comparable(wanted) as never));
    return this;
  }
  eq(column: string, value: unknown) {
    return this.where(column, (a, b) => a === b, value);
  }
  gte(column: string, value: unknown) {
    return this.where(column, (a, b) => a >= b, value);
  }
  lte(column: string, value: unknown) {
    return this.where(column, (a, b) => a <= b, value);
  }
  lt(column: string, value: unknown) {
    return this.where(column, (a, b) => a < b, value);
  }
  in(column: string, values: unknown[]) {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }
  not(column: string, _operator: 'is', value: null) {
    this.filters.push((row) => (row[column] ?? null) !== value);
    return this;
  }
  match(values: Row) {
    for (const [column, value] of Object.entries(values)) this.eq(column, value);
    return this;
  }
  order(_column: string, _options: { ascending: boolean }) {
    return this;
  }
  limit(max: number) {
    this.max = Math.min(max, MAX_ROWS);
    return this;
  }
  single() {
    this.rows = 'one';
    return this;
  }
  maybeSingle() {
    this.rows = 'maybe-one';
    return this;
  }
  abortSignal(signal: AbortSignal) {
    this.signal = signal;
    return this;
  }
  retry(_enabled: boolean) {
    return this;
  }

  then<A, B>(onDone?: ((result: Result) => A | PromiseLike<A>) | null, onError?: ((err: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve()
      .then(() => (this.db.state === 'hanging' ? this.hang() : this.run()))
      .then(onDone, onError);
  }

  /** Settles only if the caller set a time limit, as an error result, like supabase-js. */
  private hang(): Promise<Result> {
    const timedOut = failed('', 'TimeoutError: The operation was aborted due to timeout');
    return new Promise((resolve) => {
      if (this.signal?.aborted) resolve(timedOut);
      this.signal?.addEventListener('abort', () => resolve(timedOut));
    });
  }

  private run(): Result {
    const { db, table } = this;
    if (db.state === 'down' || db.brokenTable === table) return failed('', 'TypeError: fetch failed');
    if (db.state === 'missing' && table.startsWith('beta_')) {
      // An error to a HEAD request has no body, and supabase-js then reports no error at all.
      if (this.options.head) return ok(null);
      return failed('PGRST205', `Could not find the table 'public.${table}' in the schema cache`);
    }
    if (db.state === 'closed' && table.startsWith('beta_')) {
      return this.options.head ? failed('', '') : failed('42501', `permission denied for table ${table}`);
    }

    if (this.action === 'insert') {
      const row: Row = { id: randomUUID(), created_at: db.now(), ...this.values };
      const isDuplicate = db.tables[table].some(
        (other) => other.upload_id === row.upload_id && other.event_type === row.event_type,
      );
      if (table === 'beta_events' && isDuplicate) {
        return failed('23505', 'duplicate key value violates unique constraint "beta_events_upload_id_event_type_key"');
      }
      db.tables[table].push(row);
      return this.shape([row]);
    }

    const matching = db.tables[table].filter((row) => this.filters.every((filter) => filter(row)));
    if (this.action === 'update') {
      for (const row of matching) Object.assign(row, this.values);
      return ok(null);
    }
    if (this.action === 'delete') {
      if (db.failDeletes) return failed('57014', 'canceling statement due to statement timeout');
      db.tables[table] = db.tables[table].filter((row) => !matching.includes(row));
      return ok(null);
    }
    if (this.options.head) return ok(null, this.options.count ? matching.length : null);
    return this.shape(matching.slice(0, this.max));
  }

  private shape(found: Row[]): Result {
    const wanted = this.columns.split(',').map((column) => column.trim());
    const data = found.map((row) =>
      this.columns === '*' ? row : Object.fromEntries(wanted.map((column) => [column, row[column]])),
    );
    if (this.rows === 'many') return ok(data);
    if (this.rows === 'one' && data.length !== 1) return failed('PGRST116', 'JSON object requested, multiple (or no) rows returned');
    return ok(data[0] ?? null);
  }
}

const ok = (data: unknown, count: number | null = null): Result => ({ data, error: null, count });
const failed = (code: string, message: string): Result => ({ data: null, error: { code, message }, count: null });
