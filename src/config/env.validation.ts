import * as Joi from 'joi';

const optionalString = Joi.string().optional().allow('');

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().default(3000),
  API_PUBLIC_URL: Joi.string().uri().default('http://localhost:3100'),
  APP_LINK_BASE: Joi.string().uri().default('https://app.example.com'),
  CORS_ORIGINS: optionalString,

  DATABASE_URL: Joi.string().uri().required(),
  REDIS_URL: Joi.string().uri().default('redis://localhost:6379'),

  JWT_PRIVATE_KEY: Joi.string().required(),
  JWT_PUBLIC_KEY: Joi.string().required(),
  JWT_KEY_ID: Joi.string().default('lamma-default'),
  JWT_EXPIRATION: Joi.string().default('6h'),
  JWT_REFRESH_EXPIRATION: Joi.string().default('30d'),
  OAUTH_ISSUER: Joi.string().uri().default('http://localhost:3100'),

  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_IOS_CLIENT_ID: optionalString,
  GOOGLE_ANDROID_CLIENT_ID: optionalString,
  APPLE_CLIENT_ID: optionalString,
  APPLE_BUNDLE_ID: optionalString,

  IDENTITY_HASH_PEPPER: optionalString,
  TURNSTILE_SECRET: optionalString,
  SIGNUP_POW_HMAC_SECRET: optionalString,
  SIGNUP_POW_DIFFICULTY: Joi.number().optional(),
  MAX_SIGNUPS_PER_IP_24H: Joi.number().optional(),
  SHUTDOWN_GRACE_MS: Joi.number().min(0).optional(),
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent')
    .optional(),

  SMTP_HOST: optionalString,
  SMTP_PORT: Joi.number().optional(),
  SMTP_SECURE: Joi.boolean().optional(),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  MAIL_FROM: optionalString,
  MAIL_FROM_NAME: optionalString,
  CONTACT_EMAIL: optionalString,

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
  S3_BUCKET: optionalString,
  S3_ACCESS_KEY_ID: optionalString,
  S3_SECRET_ACCESS_KEY: optionalString,
  S3_FORCE_PATH_STYLE: Joi.boolean().optional(),
  MEDIA_PUBLIC_URL: optionalString,

  FIREBASE_SERVICE_ACCOUNT_B64: optionalString,

  REVENUECAT_WEBHOOK_SECRET: optionalString,
  PAYMOB_SECRET_KEY: optionalString,
  PAYMOB_PUBLIC_KEY: optionalString,
  PAYMOB_HMAC_SECRET: optionalString,

  SENTRY_DSN: optionalString,
}).options({ allowUnknown: true });
