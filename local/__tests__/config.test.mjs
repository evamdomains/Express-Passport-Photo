import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadSecrets, resolveConfig } from '../config.mjs';

const base = {
  servicesUrl: 'http://127.0.0.1:1',
  siteUrl: 'http://localhost:3000',
  secrets: {
    adminPassword: 'pw',
    serviceKey: 'svc',
    stripeWebhookSecret: 'whsec_x',
    reviewLinkSecret: 'rls',
    cronSecret: 'cron',
  },
};
const byId = (services, id) => services.find((s) => s.id === id);

test('with no keys at all, every service runs locally', () => {
  const { env, services } = resolveConfig({ ...base, fileEnv: {} });
  assert.ok(services.every((s) => s.isLocal && s.missing.length === 0));
  assert.equal(env.NEXT_PUBLIC_SUPABASE_URL, base.servicesUrl);
  assert.equal(env.ADMIN_PASSWORD, 'pw');
  assert.ok(env.ADMIN_EMAIL);
  assert.ok(Object.values(env).every(Boolean));
});

test('a filled-in key switches only that service to the real one', () => {
  const { env, services } = resolveConfig({ ...base, fileEnv: { PHOTOROOM_API_KEY: 'real' } });
  assert.equal(byId(services, 'photoroom').isLocal, false);
  assert.ok(!('PHOTOROOM_API_KEY' in env) && !('PHOTOROOM_API_URL' in env));
  assert.equal(byId(services, 'supabase').isLocal, true);
});

test('a half-filled group stays local and overrides the key that was set', () => {
  const { env, services } = resolveConfig({ ...base, fileEnv: { STRIPE_SECRET_KEY: 'sk_live_real' } });
  assert.deepEqual(byId(services, 'stripe').missing, ['STRIPE_WEBHOOK_SECRET']);
  assert.equal(env.STRIPE_SECRET_KEY, 'sk_test_local');
});

test('links always point at this Mac, and your own secrets are kept', () => {
  const { env } = resolveConfig({
    ...base,
    fileEnv: { NEXT_PUBLIC_APP_URL: 'https://expresspassportphoto.com', ADMIN_PASSWORD: 'mine', ADMIN_EMAIL: 'me@x.test' },
  });
  assert.equal(env.NEXT_PUBLIC_APP_URL, base.siteUrl);
  assert.ok(!('ADMIN_PASSWORD' in env));
  assert.equal(env.ADMIN_EMAIL, 'me@x.test');
});

test('secrets are private and survive a restart', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-secrets-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const first = loadSecrets(dir);
  assert.deepEqual(loadSecrets(dir), first);
  assert.equal(fs.statSync(path.join(dir, 'secrets.json')).mode & 0o777, 0o600);
});
