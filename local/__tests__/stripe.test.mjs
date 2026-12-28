import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import Stripe from 'stripe';
import { listen } from '../services/http.mjs';
import { createStripeService } from '../services/stripe.mjs';

const webhookSecret = 'whsec_local_test_secret';
const quiet = { info() {}, error() {} };
let dataDir, server, stripe, website, webhookUrl;

/** What the pretend website received, and how it should answer next. */
let deliveries, answer;

before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'local-stripe-'));

  website = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    deliveries.push({ body: Buffer.concat(chunks).toString(), signature: req.headers['stripe-signature'] });
    await new Promise((resolve) => setTimeout(resolve, 30)); // Long enough for a double click to overlap.
    res.writeHead(answer.status, answer.headers).end(answer.body);
  });
  await new Promise((resolve) => website.listen(0, '127.0.0.1', resolve));
  webhookUrl = `http://127.0.0.1:${website.address().port}/api/webhooks/stripe`;

  server = await listen([createStripeService({ dataDir, webhookSecret, webhookUrl, log: quiet })], { log: quiet });
  // The same options src/lib/stripe.ts uses, including the port as text.
  const { hostname, port } = new URL(server.url);
  stripe = new Stripe('sk_test_local', { apiVersion: '2025-02-24.acacia', host: hostname, port, protocol: 'http' });
});

after(async () => {
  await server.close();
  website.close();
  await rm(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  deliveries = [];
  answer = { status: 200, body: '{"ok":true}' };
});

const order = {
  mode: 'payment',
  payment_method_types: ['card'],
  line_items: [{ price_data: { currency: 'usd', product_data: { name: 'Digital & Download <b>' }, unit_amount: 99 }, quantity: 1 }],
  customer_email: 'ana+test@example.com',
  metadata: { orderId: '1f0c', 'odd key': 'a=b&c', __proto__x: 'safe' },
  success_url: 'http://localhost:3000/order-confirmation?orderId=1f0c&session_id={CHECKOUT_SESSION_ID}',
  cancel_url: 'http://localhost:3000/checkout?orderId=1f0c&back=1',
};
const checkout = (overrides) => stripe.checkout.sessions.create({ ...order, ...overrides });
const pay = (id) => fetch(`${server.url}/pay/${id}`, { method: 'POST', redirect: 'manual' });
const view = async (id) => (await fetch(`${server.url}/pay/${id}`)).text();
const successUrl = (id) => order.success_url.replace('{CHECKOUT_SESSION_ID}', id);

test('creates a session from nested form fields and reads it back', async () => {
  const session = await checkout();
  assert.match(session.id, /^cs_test_/);
  assert.equal(session.url, `${server.url}/pay/${session.id}`);
  assert.equal(session.amount_total, 99);
  assert.equal(session.currency, 'usd');
  assert.equal(session.payment_status, 'unpaid');
  assert.equal(session.payment_intent, null);
  assert.deepEqual(session.payment_method_types, ['card']);
  assert.deepEqual(session.metadata, order.metadata);
  assert.deepEqual(await stripe.checkout.sessions.retrieve(session.id), session);

  const file = path.join(dataDir, 'stripe', `${session.id}.json`);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(path.dirname(file))).mode & 0o777, 0o700);
});

test('adds up several items and quantities', async () => {
  const item = (unit_amount, quantity) => ({ price_data: { currency: 'usd', product_data: { name: 'Photo' }, unit_amount }, quantity });
  const line_items = Array.from({ length: 11 }, (_, i) => item(100 + i, 2));
  assert.equal((await checkout({ line_items })).amount_total, 2310);
});

test('the payment page shows the order, is labelled as pretend, and asks for no card', async () => {
  const session = await checkout();
  const page = await view(session.id);
  assert.match(page, /Digital &amp; Download &lt;b&gt;/);
  assert.match(page, /\$0\.99/);
  assert.match(page, /ana\+test@example\.com/);
  assert.match(page, /Pretend payment[^]*No money moves/);
  assert.match(page, /Pay \(pretend\)/);
  assert.ok(page.includes('href="http://localhost:3000/checkout?orderId=1f0c&amp;back=1"'));
  assert.ok(!page.includes('<input'));
  assert.equal(deliveries.length, 0);
});

test('paying sends an event the real SDK accepts, then returns to the website', async () => {
  const session = await checkout();
  const response = await pay(session.id);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), successUrl(session.id));

  assert.equal(deliveries.length, 1);
  const { body, signature } = deliveries[0];
  const event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
  assert.equal(event.type, 'checkout.session.completed');
  assert.equal(event.livemode, false);
  // Every field src/app/api/webhooks/stripe/route.ts reads.
  assert.equal(event.data.object.id, session.id);
  assert.equal(event.data.object.metadata.orderId, '1f0c');
  assert.equal(event.data.object.customer_email, 'ana+test@example.com');
  assert.equal(event.data.object.customer_details.email, 'ana+test@example.com');
  assert.equal(event.data.object.payment_status, 'paid');
  assert.match(event.data.object.payment_intent, /^pi_/);

  assert.throws(() => stripe.webhooks.constructEvent(body, signature, 'whsec_other'), /signature/);
  assert.throws(() => stripe.webhooks.constructEvent(`${body} `, signature, webhookSecret), /signature/);
  assert.equal((await stripe.checkout.sessions.retrieve(session.id)).status, 'complete');
});

test('double click, refresh and back button send one event', async () => {
  const session = await checkout();
  const responses = await Promise.all([pay(session.id), pay(session.id), pay(session.id)]);
  responses.push(await pay(session.id));
  for (const response of responses) assert.equal(response.headers.get('location'), successUrl(session.id));

  const page = await view(session.id);
  assert.match(page, /Already paid/);
  assert.ok(!page.includes('<form'));

  // Still paid after the local server restarts.
  const restarted = await listen([createStripeService({ dataDir, webhookSecret, webhookUrl, log: quiet })]);
  const again = await fetch(`${restarted.url}/pay/${session.id}`, { method: 'POST', redirect: 'manual' });
  assert.equal(again.headers.get('location'), successUrl(session.id));
  await restarted.close();

  assert.equal(deliveries.length, 1);
});

test('a failed webhook is shown and can be retried with the same event', async () => {
  const session = await checkout();
  answer = { status: 400, body: '{"error":"Invalid <signature>"}' };
  const failed = await pay(session.id);
  assert.equal(failed.headers.get('location'), `/pay/${session.id}`);

  const page = await view(session.id);
  assert.match(page, /answered 400: \{&quot;error&quot;:&quot;Invalid &lt;signature&gt;/);
  assert.match(page, /Try again/);

  answer = { status: 307, headers: { location: '/elsewhere' } }; // A redirect is not success either.
  assert.equal((await pay(session.id)).headers.get('location'), `/pay/${session.id}`);

  answer = { status: 200, body: '{"ok":true}' };
  assert.equal((await pay(session.id)).headers.get('location'), successUrl(session.id));

  assert.equal(deliveries.length, 3);
  const events = deliveries.map(({ body, signature }) => stripe.webhooks.constructEvent(body, signature, webhookSecret));
  assert.equal(new Set(events.map((event) => event.id)).size, 1);
  assert.equal(new Set(events.map((event) => event.data.object.payment_intent)).size, 1);
});

test('a website that is not running gives a clear message', async () => {
  const closed = await listen([]);
  await closed.close();
  const service = createStripeService({ dataDir, webhookSecret, webhookUrl: `${closed.url}/hook`, log: quiet });
  const session = await checkout();
  const request = (method) => new Request(`${server.url}/pay/${session.id}`, { method });
  await service.handle(request('POST'), new URL(session.url));
  const page = await (await service.handle(request('GET'), new URL(session.url))).text();
  assert.match(page, /could not be reached at [^ ]+ \(ECONNREFUSED\)/);
});

test('mistakes and unavailable endpoints give Stripe errors', async () => {
  const rejects = (promise, expected) => assert.rejects(promise, { type: 'StripeInvalidRequestError', ...expected });
  const priced = (unit_amount) => [{ price_data: { ...order.line_items[0].price_data, unit_amount }, quantity: 1 }];

  await rejects(checkout({ line_items: priced(20) }), { code: 'amount_too_small' });
  await rejects(checkout({ line_items: priced(99.5) }), { code: 'parameter_invalid_integer' });
  await rejects(checkout({ line_items: [{ price: 'price_123', quantity: 1 }] }), { param: 'line_items[0]' });
  await rejects(checkout({ customer_email: 'nope' }), { code: 'email_invalid' });
  await rejects(checkout({ cancel_url: 'javascript:alert(1)' }), { code: 'url_invalid' });
  await rejects(checkout({ success_url: undefined }), { code: 'parameter_missing' });
  await rejects(stripe.checkout.sessions.retrieve('cs_test_missing'), { code: 'resource_missing', statusCode: 404 });
  await rejects(stripe.refunds.create({ payment_intent: 'pi_1' }), { message: /not available locally/ });
  assert.equal((await fetch(`${server.url}/v1/checkout/sessions`, { method: 'POST' })).status, 401);
});

test('session ids cannot reach other files', async () => {
  const before = await readdir(path.join(dataDir, 'stripe'));
  for (const id of ['..%2f..%2fpackage', 'cs_test_..%2fx', 'cs_test_', 'nope']) {
    assert.equal((await fetch(`${server.url}/pay/${id}`)).status, 404);
    assert.equal((await pay(id)).status, 404);
  }
  assert.deepEqual(await readdir(path.join(dataDir, 'stripe')), before);
  assert.equal(deliveries.length, 0);
});

test('webhooks can only be pointed at this Mac', () => {
  const create = (url) => createStripeService({ dataDir, webhookSecret, webhookUrl: url });
  assert.throws(() => create('https://expresspassportphoto.com/api/webhooks/stripe'), /only go to this Mac/);
  assert.doesNotThrow(() => create('http://localhost:3000/api/webhooks/stripe'));
});
