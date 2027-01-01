import * as Joi from 'joi';

const optionalString = Joi.string().optional().allow('');

// Hosts that only exist on a developer machine or in a template.
const PLACEHOLDER_HOST =
  /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?)$|(^|\.)example\.(com|net|org)$|\.(example|test|invalid|localhost|local)$|change-?me/i;

/** Refuses a placeholder host. A custom rule's return value replaces the setting, so it hands back the whole value. */
const liveHost = (
  host: string,
  value: string,
  helpers: Joi.CustomHelpers,
): string | Joi.ErrorReport =>
  PLACEHOLDER_HOST.test(host) ? helpers.error('any.invalid') : value;

/** A value that production cannot run without, with a looser rule everywhere else. */
const inProduction = (production: Joi.Schema, otherwise: Joi.Schema) =>
  Joi.when('NODE_ENV', { is: 'production', then: production, otherwise });

const liveUrl = Joi.string()
  .uri({ scheme: 'https' })
  .custom((value: string, helpers) =>
    liveHost(new URL(value).hostname, value, helpers),
  )
  .required();

/** Optional, but when set in production it must be a real https URL. */
const liveOptionalUrl = Joi.string()
  .uri({ scheme: 'https' })
  .custom((value: string, helpers) =>
    liveHost(new URL(value).hostname, value, helpers),
  )
  .optional()
  .allow('');

const liveMailFrom = Joi.string()
  .email({ tlds: false })
  .custom((value: string, helpers) =>
    liveHost(value.split('@')[1], value, helpers),
  )
  .required();

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().default(3000),
  API_PUBLIC_URL: inProduction(
    liveUrl,
    Joi.string().uri().default('http://localhost:3100'),
  ),
  APP_LINK_BASE: inProduction(
    liveUrl,
    Joi.string().uri().default('https://app.example.com'),
  ),
  CORS_ORIGINS: optionalString,

  DATABASE_URL: Joi.string().uri().required(),
  REDIS_URL: Joi.string().uri().default('redis://localhost:6379'),

  JWT_PRIVATE_KEY: Joi.string().required(),
  JWT_PUBLIC_KEY: Joi.string().required(),
  JWT_KEY_ID: Joi.string().default('lamma-default'),
  JWT_EXPIRATION: Joi.string().default('6h'),
  JWT_REFRESH_EXPIRATION: Joi.string().default('30d'),
  OAUTH_ISSUER: inProduction(
    liveUrl,
    Joi.string().uri().default('http://localhost:3100'),
  ),
  // Architecto's admins act as Lamma admins with a token Architecto signs
  // (its POST /api/admin/lamma/token). Both or neither; unset turns that off.
  ARCHITECTO_JWKS_URL: inProduction(
    liveOptionalUrl,
    Joi.string().uri().optional().allow(''),
  ),
  ARCHITECTO_ISSUER: inProduction(
    liveOptionalUrl,
    Joi.string().uri().optional().allow(''),
  ),

  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_IOS_CLIENT_ID: optionalString,
  GOOGLE_ANDROID_CLIENT_ID: optionalString,
  APPLE_CLIENT_ID: optionalString,
  APPLE_BUNDLE_ID: optionalString,
  // The team's Sign in with Apple key (.p8, as it is or base64) and its id:
  // with APPLE_TEAM_ID they sign the client secret Apple's token and revoke
  // endpoints ask for. Unset = codes are not exchanged, nothing is revoked.
  APPLE_KEY_ID: optionalString,
  APPLE_PRIVATE_KEY: optionalString,

  // App links: what the link host serves so a shared invite opens the app.
  APPLE_TEAM_ID: optionalString,
  ANDROID_PACKAGE_NAME: optionalString,
  ANDROID_CERT_SHA256: optionalString,
  APP_LINK_SCHEME: optionalString,
  APP_STORE_URL: Joi.string().uri().optional().allow(''),
  PLAY_STORE_URL: Joi.string().uri().optional().allow(''),

  // Stored identity hashes depend on it, so it cannot be added or rotated later.
  IDENTITY_HASH_PEPPER: inProduction(
    Joi.string().min(32).required(),
    optionalString,
  ),
  TURNSTILE_SECRET: optionalString,
  SIGNUP_POW_HMAC_SECRET: optionalString,
  SIGNUP_POW_DIFFICULTY: Joi.number().optional(),
  MAX_SIGNUPS_PER_IP_24H: Joi.number().optional(),
  SHUTDOWN_GRACE_MS: Joi.number().min(0).optional(),
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent')
    .optional(),

  // Without a transport, one-time codes are written to the log instead of sent.
  // Production needs one: Resend (wins when both are set) or SMTP.
  RESEND_API_KEY: optionalString,
  SMTP_HOST: inProduction(
    Joi.when('RESEND_API_KEY', {
      is: Joi.string().min(1).required(),
      then: optionalString,
      otherwise: Joi.string().required(),
    }),
    optionalString,
  ),
  SMTP_PORT: Joi.number().optional(),
  SMTP_SECURE: Joi.boolean().optional(),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  MAIL_FROM: inProduction(liveMailFrom, optionalString),
  MAIL_FROM_NAME: optionalString,
  CONTACT_EMAIL: optionalString,
  REPORT_EMAIL: optionalString,

  // Sign-in codes go by SMS (Twilio) or WhatsApp (Meta Cloud API). A provider
  // counts once all three of its keys are set; with none, codes are logged
  // outside production and phone sign-in is refused in it. With both, WhatsApp
  // carries the codes unless PHONE_CODE_CHANNEL names the other.
  PHONE_CODE_CHANNEL: Joi.string()
    .empty('')
    .valid('sms', 'whatsapp')
    .optional(),
  TWILIO_ACCOUNT_SID: optionalString,
  TWILIO_AUTH_TOKEN: optionalString,
  // A sender name, a Twilio number in E.164, or a Messaging Service SID.
  TWILIO_SMS_FROM: optionalString,
  WHATSAPP_ACCESS_TOKEN: optionalString,
  WHATSAPP_PHONE_NUMBER_ID: optionalString,
  WHATSAPP_OTP_TEMPLATE: optionalString,
  WHATSAPP_OTP_LANG_AR: Joi.string().empty('').default('ar'),
  WHATSAPP_OTP_LANG_EN: Joi.string().empty('').default('en'),
  WHATSAPP_GRAPH_VERSION: Joi.string()
    .empty('')
    .pattern(/^v\d+\.\d+$/)
    .default('v26.0'),
  // ISO 3166-1 alpha-2, comma-separated: the countries whose numbers get a
  // code, the first reading a number typed without its country code. `*` opens
  // every country (Egypt first).
  PHONE_AUTH_COUNTRIES: Joi.string()
    .empty('')
    .pattern(/^\s*(\*|[A-Za-z]{2}(\s*,\s*[A-Za-z]{2})*)\s*$/)
    .default('EG'),
  // Every code is paid for; 0 stops sending.
  PHONE_CODE_DAILY_GLOBAL_LIMIT: Joi.number().integer().min(0).default(500),
  PHONE_CODE_MAX_PER_IP_24H: Joi.number().integer().min(1).default(30),

  ANTHROPIC_API_KEY: optionalString,
  AI_MODEL_STANDARD: Joi.string().default('claude-sonnet-5-5'),
  AI_MODEL_LIGHT: Joi.string().default('claude-haiku-5-5'),
  AI_PACK_DAILY_GLOBAL_LIMIT: Joi.number().integer().min(0).default(200),
  AI_PACK_TTL_DAYS: Joi.number().integer().min(1).max(90).default(7),

  AZURE_SPEECH_KEY: optionalString,
  AZURE_SPEECH_REGION: optionalString,

  LIVEKIT_URL: optionalString,
  LIVEKIT_API_KEY: optionalString,
  LIVEKIT_API_SECRET: optionalString,
  LIVEKIT_WEBHOOK_SECRET: optionalString,
  ROOM_PLAYER_CEILING: Joi.number().integer().min(12).default(100),

  MEDIA_DRIVER: Joi.string().valid('auto', 'local', 's3').default('auto'),
  LOCAL_MEDIA_DIR: Joi.string().default('.data/media'),
  S3_ENDPOINT: optionalString,
  S3_REGION: Joi.string().default('us-east-1'),
  // The local-disk driver is refused in production, so no bucket means no uploads.
  S3_BUCKET: inProduction(Joi.string().required(), optionalString),
  S3_ACCESS_KEY_ID: optionalString,
  S3_SECRET_ACCESS_KEY: optionalString,
  S3_FORCE_PATH_STYLE: Joi.boolean().optional(),
  MEDIA_PUBLIC_URL: optionalString,

  FIREBASE_SERVICE_ACCOUNT_B64: optionalString,

  REVENUECAT_WEBHOOK_SECRET: optionalString,
  REVENUECAT_SECRET_API_KEY: optionalString,
  RC_PRO_MONTHLY_PRODUCT_ID: optionalString,
  RC_PRO_ANNUAL_PRODUCT_ID: optionalString,
  RC_PASS_3D_PRODUCT_ID: optionalString,
  RC_PASS_7D_PRODUCT_ID: optionalString,
  RC_PASS_14D_PRODUCT_ID: optionalString,
  RC_OCCASION_KIT_PRODUCT_ID: optionalString,
  RC_ANDROID_PRO_MONTHLY_PRODUCT_ID: optionalString,
  RC_ANDROID_PRO_ANNUAL_PRODUCT_ID: optionalString,
  RC_ANDROID_PASS_3D_PRODUCT_ID: optionalString,
  RC_ANDROID_PASS_7D_PRODUCT_ID: optionalString,
  RC_ANDROID_PASS_14D_PRODUCT_ID: optionalString,
  RC_ANDROID_OCCASION_KIT_PRODUCT_ID: optionalString,
  PAYMOB_SECRET_KEY: optionalString,
  PAYMOB_PUBLIC_KEY: optionalString,
  PAYMOB_HMAC_SECRET: optionalString,

  SENTRY_DSN: optionalString,
})
  .and('ARCHITECTO_JWKS_URL', 'ARCHITECTO_ISSUER')
  .options({ allowUnknown: true });
