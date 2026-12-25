/** Drives the stand-in over HTTP with the real @supabase/supabase-js, as the app does. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { listen } from '../services/http.mjs';
import { createSupabaseService } from '../services/supabase.mjs';
import { TABLES } from '../services/supabase-tables.mjs';

const KEY = 'local-service-key';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
/** As PostgREST writes now(): microseconds, without trailing zeros. */
const NOW = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{4,6}\+00:00$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PHOTO = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0x02, 0xff, 0xd9]);
const JPEG = { contentType: 'image/jpeg', upsert: true };

const quiet = { error() {} };
const cleanups = [];
let dataDir;
let server;
let supabase;

// Same options as src/lib/supabase/admin.ts.
const connect = (url, key = KEY) => createClient(url, key, { auth: { persistSession: false } });

async function start(dir, options = {}) {
  const service = createSupabaseService({ dataDir: dir, serviceKey: KEY, log: quiet, ...options });
  return listen([service], { log: quiet });
}

function newDataDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'supabase-test-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'data');
}

/** Run `use` with a client of a server that has its own data, empty unless `dir` is given. */
async function withServer(use, { dir = newDataDir(), ...options } = {}) {
  const own = await start(dir, options);
  try {
    return await use(connect(own.url), own);
  } finally {
    await own.close();
  }
}

async function ok(query) {
  const { data, error } = await query;
  assert.equal(error, null, error && JSON.stringify(error));
  return data;
}

async function fails(query, code) {
  const { data, error } = await query;
  assert.equal(error?.code, code, `expected ${code}, got ${JSON.stringify({ data, error })}`);
  return error;
}

const createOrder = async (values = {}) =>
  (await ok(supabase.from('orders').insert({ document_type: 'us_passport', ...values }).select('id').single())).id;
const getOrder = (id) => ok(supabase.from('orders').select('*').eq('id', id).single());
const setOrder = (id, values) => ok(supabase.from('orders').update(values).eq('id', id));
const photos = (client = supabase) => client.storage.from('photos');

/** A request exactly as written: fetch and URL would tidy up `..` before sending. */
function rawRequest(method, rawPath, headers = {}) {
  return new Promise((resolve, reject) => {
    http
      .request({ host: '127.0.0.1', port: server.port, method, path: rawPath, headers }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
      })
      .on('error', reject)
      .end(method === 'POST' ? PHOTO : undefined);
  });
}

before(async () => {
  dataDir = newDataDir();
  server = await start(dataDir);
  supabase = connect(server.url);
});

after(async () => {
  await server.close();
  for (const cleanup of cleanups) cleanup();
});

describe('schema', () => {
  const folder = new URL('../../supabase/migrations/', import.meta.url);
  const migrations = readdirSync(folder)
    .sort()
    .map((file) => readFileSync(new URL(file, folder), 'utf8').replace(/--.*$/gm, ''))
    .join('\n');
  /** [table, SQL, table, SQL, ...] in the order the migrations run. */
  const [, ...parts] = migrations.split(/(?:CREATE|ALTER) TABLE (?:IF NOT EXISTS )?(\w+)/);

  /** CHECK and UNIQUE rules, by the name Postgres gives them when the SQL does not. */
  function rulesIn(table, sql) {
    const tidy = (text) => text.replace(/\s+/g, ' ').trim();
    const rules = {};
    for (const [, name, rule] of sql.matchAll(/(?:CONSTRAINT (\w+)\s+)?CHECK \(((?:[^()]|\([^()]*\))*)\)/g)) {
      rules[name ?? `${table}_${/\w+/.exec(rule)[0]}_check`] = tidy(rule);
    }
    for (const [, columns] of sql.matchAll(/\bUNIQUE \(([^()]*)\)/g)) {
      rules[`${table}_${columns.split(', ').join('_')}_key`] = tidy(columns);
    }
    return rules;
  }

  test('has every CHECK and UNIQUE rule of supabase/migrations', () => {
    // A later rule with the same name replaces the earlier one, as the migrations do.
    const expected = {};
    for (let i = 0; i < parts.length; i += 2) {
      expected[parts[i]] = { ...expected[parts[i]], ...rulesIn(parts[i], parts[i + 1]) };
    }
    assert.equal(Object.values(expected).flatMap(Object.keys).length, 8, 'the migrations were parsed');

    const db = new DatabaseSync(path.join(dataDir, 'database.sqlite'), { readOnly: true });
    const actual = {};
    for (const table of Object.keys(TABLES)) {
      actual[table] = rulesIn(table, db.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(table).sql);
    }
    db.close();
    assert.deepEqual(actual, expected);
  });

  test('the migrations use nothing these comparisons would miss', () => {
    assert.doesNotMatch(migrations, /\b(UNIQUE INDEX|REFERENCES|TRIGGER|FUNCTION|DROP COLUMN|RENAME|ALTER COLUMN)\b/i);
  });

  test('has every column, type, default and NOT NULL of supabase/migrations', () => {
    const expected = {};
    for (let i = 0; i < parts.length; i += 2) {
      const columns = parts[i + 1].matchAll(/^\s*(?:ADD COLUMN IF NOT EXISTS\s+)?([a-z_]+)\s+([A-Z]+)\b(.*)$/gm);
      for (const [, name, type, rest] of columns) {
        const fallback = /DEFAULT ('[^']*'|\w+\(\)|\w+)/.exec(rest)?.[1] ?? null;
        (expected[parts[i]] ??= {})[name] = {
          type: type.toLowerCase(),
          required: /NOT NULL|PRIMARY KEY/.test(rest),
          fallback: fallback?.endsWith('()') ? 'computed' : fallback,
        };
      }
    }
    assert.equal(Object.keys(expected.orders).length, 31, 'the migrations were parsed');

    const db = new DatabaseSync(path.join(dataDir, 'database.sqlite'), { readOnly: true });
    const actual = {};
    for (const table of Object.keys(TABLES)) {
      actual[table] = {};
      for (const { name, notnull, dflt_value: value } of db.prepare(`PRAGMA table_info(${table})`).all()) {
        actual[table][name] = {
          type: TABLES[table][name][0],
          required: Boolean(notnull),
          fallback: value && /\(/.test(value) ? 'computed' : value,
        };
      }
    }
    db.close();
    assert.deepEqual(actual, expected);
  });

  test('CHECK constraints accept each allowed value and reject others with 23514', async () => {
    const id = await createOrder();
    const allowed = {
      review_type: ['human', 'ai'],
      review_status: ['awaiting_review', 'in_review', 'approved', 'rejected', 'reupload_approved', null],
      email_status: ['SENDING', 'SENT', 'FAILED', 'PENDING'],
    };
    for (const [column, values] of Object.entries(allowed)) {
      for (const value of values) await setOrder(id, { [column]: value });
      const error = await fails(supabase.from('orders').update({ [column]: 'nonsense' }).eq('id', id), '23514');
      assert.match(error.message, new RegExp(`"orders_${column}_check"`));
    }
    const review = { name: 'A', comment: 'B' };
    for (const rating of [1, 5]) await ok(supabase.from('reviews').insert({ ...review, rating }));
    for (const rating of [0, 6]) {
      assert.match((await fails(supabase.from('reviews').insert({ ...review, rating }), '23514')).message, /reviews_rating_check/);
    }
    await fails(supabase.from('reviews').insert({ ...review, rating: 5, status: 'spam' }), '23514');
  });
});

describe('every table', () => {
  // The least each table accepts. A new table needs a line here.
  const newRow = {
    orders: () => ({ document_type: 'us_passport' }),
    reviews: () => ({ name: 'Ana', rating: 5, comment: 'Good' }),
    beta_events: () => ({ upload_id: crypto.randomUUID(), event_type: 'uploaded', document_type: 'us_passport' }),
    beta_usage: () => ({ visitor_key: 'visitor', kind: 'photo' }),
  };
  const at = (hour) => `2026-05-01T0${hour}:00:00+00:00`;

  for (const table of Object.keys(TABLES)) {
    test(`${table}: insert one or many, filter, count, update, delete`, () =>
      withServer(async (db) => {
        const rows = () => db.from(table);

        const one = await rows().insert({ ...newRow[table](), created_at: at(1) });
        assert.deepEqual([one.data, one.error, one.status], [null, null, 201]);
        const many = await ok(
          rows().insert([2, 3].map((hour) => ({ ...newRow[table](), created_at: at(hour) }))).select('id, created_at'),
        );
        assert.deepEqual(many.map((row) => row.created_at), [at(2), at(3)]);
        assert.notEqual(many[0].id, many[1].id);

        const hours = async (filter) =>
          (await ok(filter(rows().select('created_at')).order('created_at'))).map((row) => Number(row.created_at.slice(12, 13)));
        assert.deepEqual(await hours((query) => query.eq('created_at', at(2))), [2]);
        assert.deepEqual(await hours((query) => query.neq('created_at', at(2))), [1, 3]);
        assert.deepEqual(await hours((query) => query.in('created_at', [at(1), at(3)])), [1, 3]);
        assert.deepEqual(await hours((query) => query.gt('created_at', at(2))), [3]);
        assert.deepEqual(await hours((query) => query.gte('created_at', at(2))), [2, 3]);
        assert.deepEqual(await hours((query) => query.lt('created_at', at(2))), [1]);
        assert.deepEqual(await hours((query) => query.lte('created_at', at(2))), [1, 2]);
        assert.deepEqual(await hours((query) => query.gte('created_at', at(2)).lt('created_at', at(3))), [2]);
        assert.deepEqual(await hours((query) => query.is('created_at', null)), []);
        assert.deepEqual(await hours((query) => query.not('created_at', 'is', null)), [1, 2, 3]);

        const head = await rows().select('id', { count: 'exact', head: true }).gte('created_at', at(2));
        assert.deepEqual([head.count, head.data, head.error, head.status], [2, null, null, 200]);
        const page = await rows().select('id', { count: 'exact' }).limit(2);
        assert.deepEqual([page.count, page.data.length, page.status], [3, 2, 206]);

        // Without a filter these would change every row.
        await fails(rows().update({ created_at: at(9) }), '21000');
        await fails(rows().delete(), '21000');
        assert.deepEqual(await hours((query) => query), [1, 2, 3]);

        const updated = await rows().update({ created_at: at(4) }, { count: 'exact' }).gt('created_at', at(1));
        assert.deepEqual([updated.data, updated.status, updated.count], [null, 204, 2]);
        const deleted = await rows().delete({ count: 'exact' }).eq('id', many[0].id);
        assert.deepEqual([deleted.data, deleted.status, deleted.count], [null, 204, 1]);
        assert.deepEqual(await ok(rows().delete().gt('created_at', at(1)).select('id')), [{ id: many[1].id }]);
        assert.deepEqual(await hours((query) => query), [1]);
      }));
  }

  test('NULL matches only "is null", as in Postgres', () =>
    withServer(async (db) => {
      const rows = () => db.from('reviews');
      const [none, some] = await ok(
        rows().insert([null, 'Oslo'].map((location) => ({ ...newRow.reviews(), location }))).select('id'),
      );
      const find = (filter) => ok(filter(rows().select('id')));
      assert.deepEqual(await find((query) => query.is('location', null)), [none]);
      assert.deepEqual(await find((query) => query.not('location', 'is', null)), [some]);
      assert.deepEqual(await find((query) => query.neq('location', 'Rome')), [some]);
      assert.deepEqual(await find((query) => query.not('location', 'in', '(Rome)')), [some]);
      assert.deepEqual(await find((query) => query.eq('location', null)), []);
    }));
});

describe('counting', () => {
  const visit = (visitor_key, values) => ({ visitor_key, kind: 'photo', ...values });

  test('one visitor in the last day, and 0 for a stranger', async () => {
    const hoursAgo = (hours) => new Date(Date.now() - hours * 3600_000).toISOString();
    await ok(
      supabase.from('beta_usage').insert([
        visit('ann', { created_at: hoursAgo(1) }),
        visit('ann', { created_at: hoursAgo(23) }),
        visit('ann', { created_at: hoursAgo(25) }),
        visit('ann', { created_at: hoursAgo(1), kind: 'upload' }),
        visit('bob', { created_at: hoursAgo(1) }),
      ]),
    );
    const used = async (visitor) => {
      const { count, error } = await supabase
        .from('beta_usage')
        .select('id', { count: 'exact', head: true })
        .eq('visitor_key', visitor)
        .eq('kind', 'photo')
        .gte('created_at', hoursAgo(24));
      assert.equal(error, null);
      return count;
    };
    assert.strictEqual(await used('ann'), 2);
    assert.strictEqual(await used('stranger'), 0);
  });

  // The insert and the count of recordUsage() in src/lib/beta/usage.ts.
  const recordUse = async (db, visitor_key) => {
    const signal = AbortSignal.timeout(3000);
    const { created_at } = await ok(
      db.from('beta_usage').insert({ visitor_key, kind: 'photo' }).select('id, created_at').abortSignal(signal).single(),
    );
    const upTo = async (time) => {
      const { count, error } = await db
        .from('beta_usage')
        .select('id', { count: 'exact', head: true })
        .eq('visitor_key', visitor_key)
        .eq('kind', 'photo')
        .lte('created_at', time)
        .abortSignal(signal)
        .retry(false);
      assert.equal(error, null);
      return count;
    };
    return { created_at, upTo, place: await upTo(created_at) };
  };

  test('simultaneous uses each see their own place in the queue', () =>
    withServer(async (db) => {
      const places = Array.from({ length: 15 }, (_, i) => i + 1);
      // Several rounds, because two inserts must land in the same millisecond to show a problem.
      for (let round = 0; round < 10; round++) {
        const uses = await Promise.all(places.map(() => recordUse(db, `visitor ${round}`)));
        assert.deepEqual(uses.map((use) => use.place).sort((a, b) => a - b), places);
      }
    }));

  test('cutting created_at to milliseconds misses the row itself, as on Supabase', async () => {
    const { created_at, upTo } = await recordUse(supabase, 'cut');
    assert.equal(await upTo(new Date(created_at).toISOString()), 0);
  });

  test('is null unless asked for', async () => {
    for (const options of [{}, { head: true }]) {
      const { count, error, status } = await supabase.from('beta_usage').select('id', options);
      assert.deepEqual([count, error, status], [null, null, 200]);
    }
  });

  test('a HEAD request gets the headers of the GET and no body', () =>
    withServer(async (db, { url }) => {
      await ok(db.from('beta_usage').insert([visit('a'), visit('a'), visit('b')]));
      const ask = async (method, query, prefer = 'count=exact') => {
        const response = await fetch(`${url}/rest/v1/beta_usage?${query}`, { method, headers: { apikey: KEY, prefer } });
        return [response.status, response.headers.get('content-range'), await response.text()];
      };
      assert.deepEqual(await ask('HEAD', 'select=kind'), [200, '0-2/3', '']);
      assert.deepEqual(await ask('HEAD', 'select=kind&limit=1'), [206, '0-0/3', '']);
      assert.deepEqual(await ask('HEAD', 'select=kind&visitor_key=eq.c'), [200, '*/0', '']);
      assert.deepEqual(await ask('HEAD', 'select=kind', ''), [200, '0-2/*', '']);
      assert.deepEqual(await ask('GET', 'select=kind&limit=1'), [206, '0-0/3', '[{"kind":"photo"}]']);
    }));

  test('a failed HEAD request is an error, and the log has the reason it cannot carry', async () => {
    const lines = [];
    await withServer(
      async (db) => {
        const { error, count, status } = await db.from('beta_usage').select('id', { count: 'exact', head: true }).eq('nope', 1);
        assert.ok(error);
        assert.deepEqual([count, status], [null, 400]);
      },
      { log: { error: (line) => lines.push(line) } },
    );
    assert.match(lines.join('\n'), /column beta_usage\.nope does not exist/);
  });

  test('reads stop at 1000 rows, as Supabase does by default, but count sees them all', () =>
    withServer(async (db) => {
      await ok(db.from('beta_usage').insert(Array.from({ length: 1001 }, () => visit('busy'))));
      for (const query of [
        db.from('beta_usage').select('id', { count: 'exact' }),
        db.from('beta_usage').select('id', { count: 'exact' }).limit(5000),
      ]) {
        const { data, count } = await query;
        assert.deepEqual([data.length, count], [1000, 1001]);
      }
    }));
});

describe('orders', () => {
  test('insert().select("id").single() applies the defaults, select("*") returns every column', async () => {
    // Same shape as POST /api/orders.
    const created = await ok(
      supabase
        .from('orders')
        .insert({
          document_type: 'us_passport',
          product_sku: 'digital_download',
          status: 'pending',
          review_type: 'human',
          review_status: null,
          customer_name: "Zoë O'Brien; DROP TABLE orders --",
          email: 'a+b@example.com',
          customer_phone: null,
        })
        .select('id')
        .single(),
    );
    assert.deepEqual(Object.keys(created), ['id']);
    assert.match(created.id, UUID);

    const order = await getOrder(created.id);
    assert.deepEqual(Object.keys(order).sort(), Object.keys(TABLES.orders).sort());
    assert.equal(order.customer_name, "Zoë O'Brien; DROP TABLE orders --");
    assert.equal(order.email, 'a+b@example.com');
    assert.equal(order.email_status, 'PENDING');
    assert.strictEqual(order.email_retry_count, 0);
    assert.strictEqual(order.compliance_data, null);
    assert.match(order.created_at, NOW);
    assert.equal(order.created_at, order.updated_at);
  });

  test('select with a column list returns only those columns', async () => {
    const id = await createOrder();
    const row = await ok(supabase.from('orders').select('id, status, pdf_url').eq('id', id).single());
    assert.deepEqual(row, { id, status: 'pending', pdf_url: null });
  });

  test('update without select returns nothing and changes only the matching row', async () => {
    const [id, other] = [await createOrder(), await createOrder()];
    const result = await supabase.from('orders').update({ status: 'paid' }).eq('id', id);
    assert.deepEqual([result.data, result.error, result.status], [null, null, 204]);
    assert.equal((await getOrder(id)).status, 'paid');
    assert.equal((await getOrder(other)).status, 'pending');
  });

  test('update of an unknown id is not an error', async () => {
    assert.equal(await setOrder(UNKNOWN_ID, { status: 'paid' }), null);
  });

  test('JSONB comes back as the same JSON', async () => {
    const id = await createOrder();
    const compliance = { passed: true, faceCount: 1, headHeightPercent: 61.5, eyesOpen: null, issues: ['a "quoted" é'], report: { axes: [] } };
    await setOrder(id, { compliance_data: compliance });
    assert.deepEqual((await getOrder(id)).compliance_data, compliance);
    await setOrder(id, { compliance_data: null });
    assert.strictEqual((await getOrder(id)).compliance_data, null);
  });

  test('timestamps come back in UTC, written as Supabase writes them', async () => {
    const id = await createOrder();
    for (const [sent, returned] of [
      ['2026-01-02T03:04:05.678Z', '2026-01-02T03:04:05.678+00:00'],
      ['2026-01-02T03:04:05.678901+00:00', '2026-01-02T03:04:05.678901+00:00'],
      ['2026-01-02 08:34:05.6+05:30', '2026-01-02T03:04:05.6+00:00'],
      ['2026-01-02T03:04:10.000Z', '2026-01-02T03:04:10+00:00'],
      ['2026-01-02T03:04:59.9999996Z', '2026-01-02T03:05:00+00:00'],
      ['2026-01-02', '2026-01-02T00:00:00+00:00'],
    ]) {
      await setOrder(id, { reviewed_at: sent });
      assert.equal((await getOrder(id)).reviewed_at, returned);
    }
    await fails(supabase.from('orders').update({ reviewed_at: 'soon' }).eq('id', id), '22007');
  });

  test('timestamps compare as times, however they are written', async () => {
    const id = await createOrder({ reviewed_at: '2026-01-02T03:04:05.678901Z' });
    const matches = async (operator, time) =>
      (await ok(supabase.from('orders').select('id').eq('id', id).filter('reviewed_at', operator, time))).length === 1;
    assert.equal(await matches('eq', '2026-01-02T04:04:05.678901+01:00'), true);
    assert.equal(await matches('gt', '2026-01-02T03:04:05.678Z'), true);
    assert.equal(await matches('lt', '2026-01-02T03:04:05.679Z'), true);
    assert.equal(await matches('lt', '2026-01-02T03:04:06Z'), true);
    assert.equal(await matches('gt', '2026-01-02T03:04:05Z'), true);
  });

  test('the admin list: eq + in + order newest first', async () => {
    const ids = [];
    for (const status of ['paid', 'fulfilled', 'processing', 'pending']) {
      ids.push(await createOrder({ product_sku: 'printed_ready', status }));
    }
    const rows = await ok(
      supabase
        .from('orders')
        .select('*')
        .eq('product_sku', 'printed_ready')
        .in('status', ['paid', 'processing', 'pending'])
        .order('created_at', { ascending: false }),
    );
    assert.deepEqual(rows.map((row) => row.id), [ids[3], ids[2], ids[0]]);
  });

  test('the cleanup query: in + lt + not is null', async () => {
    const hoursAgo = (hours) => new Date(Date.now() - hours * 3600_000).toISOString();
    const make = (values) => createOrder({ status: 'paid', photo_original_url: 'x', updated_at: hoursAgo(49), ...values });
    const old = await make({});
    await make({ updated_at: hoursAgo(47) });
    await make({ photo_original_url: null });
    await make({ status: 'pending' });
    const rows = await ok(
      supabase
        .from('orders')
        .select('id, photo_original_url')
        .in('status', ['fulfilled', 'paid'])
        .lt('updated_at', hoursAgo(48))
        .not('photo_original_url', 'is', null),
    );
    assert.deepEqual(rows, [{ id: old, photo_original_url: 'x' }]);
  });

  test('the email retry queries: stale reclaim, then failed rows with nulls first and a limit', async () => {
    const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
    const stale = await createOrder({ email_status: 'SENDING', last_email_attempt_at: minutesAgo(11) });
    const fresh = await createOrder({ email_status: 'SENDING', last_email_attempt_at: minutesAgo(1) });
    await ok(
      supabase
        .from('orders')
        .update({ email_status: 'FAILED', updated_at: new Date().toISOString() })
        .eq('email_status', 'SENDING')
        .lt('last_email_attempt_at', minutesAgo(10)),
    );
    assert.equal((await getOrder(stale)).email_status, 'FAILED');
    assert.equal((await getOrder(fresh)).email_status, 'SENDING');

    const never = await createOrder({ email_status: 'FAILED' });
    await createOrder({ email_status: 'FAILED', email_retry_count: 5 });
    const failed = (limit) =>
      ok(
        supabase
          .from('orders')
          .select('*')
          .eq('email_status', 'FAILED')
          .lt('email_retry_count', 5)
          .order('last_email_attempt_at', { ascending: true, nullsFirst: true })
          .limit(limit),
      );
    assert.deepEqual((await failed(50)).map((row) => row.id), [never, stale]);
    assert.deepEqual((await failed(1)).map((row) => row.id), [never]);
  });
});

describe('the delivery-email claim (src/lib/email-delivery.ts)', () => {
  const claim = (client, id) =>
    client
      .from('orders')
      .update({ email_status: 'SENDING', last_email_attempt_at: new Date().toISOString() })
      .eq('id', id)
      .in('email_status', ['PENDING', 'FAILED'])
      .lt('email_retry_count', 5)
      .select('id')
      .maybeSingle();

  test('only one of many concurrent claims wins', async () => {
    const id = await createOrder();
    const claims = await Promise.all(Array.from({ length: 10 }, () => ok(claim(connect(server.url), id))));
    assert.deepEqual(claims.filter(Boolean), [{ id }]);
    assert.equal(claims.filter((claimed) => claimed === null).length, 9);
  });

  test('only one wins across two servers sharing the same data', async () => {
    const second = await start(dataDir);
    try {
      const id = await createOrder();
      const claims = await Promise.all([server, second].map(({ url }) => ok(claim(connect(url), id))));
      assert.deepEqual(claims.filter(Boolean), [{ id }]);
    } finally {
      await second.close();
    }
  });

  test('a failed send can be claimed again until the retry cap', async () => {
    const id = await createOrder({ email_status: 'FAILED', email_retry_count: 4 });
    assert.deepEqual(await ok(claim(supabase, id)), { id });
    await setOrder(id, { email_status: 'FAILED', email_retry_count: 5 });
    assert.equal(await ok(claim(supabase, id)), null);
  });
});

describe('reviews', () => {
  test('submit, moderate, list', async () => {
    const review = { name: 'Ana', location: null, document_type: null, rating: 4, comment: 'Good, (really) "good"', status: 'pending' };
    assert.equal(await ok(supabase.from('reviews').insert(review)), null);

    let query = supabase.from('reviews').select('*').order('created_at', { ascending: false }).limit(200);
    query = query.eq('status', 'pending');
    const saved = (await ok(query)).find((row) => row.name === 'Ana');
    assert.strictEqual(saved.rating, 4);

    await ok(supabase.from('reviews').update({ status: 'approved' }).eq('id', saved.id));
    const approved = await ok(
      supabase
        .from('reviews')
        .select('id, name, location, document_type, rating, comment, created_at')
        .eq('status', 'approved')
        .order('created_at', { ascending: false })
        .limit(60),
    );
    const { status, ...visible } = { ...saved };
    assert.deepEqual(approved, [visible]);
  });
});

describe('beta events', () => {
  const events = () => supabase.from('beta_events');
  const newEvent = (values) => ({
    upload_id: crypto.randomUUID(),
    event_type: 'uploaded',
    document_type: 'us_passport',
    ...values,
  });
  const countOf = async (upload_id) =>
    (await events().select('id', { count: 'exact', head: true }).eq('upload_id', upload_id)).count;

  test('of many simultaneous claims only the first is inserted', async () => {
    const claim = newEvent({ event_type: 'team_emailed' });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        connect(server.url)
          .from('beta_events')
          // The same id in capitals is the same id to Postgres.
          .insert(i % 2 ? claim : { ...claim, upload_id: claim.upload_id.toUpperCase() }),
      ),
    );
    const errors = results.map((result) => result.error).filter(Boolean);
    assert.deepEqual(errors.map((error) => error.code), Array(9).fill('23505'));
    assert.match(errors[0].message, /"beta_events_upload_id_event_type_key"/);
    assert.equal(results.filter((result) => result.status === 409).length, 9);
    assert.equal(await countOf(claim.upload_id), 1);

    // Another event of the same upload, or the same event of another upload, is not a repeat.
    await ok(events().insert({ ...claim, event_type: 'uploaded' }));
    await ok(events().insert({ ...claim, upload_id: crypto.randomUUID() }));
  });

  test('a released claim can be taken again (emailTeam() in src/lib/beta/record.ts)', async () => {
    const claim = { upload_id: crypto.randomUUID(), event_type: 'team_emailed' };
    const take = () => events().insert({ ...claim, document_type: 'us_passport', is_team: false });
    await ok(events().insert(newEvent({ upload_id: claim.upload_id })));
    await ok(take());
    await fails(take(), '23505');
    await ok(events().delete().match(claim));
    assert.equal(await countOf(claim.upload_id), 1, 'only the claim is removed');
    await ok(take());
  });

  test('the upload an outcome belongs to can be looked up', async () => {
    const { upload_id } = newEvent();
    const find = () => ok(events().select('is_team').eq('upload_id', upload_id).eq('event_type', 'uploaded').maybeSingle());
    assert.equal(await find(), null);
    await ok(events().insert(newEvent({ upload_id, is_team: true })));
    await ok(events().insert(newEvent({ upload_id, event_type: 'downloaded' })));
    assert.deepEqual(await find(), { is_team: true });
  });

  test('the admin counts: type, team, time and document together (src/lib/beta/stats.ts)', () =>
    withServer(async (db) => {
      const midnight = new Date(new Date().setUTCHours(0, 0, 0, 0)).toISOString();
      await ok(
        db.from('beta_events').insert([
          newEvent({ is_team: false, created_at: midnight }),
          newEvent({ is_team: false, created_at: '2020-01-01T00:00:00Z' }),
          newEvent({ is_team: false, created_at: midnight, document_type: 'ca_passport' }),
          newEvent({ is_team: true, created_at: midnight }),
          newEvent({ is_team: false, created_at: midnight, event_type: 'rejected' }),
        ]),
      );
      assert.equal((await ok(db.from('beta_events').select('id').limit(1))).length, 1);
      const count = async (narrow) => {
        const query = db
          .from('beta_events')
          .select('id', { count: 'exact', head: true })
          .eq('event_type', 'uploaded')
          .eq('is_team', false);
        return (await narrow(query)).count;
      };
      assert.equal(await count((query) => query), 3);
      assert.equal(await count((query) => query.gte('created_at', midnight)), 2);
      assert.equal(await count((query) => query.eq('document_type', 'ca_passport')), 1);
    }));

  test('is_team is a real boolean in both directions', async () => {
    const { upload_id } = newEvent();
    await ok(events().insert(newEvent({ upload_id, event_type: 'uploaded', is_team: true })));
    await ok(events().insert(newEvent({ upload_id, event_type: 'rejected', is_team: false })));
    await ok(events().insert(newEvent({ upload_id, event_type: 'failed' })));

    const mine = (columns) => events().select(columns).eq('upload_id', upload_id);
    assert.deepEqual(await ok(mine('event_type, is_team').order('event_type')), [
      { event_type: 'failed', is_team: false },
      { event_type: 'rejected', is_team: false },
      { event_type: 'uploaded', is_team: true },
    ]);
    const types = async (filter) => (await ok(filter(mine('event_type')).order('event_type'))).map((row) => row.event_type);
    assert.deepEqual(await types((query) => query.eq('is_team', true)), ['uploaded']);
    assert.deepEqual(await types((query) => query.eq('is_team', false)), ['failed', 'rejected']);
    assert.deepEqual(await types((query) => query.neq('is_team', true)), ['failed', 'rejected']);
    assert.deepEqual(await types((query) => query.in('is_team', [true, false])), ['failed', 'rejected', 'uploaded']);
    assert.deepEqual(await types((query) => query.is('is_team', true)), ['uploaded']);

    const change = (is_team) => events().update({ is_team }).eq('upload_id', upload_id).eq('event_type', 'failed');
    assert.deepEqual(await ok(change(true).select('is_team').single()), { is_team: true });
    await fails(change('maybe'), '22P02');
    await fails(change(2), '22P02');
    await fails(change(null), '23502');
  });

  test('bad values use Postgres codes', async () => {
    for (const upload_id of ['', 'photo-1', '12345678-1234-1234-1234-12345678901', 42]) {
      await fails(events().insert(newEvent({ upload_id })), '22P02');
      await fails(events().select('id').eq('upload_id', upload_id), '22P02');
    }
    assert.match((await fails(events().insert(newEvent({ event_type: 'spam' })), '23514')).message, /"beta_events_event_type_check"/);
    const usage = supabase.from('beta_usage').insert({ visitor_key: 'x', kind: 'spam' });
    assert.match((await fails(usage, '23514')).message, /"beta_usage_kind_check"/);
    for (const column of ['upload_id', 'event_type', 'document_type']) {
      assert.match((await fails(events().insert(newEvent({ [column]: null })), '23502')).message, new RegExp(`"${column}"`));
    }
  });

  test('an array is inserted completely or not at all', async () => {
    const [first, second] = [newEvent(), newEvent()];
    for (const [bad, code] of [
      [first, '23505'],
      [newEvent({ event_type: 'spam' }), '23514'],
      [newEvent({ upload_id: 'photo-1' }), '22P02'],
      [newEvent({ document_type: null }), '23502'],
      [newEvent({ nope: 1 }), 'PGRST204'],
    ]) {
      await fails(events().insert([first, second, bad]), code);
      assert.equal(await countOf(first.upload_id), 0, code);
    }
    const { count, data } = await events().insert([first, second], { count: 'exact' }).select('upload_id, is_team');
    assert.equal(count, 2);
    assert.deepEqual(data, [first, second].map(({ upload_id }) => ({ upload_id, is_team: false })));
    const times = await ok(events().select('created_at').in('upload_id', [first.upload_id, second.upload_id]));
    assert.equal(times[0].created_at, times[1].created_at, 'one now() for the whole array, as in Postgres');
  });

  test('in an array, a key only some rows have is NULL in the others, as on Supabase', async () => {
    // Not the default: this would pass locally and fail on the live site if it were.
    await fails(events().insert([newEvent({ is_team: true }), newEvent()]), '23502');
    await fails(events().insert([newEvent({ is_team: undefined })]), '23502');
    await ok(events().insert(newEvent({ is_team: undefined })));

    const review = { name: 'Ana', rating: 5, comment: 'Good' };
    const saved = await ok(supabase.from('reviews').insert([{ ...review, location: 'Oslo' }, review]).select('location'));
    assert.deepEqual(saved, [{ location: 'Oslo' }, { location: null }]);
  });

  test('an empty array does nothing, an empty row misses its required columns', async () => {
    const { data, error, count } = await events().insert([], { count: 'exact' }).select();
    assert.deepEqual([data, error, count], [[], null, 0]);
    await fails(events().insert({}), '23502');
    await fails(events().insert([{}]), '23502');
  });
});

describe('deleting', () => {
  test('removes only the matching rows and returns them when asked', async () => {
    const compliance_data = { passed: true };
    const [id, other] = [await createOrder({ compliance_data }), await createOrder()];
    assert.deepEqual(await ok(supabase.from('orders').delete().eq('id', id).select('id, compliance_data').single()), { id, compliance_data });
    assert.equal(await ok(supabase.from('orders').select('id').eq('id', id).maybeSingle()), null);
    assert.equal((await getOrder(other)).id, other);
    assert.deepEqual(await ok(supabase.from('orders').delete().eq('id', id).select()), []);
  });

  test('is undone when .single() fails', async () => {
    const ids = [await createOrder(), await createOrder()];
    await fails(supabase.from('orders').delete().in('id', ids).select('id').single(), 'PGRST116');
    assert.equal((await ok(supabase.from('orders').select('id').in('id', ids))).length, 2);
  });
});

describe('database errors', () => {
  test('.single() with no rows is PGRST116, with .maybeSingle() it is null', async () => {
    const query = () => supabase.from('orders').select('*').eq('id', UNKNOWN_ID);
    const { status } = await query().single();
    assert.equal(status, 406);
    await fails(query().single(), 'PGRST116');
    assert.equal(await ok(query().maybeSingle()), null);
  });

  test('an update that fails .single() is undone', async () => {
    const [a, b] = [await createOrder(), await createOrder()];
    await fails(supabase.from('orders').update({ status: 'paid' }).in('id', [a, b]).select('id').single(), 'PGRST116');
    assert.equal((await getOrder(a)).status, 'pending');
  });

  test('bad values use Postgres codes', async () => {
    const orders = () => supabase.from('orders');
    await fails(orders().select('*').eq('id', 'not-a-uuid').single(), '22P02');
    await fails(orders().update({ status: 'paid' }).eq('id', "x' OR '1'='1"), '22P02');
    await fails(orders().select('*').lt('email_retry_count', 'many'), '22P02');
    await fails(orders().insert({ status: 'pending' }), '23502');
    await fails(orders().insert({ document_type: 'x', product_sku: null }), '23502');
    await fails(orders().insert({ document_type: 'x', email_retry_count: 1.5 }), '22P02');
    await fails(orders().insert({ document_type: 'x', email_retry_count: 3e9 }), '22003');
    const id = await createOrder();
    await fails(orders().insert({ id, document_type: 'x' }), '23505');
  });

  test('unknown tables and columns are named', async () => {
    const id = await createOrder();
    assert.match((await fails(supabase.from('users').select('*'), 'PGRST205')).message, /users/);
    await fails(supabase.from('storage_objects').select('*'), 'PGRST205');
    await fails(supabase.from('__proto__').select('*'), 'PGRST205');
    for (const query of [
      supabase.from('orders').select('id, nope'),
      supabase.from('orders').select('id').eq('nope', 1),
      supabase.from('orders').select('id').order('nope'),
      supabase.from('orders').update({ status: 'paid' }).eq('nope', 1),
      supabase.from('orders').delete().eq('nope', 1),
    ]) {
      assert.match((await fails(query, '42703')).message, /nope/);
    }
    assert.match((await fails(supabase.from('orders').update({ nope: 1 }).eq('id', id), 'PGRST204')).message, /nope/);
  });

  test('anything not implemented is refused by name and changes nothing', async () => {
    const id = await createOrder();
    const orders = () => supabase.from('orders');
    const update = (options) => orders().update({ status: 'failed' }, options);
    const refused = {
      ilike: update().ilike('status', '%'),
      'eq\\(any\\)': update().filter('status', 'eq(any)', '{pending}'),
      '"or"': update().or(`id.eq.${id}`),
      'limit on UPDATE': update().eq('id', id).limit(1),
      'limit on DELETE': orders().delete().eq('id', id).limit(1),
      'filters, order or limit on INSERT': orders().insert({ document_type: 'x' }).eq('id', id),
      'array of rows': orders().update([{ status: 'failed' }]).eq('id', id),
      'no columns': orders().update({}).eq('id', id),
      'count=planned': orders().select('id', { count: 'planned' }),
      'count=estimated': orders().select('id', { count: 'estimated' }),
      'missing=default': orders().insert([{ document_type: 'x' }], { defaultToNull: false }),
      'tx=rollback': update().eq('id', id).rollback(),
      '"cs" on the jsonb': orders().select('id').contains('compliance_data', { passed: true }),
      offset: orders().select('id').range(0, 9),
      embedding: orders().select('id, reviews(*)'),
      'text/csv': orders().select('id').csv(),
      'resolution=merge-duplicates': orders().upsert({ id, document_type: 'x' }),
    };
    for (const [name, query] of Object.entries(refused)) {
      const result = await query;
      assert.equal(result.status, 400, name);
      assert.match((await fails(Promise.resolve(result), 'LOCAL_UNSUPPORTED')).message, new RegExp(name));
    }
    await fails(supabase.rpc('anything'), 'PGRST205');
    assert.equal((await getOrder(id)).status, 'pending');
  });

  test('in() handles quoted, empty and malformed lists', async () => {
    const id = await createOrder({ customer_name: 'Lee, Ann (Dr.)' });
    const find = (names) => ok(supabase.from('orders').select('id').in('customer_name', names));
    assert.deepEqual(await find(['nobody', 'Lee, Ann (Dr.)']), [{ id }]);
    assert.deepEqual(await find([]), []);
    await fails(supabase.from('orders').select('id').filter('status', 'in', '(paid'), 'PGRST100');
    await fails(supabase.from('orders').select('id').filter('status', 'in', '(a)b)'), 'PGRST100');
  });
});

describe('storage', () => {
  test('upload, overwrite, download, remove', async () => {
    const id = await createOrder();
    const file = `orders/${id}/original.jpg`;
    const first = await ok(photos().upload(file, PHOTO, JPEG));
    assert.match(first.id, UUID);
    assert.equal(first.path, file);
    assert.equal(first.fullPath, `photos/${file}`);

    const larger = Buffer.alloc(3_000_000, 7);
    assert.equal((await ok(photos().upload(file, larger, JPEG))).id, first.id);
    const blob = await ok(photos().download(file));
    assert.equal(blob.type, 'image/jpeg');
    assert.ok(Buffer.from(await blob.arrayBuffer()).equals(larger));

    const pdf = `orders/${id}/print.pdf`;
    await ok(photos().upload(pdf, PHOTO, { contentType: 'application/pdf', upsert: true }));
    assert.equal((await ok(photos().download(pdf))).type, 'application/pdf');

    // Like the cleanup job: some of the files never existed.
    const removed = await ok(photos().remove([file, pdf, `orders/${id}/preview.jpg`]));
    assert.deepEqual(removed.map((object) => object.name), [file, pdf]);
    assert.equal(existsSync(path.join(dataDir, 'storage/photos', file)), false);
    assert.equal((await photos().download(file)).error.statusCode, '404');
    assert.deepEqual(readdirSync(path.join(dataDir, 'storage/.uploads')), []);
  });

  test('without upsert an existing file is kept', async () => {
    await ok(photos().upload('keep.jpg', PHOTO, { contentType: 'image/jpeg' }));
    const { error } = await photos().upload('keep.jpg', Buffer.from('other'), { contentType: 'image/jpeg' });
    assert.equal(error.statusCode, '409');
    assert.ok(Buffer.from(await (await ok(photos().download('keep.jpg'))).arrayBuffer()).equals(PHOTO));
  });

  test('files, folders, database and signing key are private to this user', async () => {
    await ok(photos().upload('modes/a.jpg', PHOTO, JPEG));
    const mode = (name) => (statSync(path.join(dataDir, name)).mode & 0o777).toString(8);
    for (const folder of ['', 'storage', 'storage/photos', 'storage/photos/modes']) assert.equal(mode(folder), '700', folder);
    for (const file of ['database.sqlite', 'storage-signing.key', 'storage/photos/modes/a.jpg']) assert.equal(mode(file), '600', file);
  });

  test('other buckets, types and features are refused', async () => {
    assert.match((await supabase.storage.from('other').upload('a.jpg', PHOTO, JPEG)).error.message, /Bucket not found/);
    assert.equal((await photos().upload('a.html', '<script>', { contentType: 'text/html' })).error.statusCode, '415');
    for (const attempt of [
      photos().upload('a.jpg', new Blob([PHOTO]), JPEG),
      photos().update('a.jpg', PHOTO, JPEG),
      photos().list('orders'),
      photos().createSignedUrls(['a.jpg'], 60),
      photos().move('a.jpg', 'b.jpg'),
      photos().download('a.jpg', { transform: { width: 10 } }),
      supabase.storage.createBucket('x'),
    ]) {
      assert.match((await attempt).error.message, /does not implement/);
    }
  });

  test('no path reaches outside the bucket', async () => {
    writeFileSync(path.join(dataDir, 'outside.jpg'), 'secret');
    const before = readdirSync(dataDir).sort();
    const auth = { authorization: `Bearer ${KEY}`, 'content-type': 'image/jpeg', 'x-upsert': 'true' };
    const attacks = [
      '../../outside.jpg',
      '..%2f..%2foutside.jpg',
      '%2e%2e%2f%2e%2e%2foutside.jpg',
      '%252e%252e%252f%252e%252e%252foutside.jpg',
      'a/..%2f..%2f..%2foutside.jpg',
      '..%5c..%5coutside.jpg',
      '%2fetc%2fpasswd',
      '/etc/passwd',
      'a%00.jpg',
      'a%ZZ.jpg',
      'a//b.jpg',
      '.',
      `${'a'.repeat(300)}.jpg`,
      '',
    ];
    for (const attack of attacks) {
      for (const method of ['GET', 'POST']) {
        const { status, body } = await rawRequest(method, `/storage/v1/object/photos/${attack}`, auth);
        assert.ok(status >= 400 && status < 500, `${method} ${attack} gave ${status} ${body}`);
        assert.doesNotMatch(body, /secret/);
      }
      const signed = await rawRequest('GET', `/storage/v1/object/sign/photos/${attack}?token=x.y`);
      assert.ok(signed.status >= 400 && signed.status < 500, attack);
    }
    for (const key of ['../../outside.jpg', '/etc/passwd', 'a\0.jpg', 42]) {
      assert.match((await photos().remove(['keep.jpg', key])).error.message, /Invalid key/);
    }
    assert.ok((await photos().download('keep.jpg')).data, 'a refused remove deletes nothing');
    assert.deepEqual(readdirSync(dataDir).sort(), before);
    assert.equal(readFileSync(path.join(dataDir, 'outside.jpg'), 'utf8'), 'secret');
  });
});

describe('signed URLs', () => {
  const FILE = 'orders/signed/processed.jpg';
  before(() => ok(photos().upload(FILE, PHOTO, JPEG)));

  test('work without a key, with and without a download name', async () => {
    const { signedUrl } = await ok(photos().createSignedUrl(FILE, 300, { download: 'passport-photo-1234.jpg' }));
    assert.ok(signedUrl.startsWith(`${server.url}/storage/v1/object/sign/photos/${FILE}?token=`));
    const response = await fetch(signedUrl);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.match(response.headers.get('content-disposition'), /^attachment; filename=passport-photo-1234\.jpg;/);
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(PHOTO));

    const inline = await fetch((await ok(photos().createSignedUrl(FILE, 300))).signedUrl);
    assert.equal(inline.status, 200);
    assert.equal(inline.headers.get('content-disposition'), null);
  });

  test('a download name cannot add headers', async () => {
    const { signedUrl } = await ok(photos().createSignedUrl(FILE, 300));
    const response = await fetch(`${signedUrl}&download=${encodeURIComponent('a"\r\nx-evil: 1;.jpg')}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-evil'), null);
  });

  test('expire', async (t) => {
    const { signedUrl } = await ok(photos().createSignedUrl(FILE, 300));
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 299_000 });
    assert.equal((await fetch(signedUrl)).status, 200);
    t.mock.timers.tick(1_000);
    const expired = await fetch(signedUrl);
    assert.equal(expired.status, 400);
    assert.match((await expired.json()).message, /"exp" claim/);
  });

  test('stop working when changed in any way', async () => {
    await ok(photos().upload('orders/other/processed.jpg', PHOTO, JPEG));
    const { signedUrl } = await ok(photos().createSignedUrl(FILE, 300));
    const url = new URL(signedUrl);
    const [payload, signature] = url.searchParams.get('token').split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url'));
    const forged = Buffer.from(JSON.stringify({ ...claims, expires: claims.expires + 1 })).toString('base64url');
    const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
    const withToken = (token) => `${url.origin}${url.pathname}?token=${token}`;
    for (const changed of [
      signedUrl.replace('orders/signed', 'orders/other'),
      withToken(`${forged}.${signature}`),
      withToken(`${payload}.${flipped}`),
      withToken(`${payload}.`),
      withToken(payload),
      withToken(''),
      `${url.origin}${url.pathname}`,
    ]) {
      const response = await fetch(changed);
      assert.equal(response.status, 400, changed);
      await response.arrayBuffer();
    }
  });

  test('need an existing file and a sensible lifetime', async () => {
    assert.match((await photos().createSignedUrl('orders/none.jpg', 300)).error.message, /Object not found/);
    for (const seconds of [0, -1, 1.5, '300']) {
      assert.match((await photos().createSignedUrl(FILE, seconds)).error.message, /expiresIn/);
    }
  });
});

describe('access', () => {
  const urls = () => [`${server.url}/rest/v1/orders?select=id`, `${server.url}/storage/v1/object/photos/keep.jpg`];

  test('requests need the service key', async () => {
    for (const url of urls()) {
      for (const headers of [{}, { apikey: 'wrong' }, { authorization: 'Bearer wrong' }, { apikey: KEY, authorization: 'Bearer wrong' }]) {
        const response = await fetch(url, { headers });
        assert.equal(response.status, 401);
        await response.arrayBuffer();
      }
      for (const headers of [{ apikey: KEY }, { authorization: `Bearer ${KEY}` }]) {
        const response = await fetch(url, { headers });
        assert.equal(response.status, 200);
        await response.arrayBuffer();
      }
    }
    const intruder = connect(server.url, 'wrong');
    assert.match((await intruder.from('orders').select('*')).error.message, /Invalid API key/);
    assert.equal((await photos(intruder).createSignedUrl('keep.jpg', 60)).error.statusCode, '401');
    const publicUrl = photos().getPublicUrl('keep.jpg').data.publicUrl;
    assert.equal((await fetch(publicUrl)).status, 401);
  });

  test('without a configured serviceKey any non-empty key works', async () => {
    const open = await start(newDataDir(), { serviceKey: undefined });
    try {
      assert.deepEqual(await ok(connect(open.url, 'anything').from('orders').select('*')), []);
      assert.equal((await fetch(`${open.url}/rest/v1/orders`)).status, 401);
    } finally {
      await open.close();
    }
  });
});

test('a database from before the beta tables gains them and loses nothing', async () => {
  const dir = newDataDir();
  const everything = async (db) => ({
    orders: await ok(db.from('orders').select('*')),
    reviews: await ok(db.from('reviews').select('*')),
    photo: Buffer.from(await (await ok(photos(db).download('a.jpg'))).arrayBuffer()),
  });
  const earlier = await withServer(
    async (db) => {
      await ok(db.from('orders').insert({ document_type: 'us_passport', compliance_data: { passed: true }, email_retry_count: 3 }));
      await ok(db.from('reviews').insert({ name: 'Ana', rating: 4, comment: 'Good' }));
      await ok(photos(db).upload('a.jpg', PHOTO, JPEG));
      return everything(db);
    },
    { dir },
  );
  assert.equal(earlier.orders.length + earlier.reviews.length, 2);
  const file = new DatabaseSync(path.join(dir, 'database.sqlite'));
  file.exec('DROP TABLE beta_events; DROP TABLE beta_usage');
  file.close();

  const event = { upload_id: crypto.randomUUID(), event_type: 'team_emailed', document_type: 'us_passport' };
  await withServer(
    async (db) => {
      assert.deepEqual(await everything(db), earlier);
      await ok(db.from('beta_events').insert(event));
      await ok(db.from('beta_usage').insert({ visitor_key: 'v', kind: 'photo' }));
    },
    { dir },
  );
  // Opened once more: the new tables are kept too, rules included.
  await withServer(
    async (db) => {
      assert.deepEqual(await everything(db), earlier);
      await fails(db.from('beta_events').insert(event), '23505');
      assert.equal((await db.from('beta_usage').select('id', { count: 'exact', head: true })).count, 1);
    },
    { dir },
  );
});

test('a database made before a column existed gains it and keeps its rows', async () => {
  const dir = newDataDir();
  await (await start(dir)).close();
  const old = new DatabaseSync(path.join(dir, 'database.sqlite'));
  old.exec("ALTER TABLE beta_events DROP COLUMN is_team; ALTER TABLE orders DROP COLUMN pickup_time");
  old.exec("INSERT INTO orders (document_type) VALUES ('us_passport')");
  old.close();

  const upgraded = await start(dir);
  try {
    const orders = await ok(connect(upgraded.url).from('orders').select('document_type, pickup_time'));
    assert.deepEqual(orders, [{ document_type: 'us_passport', pickup_time: null }]);
    assert.deepEqual(await ok(connect(upgraded.url).from('beta_events').select('is_team')), []);
  } finally {
    await upgraded.close();
  }
});

test('times in a database that kept only milliseconds are rewritten in the current format', async () => {
  const dir = newDataDir();
  await (await start(dir)).close();
  const old = new DatabaseSync(path.join(dir, 'database.sqlite'));
  old.exec("INSERT INTO beta_usage (visitor_key, kind, created_at) VALUES ('v', 'photo', '2026-01-02T03:04:05.678Z')");
  old.exec("INSERT INTO beta_usage (visitor_key, kind) VALUES ('by hand', 'photo')");
  old.close();

  const check = async (db) => {
    const time = '2026-01-02T03:04:05.678+00:00';
    const usage = () => db.from('beta_usage').select('created_at');
    assert.deepEqual(await ok(usage().eq('created_at', time)), [{ created_at: time }]);
    assert.deepEqual(await ok(usage().lt('created_at', '2026-01-02T03:04:05.678001Z')), [{ created_at: time }]);
    const [{ created_at: byHand }] = await ok(usage().eq('visitor_key', 'by hand'));
    assert.ok(Math.abs(Date.now() - new Date(byHand)) < 60_000);
  };
  await withServer(check, { dir });
  await withServer(check, { dir }); // already rewritten, so left alone
});

test('orders, photos and signed links survive a restart', async () => {
  const dir = newDataDir();
  const first = await start(dir);
  const { id } = await ok(connect(first.url).from('orders').insert({ document_type: 'ca_passport' }).select('*').single());
  await ok(photos(connect(first.url)).upload('a.jpg', PHOTO, JPEG));
  const { signedUrl } = await ok(photos(connect(first.url)).createSignedUrl('a.jpg', 300));
  await first.close();

  const second = await start(dir);
  try {
    assert.equal((await ok(connect(second.url).from('orders').select('*').eq('id', id).single())).document_type, 'ca_passport');
    const response = await fetch(signedUrl.replace(first.url, second.url));
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(PHOTO));
  } finally {
    await second.close();
  }
});
