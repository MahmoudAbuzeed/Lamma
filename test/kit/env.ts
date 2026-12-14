import { generateKeyPairSync } from 'crypto';
import { existsSync, mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

/** Overridable so parallel runs on one machine (e.g. several worktrees) don't share state. */
export const TEST_DB_NAME = process.env.LAMMA_TEST_DB || 'lamma_test';
export const TEST_REDIS_DB = Number(process.env.LAMMA_TEST_REDIS_DB || 1);
export const RC_SECRET = 'rc-test-secret';
export const PAYMOB_HMAC = 'paymob-test-hmac';
export const LIVEKIT_KEY = 'devkey';
export const LIVEKIT_SECRET = 'secret';

/** Reads KEY=value lines from the repo's .env without overriding the shell. */
function loadDotEnv(): Record<string, string> {
  const file = resolve(__dirname, '../../.env');
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

function withHost127(url: string): string {
  return url
    .replace('@localhost:', '@127.0.0.1:')
    .replace('//localhost:', '//127.0.0.1:');
}

/** The dev/CI database URL with the database swapped for the test one. */
export function testDatabaseUrl(base: string): string {
  const u = new URL(withHost127(base));
  u.pathname = `/${TEST_DB_NAME}`;
  // Several suites (or parallel runs) each hold a pool; keep them small.
  if (!u.searchParams.has('connection_limit'))
    u.searchParams.set('connection_limit', '5');
  return u.toString();
}

export function adminDatabaseUrl(base: string): string {
  return withHost127(base);
}

export function testRedisUrl(base: string): string {
  const u = new URL(withHost127(base));
  u.pathname = `/${TEST_REDIS_DB}`;
  return u.toString();
}

/**
 * Puts the process into the test configuration: the separate `lamma_test`
 * database and Redis DB 1 (so a dev server's BullMQ workers never steal test
 * jobs), generated JWT keys, and every paid or outbound provider blanked so a
 * key in the developer's .env can never be used by a test.
 */
export function applyTestEnv(): void {
  if (process.env.LAMMA_TEST_ENV === '1') return;
  const dot = loadDotEnv();
  const pick = (k: string, fallback: string) =>
    process.env[k] || dot[k] || fallback;

  const baseDb = pick(
    'DATABASE_URL',
    'postgresql://lamma:lamma_secret@127.0.0.1:5434/lamma',
  );
  const baseRedis = pick('REDIS_URL', 'redis://127.0.0.1:6380');
  process.env.LAMMA_BASE_DATABASE_URL = adminDatabaseUrl(baseDb);
  process.env.DATABASE_URL = testDatabaseUrl(baseDb);
  process.env.REDIS_URL = testRedisUrl(baseRedis);

  if (!process.env.JWT_PRIVATE_KEY || !process.env.JWT_PUBLIC_KEY) {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    process.env.JWT_PRIVATE_KEY = Buffer.from(privateKey).toString('base64');
    process.env.JWT_PUBLIC_KEY = Buffer.from(publicKey).toString('base64');
    process.env.JWT_KEY_ID = 'lamma-test';
  }

  Object.assign(process.env, {
    NODE_ENV: 'test',
    ROLE: 'all',
    LOG_LEVEL: process.env.TEST_LOG_LEVEL || 'silent',
    SHUTDOWN_GRACE_MS: '0',
    API_PUBLIC_URL: 'http://127.0.0.1:3999',
    OAUTH_ISSUER: 'http://127.0.0.1:3999',
    SEED_DEV_USERS: 'true',
    // Outbound providers: blank, so nothing paid or external is ever called.
    ANTHROPIC_API_KEY: '',
    AZURE_SPEECH_KEY: '',
    AZURE_SPEECH_REGION: '',
    FIREBASE_SERVICE_ACCOUNT_B64: '',
    SMTP_HOST: '',
    PHONE_CODE_CHANNEL: '',
    TWILIO_ACCOUNT_SID: '',
    TWILIO_AUTH_TOKEN: '',
    TWILIO_SMS_FROM: '',
    WHATSAPP_ACCESS_TOKEN: '',
    WHATSAPP_PHONE_NUMBER_ID: '',
    WHATSAPP_OTP_TEMPLATE: '',
    SENTRY_DSN: '',
    TURNSTILE_SECRET: '',
    SIGNUP_POW_HMAC_SECRET: '',
    CONTACT_EMAIL: '',
    PAYMOB_SECRET_KEY: '',
    PAYMOB_PUBLIC_KEY: '',
    S3_ENDPOINT: '',
    S3_BUCKET: '',
    S3_ACCESS_KEY_ID: '',
    S3_SECRET_ACCESS_KEY: '',
    MEDIA_DRIVER: 'local',
    MEDIA_PUBLIC_URL: '',
    // The phone suite counts up to these, whatever the developer's .env says.
    PHONE_AUTH_COUNTRIES: 'EG',
    PHONE_CODE_DAILY_GLOBAL_LIMIT: '500',
    PHONE_CODE_MAX_PER_IP_24H: '30',
    // Shared secrets the suites sign webhooks with.
    REVENUECAT_WEBHOOK_SECRET: RC_SECRET,
    PAYMOB_HMAC_SECRET: PAYMOB_HMAC,
    LIVEKIT_URL: 'ws://127.0.0.1:7880',
    LIVEKIT_API_KEY: LIVEKIT_KEY,
    LIVEKIT_API_SECRET: LIVEKIT_SECRET,
    LIVEKIT_WEBHOOK_SECRET: '',
    // The verifiers are faked; ids only make them report "configured".
    GOOGLE_CLIENT_ID: 'test-google-client',
    GOOGLE_IOS_CLIENT_ID: '',
    GOOGLE_ANDROID_CLIENT_ID: '',
    APPLE_CLIENT_ID: 'test.apple.client',
    APPLE_BUNDLE_ID: '',
  });
  process.env.MAX_SIGNUPS_PER_IP_24H ||= '5';
  process.env.LOCAL_MEDIA_DIR ||= mkdtempSync(join(tmpdir(), 'lamma-media-'));
  process.env.LAMMA_TEST_ENV = '1';
}
