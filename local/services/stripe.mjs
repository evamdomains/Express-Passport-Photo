/**
 * Stand-in for Stripe Checkout: the two session endpoints the app can use, a
 * pretend payment page, and the signed webhook that tells the app it was paid.
 *
 * No card details are asked for and no money moves. Each session is one file,
 * `<dataDir>/stripe/<id>.json`: { session, items, event, delivered, lastError }.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { escapeHtml, html, json } from './http.mjs';

/** Ids become filenames, so anything else is refused before touching the disk. */
const SESSION_ID = /^cs_test_[A-Za-z0-9]{1,80}$/;

const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

const SESSION_SECONDS = 24 * 60 * 60;

/** Stripe refuses USD charges below 50 cents, so a price that low must fail here too. */
const MINIMUM_USD_CENTS = 50;

/** Long, because `next dev` may still be compiling the webhook route. */
const WEBHOOK_TIMEOUT_MS = 120_000;

const newId = (prefix) => `${prefix}_${randomBytes(24).toString('hex')}`;
const nowSeconds = () => Math.floor(Date.now() / 1000);

class StripeError extends Error {
  constructor(message, { status = 400, code, param } = {}) {
    super(message);
    this.status = status;
    this.body = { error: { type: 'invalid_request_error', message, ...(code && { code }), ...(param && { param }) } };
  }
}

/**
 * Stripe's form encoding: `a[b][0]=c` becomes { a: { b: { 0: 'c' } } }.
 * Lists stay as numbered objects; read them with Object.values.
 */
function parseForm(text) {
  const result = Object.create(null); // No prototype, so `__proto__` is only a key.
  for (const [name, value] of new URLSearchParams(text)) {
    const keys = name.replaceAll(']', '').split('[');
    const last = keys.pop();
    let node = result;
    for (const key of keys) {
      if (typeof node[key] !== 'object') node[key] = Object.create(null);
      node = node[key];
    }
    node[last] = value;
  }
  return result;
}

function requireUrl(params, name) {
  const value = params[name];
  if (!value) throw new StripeError(`Missing required param: ${name}.`, { code: 'parameter_missing', param: name });
  // The payment page links here, so `javascript:` and the like must not get in.
  if (!/^https?:$/.test(URL.parse(value)?.protocol)) {
    throw new StripeError('Not a valid URL', { code: 'url_invalid', param: name });
  }
  return value;
}

function readItem(item, index) {
  const param = `line_items[${index}]`;
  const { currency, unit_amount: unitAmount, product_data: product } = item.price_data ?? {};
  if (!item.price_data) {
    throw new StripeError('Only inline `price_data` works locally: there are no saved prices to look up.', { param });
  }
  if (!/^[a-z]{3}$/i.test(currency)) throw new StripeError('Invalid currency.', { param: `${param}[price_data][currency]` });
  if (!product?.name) {
    throw new StripeError('Missing product name.', { code: 'parameter_missing', param: `${param}[price_data][product_data][name]` });
  }
  if (!/^\d{1,8}$/.test(unitAmount)) {
    throw new StripeError(`Invalid integer: ${unitAmount}`, { code: 'parameter_invalid_integer', param: `${param}[price_data][unit_amount]` });
  }
  const quantity = item.quantity ?? '1';
  if (!/^[1-9]\d{0,5}$/.test(quantity)) {
    throw new StripeError(`Invalid integer: ${quantity}`, { code: 'parameter_invalid_integer', param: `${param}[quantity]` });
  }
  return {
    name: product.name,
    quantity: Number(quantity),
    amount: Number(unitAmount) * Number(quantity),
    currency: currency.toLowerCase(),
  };
}

function buildSession(params, origin) {
  if (params.mode !== 'payment') {
    throw new StripeError('Only `mode: payment` is available locally.', { param: 'mode' });
  }
  const successUrl = requireUrl(params, 'success_url');
  const cancelUrl = params.cancel_url ? requireUrl(params, 'cancel_url') : null;
  const email = params.customer_email ?? null;
  if (email !== null && !/^[^\s@]+@[^\s@]+$/.test(email)) {
    throw new StripeError(`Invalid email address: ${email}`, { code: 'email_invalid', param: 'customer_email' });
  }

  const items = Object.values(params.line_items ?? {}).map(readItem);
  if (!items.length) {
    throw new StripeError('Missing required param: line_items.', { code: 'parameter_missing', param: 'line_items' });
  }
  const { currency } = items[0];
  if (items.some((item) => item.currency !== currency)) {
    throw new StripeError('All line items must use the same currency.', { param: 'line_items' });
  }
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  if (currency === 'usd' && total < MINIMUM_USD_CENTS) {
    throw new StripeError("The Checkout Session's total amount due must add up to at least $0.50 usd", { code: 'amount_too_small' });
  }

  const id = newId('cs_test');
  const created = nowSeconds();
  const session = {
    id,
    object: 'checkout.session',
    amount_subtotal: total,
    amount_total: total,
    cancel_url: cancelUrl,
    client_reference_id: params.client_reference_id ?? null,
    created,
    currency,
    customer: null,
    customer_details: null,
    customer_email: email,
    expires_at: created + SESSION_SECONDS,
    livemode: false,
    metadata: { ...params.metadata },
    mode: 'payment',
    payment_intent: null,
    payment_method_types: Object.values(params.payment_method_types ?? { 0: 'card' }),
    payment_status: 'unpaid',
    status: 'open',
    success_url: successUrl,
    total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 },
    ui_mode: 'hosted',
    url: `${origin}/pay/${id}`,
  };
  return { session, items };
}

/** The same session after payment, and the event Stripe would announce it with. */
function completeSession(session, apiVersion) {
  const paid = {
    ...session,
    customer_details: { address: null, email: session.customer_email, name: null, phone: null, tax_exempt: 'none', tax_ids: [] },
    payment_intent: newId('pi'),
    payment_status: 'paid',
    status: 'complete',
    url: null,
  };
  const event = {
    id: newId('evt'),
    object: 'event',
    api_version: apiVersion,
    created: nowSeconds(),
    data: { object: paid },
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type: 'checkout.session.completed',
  };
  return { session: paid, event };
}

function successLocation({ session }) {
  // Through URL, so a non-ASCII address is still a legal Location header.
  return new URL(session.success_url.replaceAll('{CHECKOUT_SESSION_ID}', session.id)).href;
}

export function createStripeService({ dataDir, webhookSecret, webhookUrl, log = console }) {
  if (!webhookSecret) throw new Error('The local Stripe service needs a webhookSecret');
  // A pretend payment announced to a live site would look real to it.
  if (!LOCAL_HOSTNAMES.has(new URL(webhookUrl).hostname)) {
    throw new Error(`Local Stripe webhooks may only go to this Mac, not ${webhookUrl}`);
  }

  const root = path.join(dataDir, 'stripe');
  /** Session id -> the payment being processed, so a double click joins the first one. */
  const inProgress = new Map();

  async function save(record) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    // Write beside the file, then swap: a crash can't leave half a record.
    const file = path.join(root, `${record.session.id}.json`);
    await writeFile(`${file}.tmp`, JSON.stringify(record, null, 2), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  }

  async function load(id) {
    if (!SESSION_ID.test(id)) return null;
    try {
      return JSON.parse(await readFile(path.join(root, `${id}.json`), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  /** Returns null when the app accepted the event, otherwise what went wrong. */
  async function sendWebhook(event) {
    const payload = JSON.stringify(event, null, 2);
    const timestamp = nowSeconds();
    const signature = createHmac('sha256', webhookSecret).update(`${timestamp}.${payload}`).digest('hex');
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'stripe-signature': `t=${timestamp},v1=${signature}`,
        },
        body: payload,
        redirect: 'manual', // Stripe counts a redirect as a failure.
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      const reply = await response.text();
      return response.ok ? null : `The website answered ${response.status}: ${reply.slice(0, 300) || '(no message)'}`;
    } catch (err) {
      if (err.name === 'TimeoutError') return `The website did not answer within ${WEBHOOK_TIMEOUT_MS / 1000} seconds.`;
      return `The website could not be reached at ${webhookUrl} (${err.cause?.code ?? err.message}).`;
    }
  }

  async function processPayment(id) {
    const record = await load(id);
    if (!record || record.delivered) return record;
    if (!record.event) {
      Object.assign(record, completeSession(record.session, record.apiVersion));
      await save(record); // Before telling the app: a retry must resend this same event.
    }
    record.lastError = await sendWebhook(record.event);
    record.delivered = !record.lastError;
    await save(record);
    if (record.lastError) log.error(`[stripe] Webhook for ${id} failed. ${record.lastError}`);
    else log.info?.(`[stripe] Pretend payment ${id} complete; the website was told once.`);
    return record;
  }

  function pay(id) {
    if (!inProgress.has(id)) inProgress.set(id, processPayment(id).finally(() => inProgress.delete(id)));
    return inProgress.get(id);
  }

  async function handleApi(request, url) {
    if (!/^Bearer \S/.test(request.headers.get('authorization') ?? '')) {
      throw new StripeError('You did not provide an API key.', { status: 401 });
    }
    const [, id] = url.pathname.match(/^\/v1\/checkout\/sessions(?:\/([^/]+))?$/) ?? [null, null];

    if (id === undefined && request.method === 'POST') {
      const record = buildSession(parseForm(await request.text()), url.origin);
      await save({ ...record, apiVersion: request.headers.get('stripe-version'), delivered: false, lastError: null });
      return record.session;
    }
    if (id && request.method === 'GET') {
      const record = await load(id);
      if (record) return record.session;
      throw new StripeError(`No such checkout.session: '${id}'`, { status: 404, code: 'resource_missing', param: 'session' });
    }
    throw new StripeError(
      `${request.method} ${url.pathname} is not available locally. Only creating and retrieving Checkout Sessions is.`,
      { status: 404 },
    );
  }

  async function handlePage(request, url) {
    const id = url.pathname.slice('/pay/'.length);
    if (request.method === 'POST') {
      const record = SESSION_ID.test(id) ? await pay(id) : null;
      if (!record) return page(renderMissing(), 404);
      // On failure, redirect back to the page itself so a refresh doesn't resubmit.
      const location = record.delivered ? successLocation(record) : `/pay/${id}`;
      return new Response(null, { status: 303, headers: { location } });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });

    await inProgress.get(id); // Refreshed while paying: wait and show the outcome.
    const record = await load(id);
    if (!record) return page(renderMissing(), 404);
    if (record.delivered) return page(renderComplete(record));
    return page(record.event ? renderFailed(record) : renderOpen(record));
  }

  return {
    name: 'stripe',
    match: (pathname) => pathname.startsWith('/v1/') || pathname.startsWith('/pay/'),
    async handle(request, url) {
      if (url.pathname.startsWith('/pay/')) return handlePage(request, url);
      const headers = { 'request-id': newId('req') };
      try {
        return json(await handleApi(request, url), 200, headers);
      } catch (err) {
        if (err instanceof StripeError) return json(err.body, err.status, headers);
        throw err;
      }
    },
  };
}

// ── The pretend payment page ───────────────────────────────────────────────

const CSS = `
  :root {
    color-scheme: light dark;
    --bg: #f4f6f8; --panel: #fff; --text: #141a22; --muted: #5a6573; --line: #dfe4ea;
    --accent: #1d4ed8; --on-accent: #fff; --notice: #fff4d6; --notice-text: #6b4a00; --error: #b42318;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f1318; --panel: #171c23; --text: #e8ebef; --muted: #9da7b4; --line: #2b323c;
      --accent: #8ab0ff; --on-accent: #0f1318; --notice: #2f2710; --notice-text: #f0d48a; --error: #ff9d92;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px 16px; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
  main { max-width: 440px; margin: 0 auto; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
  .notice { margin: 0; padding: 12px 24px; background: var(--notice); color: var(--notice-text); font-size: 14px; }
  .content { padding: 24px; }
  h1 { margin: 0 0 16px; font-size: 21px; line-height: 1.3; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 8px 0; vertical-align: top; overflow-wrap: anywhere; }
  td:last-child { text-align: right; white-space: nowrap; padding-left: 16px; font-variant-numeric: tabular-nums; }
  .total td { border-top: 1px solid var(--line); font-weight: 700; }
  p { margin: 12px 0; }
  .muted { color: var(--muted); font-size: 14px; overflow-wrap: anywhere; }
  .error { color: var(--error); overflow-wrap: anywhere; }
  .actions { display: grid; gap: 10px; margin-top: 20px; }
  .button {
    display: block; width: 100%; padding: 12px; font: inherit; font-weight: 600; text-align: center; text-decoration: none; cursor: pointer;
    color: var(--on-accent); background: var(--accent); border: 1px solid var(--accent); border-radius: 8px;
  }
  .button.plain { color: var(--text); background: none; border-color: var(--line); }
  .button:disabled { opacity: .6; cursor: progress; }
  .button:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
`;

// Feedback only: the server is what guarantees a single payment.
const SCRIPT = `
  document.querySelector('form')?.addEventListener('submit', (event) => {
    const button = event.target.querySelector('button');
    button.disabled = true;
    button.textContent = 'Working…';
  });
  // Coming back with the Back button can restore the old page: ask for the current one.
  addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
`;

function page({ title, content }, status = 200) {
  const nonce = randomBytes(16).toString('base64');
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
  <p class="notice"><strong>Pretend payment for local testing.</strong> No money moves and no card is needed.</p>
  <div class="content"><h1>${escapeHtml(title)}</h1>${content}</div>
</main>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
  return html(body, status, {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    // No form-action: browsers also apply it to the redirect back to the website.
    'content-security-policy':
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'`,
  });
}

function money(amount, currency) {
  const format = new Intl.NumberFormat('en-US', { style: 'currency', currency });
  // Stripe counts in the smallest unit: cents for USD, but whole yen for JPY.
  return format.format(amount / 10 ** format.resolvedOptions().maximumFractionDigits);
}

function renderSummary({ session, items }) {
  const rows = items.map(
    ({ name, quantity, amount, currency }) =>
      `<tr><td>${escapeHtml(name)}${quantity > 1 ? ` × ${quantity}` : ''}</td><td>${escapeHtml(money(amount, currency))}</td></tr>`,
  );
  return `<table>${rows.join('')}
    <tr class="total"><td>Total</td><td>${escapeHtml(money(session.amount_total, session.currency))}</td></tr></table>
    ${session.customer_email ? `<p class="muted">Email: ${escapeHtml(session.customer_email)}</p>` : ''}`;
}

const payForm = ({ session }, label) =>
  `<form method="post" action="/pay/${escapeHtml(session.id)}"><button class="button">${label}</button></form>`;

function renderOpen(record) {
  const cancelUrl = record.session.cancel_url;
  return {
    title: 'Review your order',
    content: `${renderSummary(record)}
      <div class="actions">
        ${payForm(record, 'Pay (pretend)')}
        ${cancelUrl ? `<a class="button plain" href="${escapeHtml(cancelUrl)}">Cancel</a>` : ''}
      </div>`,
  };
}

function renderFailed(record) {
  return {
    title: 'The website was not told about this payment',
    content: `<p>The pretend payment went through, but the website did not accept the message about it, so the order is not finished.</p>
      <p class="error">${escapeHtml(record.lastError ?? 'The local server stopped before the message was confirmed.')}</p>
      <p class="muted">Check that the website is running, then try again. This does not pay a second time.</p>
      <div class="actions">${payForm(record, 'Try again')}</div>`,
  };
}

function renderComplete(record) {
  return {
    title: 'Already paid',
    content: `${renderSummary(record)}
      <p>This pretend payment is complete. Nothing was paid a second time.</p>
      <div class="actions"><a class="button" href="${escapeHtml(successLocation(record))}">Continue to your order</a></div>`,
  };
}

function renderMissing() {
  return {
    title: 'Payment page not found',
    content: '<p>This payment does not exist on this Mac. Go back to the website and check out again.</p>',
  };
}
