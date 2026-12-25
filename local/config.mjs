/**
 * Decides, per outside service, whether `npm run local` uses the real one or the
 * stand-in on this Mac.
 *
 * Rule: a service is real only when EVERY key it needs has a value in an .env
 * file. Otherwise the local version is used and all of that service's variables
 * are overridden together, so a half-filled group can never send real data out.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const LOCAL_ADMIN_EMAIL = 'admin@local.test';

/** `local(ctx)` returns the variables that point the app at the stand-in. */
export const SERVICES = [
  {
    id: 'supabase',
    label: 'Database and photo storage',
    provider: 'Supabase',
    keys: ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'],
    local: ({ servicesUrl, secrets }) => ({
      NEXT_PUBLIC_SUPABASE_URL: servicesUrl,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'local-anon-key',
      SUPABASE_SERVICE_ROLE_KEY: secrets.serviceKey,
    }),
  },
  {
    id: 'photoroom',
    label: 'Background removal',
    provider: 'PhotoRoom',
    keys: ['PHOTOROOM_API_KEY'],
    local: ({ servicesUrl }) => ({
      PHOTOROOM_API_KEY: 'local',
      PHOTOROOM_API_URL: `${servicesUrl}/photoroom/v1/segment`,
    }),
  },
  {
    id: 'rekognition',
    label: 'Face check',
    provider: 'AWS Rekognition',
    keys: ['AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'],
    local: ({ servicesUrl }) => ({
      AWS_REGION: 'us-east-1',
      AWS_ACCESS_KEY_ID: 'local',
      AWS_SECRET_ACCESS_KEY: 'local',
      AWS_ENDPOINT_URL_REKOGNITION: `${servicesUrl}/rekognition`,
    }),
  },
  {
    id: 'stripe',
    label: 'Payments',
    provider: 'Stripe',
    keys: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
    local: ({ servicesUrl, secrets }) => ({
      STRIPE_SECRET_KEY: 'sk_test_local',
      STRIPE_WEBHOOK_SECRET: secrets.stripeWebhookSecret,
      STRIPE_API_BASE: servicesUrl,
    }),
  },
  {
    id: 'resend',
    label: 'Email',
    provider: 'Resend',
    keys: ['RESEND_API_KEY'],
    local: ({ servicesUrl, fileEnv }) => ({
      RESEND_API_KEY: 're_local',
      RESEND_BASE_URL: `${servicesUrl}/resend`,
      // Alerts and review requests are skipped without an address, and nothing
      // leaves this Mac, so a made-up one lets them show up in the inbox.
      ADMIN_EMAIL: fileEnv.ADMIN_EMAIL || LOCAL_ADMIN_EMAIL,
    }),
  },
  {
    id: 'places',
    label: 'Store finder',
    provider: 'Google Places',
    keys: ['GOOGLE_PLACES_API_KEY'],
    local: ({ servicesUrl }) => ({
      GOOGLE_PLACES_API_KEY: 'local',
      GOOGLE_MAPS_API_BASE: `${servicesUrl}/google`,
    }),
  },
];

/** Secrets the app needs that aren't tied to an outside account. */
const APP_SECRETS = {
  ADMIN_PASSWORD: 'adminPassword',
  REVIEW_LINK_SECRET: 'reviewLinkSecret',
  CRON_SECRET: 'cronSecret',
};

/**
 * @param fileEnv     values read from .env files (NOT the shell, so credentials
 *                    that happen to be exported in a terminal are never used)
 * @param servicesUrl where the stand-ins listen
 * @param siteUrl     where the website runs
 */
export function resolveConfig({ fileEnv, servicesUrl, siteUrl, secrets }) {
  // Always this Mac: a live-site address here would send customers' links there.
  const env = { NEXT_PUBLIC_APP_URL: siteUrl };

  const services = SERVICES.map((service) => {
    const missing = service.keys.filter((key) => !fileEnv[key]);
    const isLocal = missing.length > 0;
    if (isLocal) Object.assign(env, service.local({ servicesUrl, secrets, fileEnv }));
    return {
      id: service.id,
      label: service.label,
      provider: service.provider,
      isLocal,
      // Some but not all keys filled in: worth telling the user about.
      missing: isLocal && missing.length < service.keys.length ? missing : [],
    };
  });

  for (const [key, name] of Object.entries(APP_SECRETS)) {
    if (!fileEnv[key]) env[key] = secrets[name];
  }

  return { env, services };
}

/** Random per-install secrets, created once and kept in .local-data. */
export function loadSecrets(dataDir) {
  const file = path.join(dataDir, 'secrets.json');
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const secrets = {
    adminPassword: randomBytes(9).toString('base64url'),
    serviceKey: randomBytes(24).toString('hex'),
    stripeWebhookSecret: `whsec_${randomBytes(24).toString('hex')}`,
    reviewLinkSecret: randomBytes(32).toString('hex'),
    cronSecret: randomBytes(32).toString('hex'),
    ...saved,
  };
  if (Object.keys(secrets).length !== Object.keys(saved).length) {
    fs.writeFileSync(file, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
  }
  return secrets;
}
