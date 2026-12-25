/**
 * `npm run local`: the whole website on this Mac, with no accounts or keys.
 *
 * Starts the local services (database, photo storage, background removal, face
 * check, pretend checkout, email inbox, sample stores), then `next dev` pointed
 * at them. See local/README.md.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSecrets, resolveConfig } from './config.mjs';
import { createDashboardService } from './dashboard.mjs';
import { listen } from './services/http.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, '.local-data');
const SITE_PORT = Number(process.env.PORT) || 3000;
const SERVICES_PORT = Number(process.env.LOCAL_SERVICES_PORT) || 54321;
const SITE_URL = `http://localhost:${SITE_PORT}`;
const SERVICES_URL = `http://127.0.0.1:${SERVICES_PORT}`;

const MINUTE = 60_000;
const EMAIL_RETRY_EVERY = 5 * MINUTE; // same schedule as the live site
const CLEANUP_EVERY = 24 * 60 * MINUTE;

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

/** Values from the .env files only, using Next's own parser and file order. */
function readEnvFiles() {
  const { loadEnvConfig } = createRequire(import.meta.url)('@next/env');
  const shellEnv = { ...process.env };
  const { loadedEnvFiles } = loadEnvConfig(ROOT, true, { info() {}, error: console.error });
  // loadEnvConfig also writes to process.env; undo that so `next dev` reads the
  // files itself and keeps reloading them when they change.
  for (const key of Object.keys(process.env)) if (!(key in shellEnv)) delete process.env[key];
  // Files are listed highest priority first.
  return Object.assign({}, ...loadedEnvFiles.map((file) => file.env).reverse());
}

/** Load only what is needed: a real key means its stand-in is never started. */
async function createServices(services, secrets) {
  const isLocal = (id) => services.find((s) => s.id === id).isLocal;
  const started = [];

  if (isLocal('supabase')) {
    const { createSupabaseService } = await import('./services/supabase.mjs');
    started.push(createSupabaseService({ dataDir: DATA_DIR, serviceKey: secrets.serviceKey }));
  }
  if (isLocal('photoroom') || isLocal('rekognition')) {
    const { ensureVisionHelper } = await import('./services/vision-helper.mjs');
    await ensureVisionHelper({ dataDir: DATA_DIR });
    const { createPhotoRoomService } = await import('./services/photoroom.mjs');
    const { createRekognitionService } = await import('./services/rekognition.mjs');
    started.push(createPhotoRoomService({ dataDir: DATA_DIR }), createRekognitionService({ dataDir: DATA_DIR }));
  }
  if (isLocal('stripe')) {
    const { createStripeService } = await import('./services/stripe.mjs');
    started.push(
      createStripeService({
        dataDir: DATA_DIR,
        webhookSecret: secrets.stripeWebhookSecret,
        webhookUrl: `${SITE_URL}/api/webhooks/stripe`,
      }),
    );
  }
  const { createResendService } = await import('./services/resend.mjs');
  started.push(createResendService({ dataDir: DATA_DIR }));
  if (isLocal('places')) {
    const { createPlacesService } = await import('./services/places.mjs');
    started.push(createPlacesService());
  }
  return started;
}

/** The two jobs Vercel and Supabase run on a schedule for the live site. */
function startScheduledJobs(cronSecret) {
  const run = async (method, route) => {
    try {
      const res = await fetch(`${SITE_URL}${route}`, {
        method,
        headers: { authorization: `Bearer ${cronSecret}` },
      });
      if (!res.ok) console.error(`[local] ${route} answered ${res.status}`);
    } catch (err) {
      console.error(`[local] ${route} failed: ${err.message}`);
    }
  };
  const retryEmails = () => run('POST', '/api/cron/email-retry');
  const cleanUp = () => run('GET', '/api/cron/cleanup');
  cleanUp();
  setInterval(retryEmails, EMAIL_RETRY_EVERY).unref();
  setInterval(cleanUp, CLEANUP_EVERY).unref();
}

async function waitForSite() {
  for (;;) {
    try {
      await fetch(SITE_URL, { method: 'HEAD' });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}

function printSummary(services, hasOwnAdminPassword) {
  const width = Math.max(...services.map((s) => s.label.length));
  const lines = services.map((s) => {
    const where = s.isLocal ? 'on this Mac' : `REAL ${s.provider}, using your key`;
    const note = s.missing.length ? ` (to use ${s.provider}, also fill in ${s.missing.join(', ')})` : '';
    return `  ${s.label.padEnd(width)}  ${where}${note}`;
  });
  console.log(
    [
      '',
      'Everything is running.',
      '',
      `  Website  ${SITE_URL}`,
      `  Inbox    ${SERVICES_URL}/inbox`,
      `  Admin    ${SITE_URL}/admin (password: ${adminPasswordHint(hasOwnAdminPassword)})`,
      '',
      ...lines,
      '',
      'Press Ctrl+C to stop.',
      '',
    ].join('\n'),
  );
}

const adminPasswordHint = (hasOwn) =>
  hasOwn ? 'ADMIN_PASSWORD in your .env file' : '"adminPassword" in .local-data/secrets.json';

async function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    fail(`This needs Node 22.13 or newer. You have ${process.versions.node}.`);
  }

  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const secrets = loadSecrets(DATA_DIR);
  const fileEnv = readEnvFiles();
  const { env, services } = resolveConfig({ fileEnv, servicesUrl: SERVICES_URL, siteUrl: SITE_URL, secrets });
  const hasOwnAdminPassword = Boolean(fileEnv.ADMIN_PASSWORD);

  if (/^(sk|rk)_live_/.test(fileEnv.STRIPE_SECRET_KEY ?? '')) {
    console.warn('\nWARNING: STRIPE_SECRET_KEY is a LIVE key. Test checkouts will charge real cards.\n');
  }

  const dashboard = createDashboardService({
    siteUrl: SITE_URL,
    services,
    adminPasswordHint: `password is ${adminPasswordHint(hasOwnAdminPassword)}`,
  });
  let server;
  try {
    server = await listen([dashboard, ...(await createServices(services, secrets))], { port: SERVICES_PORT });
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      fail(`Port ${SERVICES_PORT} is already in use. Is "npm run local" already running in another window?`);
    }
    fail(err.message);
  }

  // Bound to localhost: the site holds passport photos, so other devices on the
  // same Wi-Fi must not be able to open it.
  const next = spawn(
    process.execPath,
    [path.join(ROOT, 'node_modules/next/dist/bin/next'), 'dev', '--port', String(SITE_PORT), '--hostname', 'localhost'],
    { cwd: ROOT, env: { ...process.env, ...env }, stdio: 'inherit' },
  );

  let stopping = false;
  const stop = async (code) => {
    if (stopping) return;
    stopping = true;
    if (next.exitCode === null && next.signalCode === null) {
      const exited = new Promise((resolve) => next.once('exit', resolve));
      next.kill('SIGTERM');
      await exited;
    }
    await server.close();
    process.exit(code);
  };
  next.once('exit', (code) => stop(code ?? 0));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(0));

  await waitForSite();
  printSummary(services, hasOwnAdminPassword);
  // Cleanup deletes old photos, so never run it from here against a real project.
  if (services.find((s) => s.id === 'supabase').isLocal) {
    startScheduledJobs(env.CRON_SECRET ?? fileEnv.CRON_SECRET);
  }
}

await main();
