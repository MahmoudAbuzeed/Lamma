import { envValidationSchema } from './env.validation';

const REQUIRED = {
  DATABASE_URL: 'postgresql://u:p@127.0.0.1:5434/lamma',
  JWT_PRIVATE_KEY: 'priv',
  JWT_PUBLIC_KEY: 'pub',
};

const validate = (env: Record<string, unknown>) =>
  envValidationSchema.validate({ ...REQUIRED, ...env });

describe('envValidationSchema', () => {
  it('accepts the minimum and fills the defaults', () => {
    const { error, value } = validate({});
    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      NODE_ENV: 'development',
      PORT: 3000,
      API_PUBLIC_URL: 'http://localhost:3100',
      REDIS_URL: 'redis://localhost:6379',
      JWT_KEY_ID: 'lamma-default',
      JWT_EXPIRATION: '6h',
      JWT_REFRESH_EXPIRATION: '30d',
      AI_PACK_DAILY_GLOBAL_LIMIT: 200,
      AI_PACK_TTL_DAYS: 7,
      MEDIA_DRIVER: 'auto',
      LOCAL_MEDIA_DIR: '.data/media',
      S3_REGION: 'us-east-1',
      WHATSAPP_OTP_LANG_AR: 'ar',
      WHATSAPP_OTP_LANG_EN: 'en',
      WHATSAPP_GRAPH_VERSION: 'v26.0',
      PHONE_AUTH_COUNTRIES: 'EG',
      PHONE_CODE_DAILY_GLOBAL_LIMIT: 500,
      PHONE_CODE_MAX_PER_IP_24H: 30,
    });
  });

  describe('phone sign-in', () => {
    it('falls back to the defaults for settings left empty', () => {
      const { error, value } = validate({
        PHONE_CODE_CHANNEL: '',
        TWILIO_ACCOUNT_SID: '',
        TWILIO_AUTH_TOKEN: '',
        TWILIO_SMS_FROM: '',
        WHATSAPP_ACCESS_TOKEN: '',
        WHATSAPP_PHONE_NUMBER_ID: '',
        WHATSAPP_OTP_TEMPLATE: '',
        WHATSAPP_OTP_LANG_AR: '',
        WHATSAPP_OTP_LANG_EN: '',
        WHATSAPP_GRAPH_VERSION: '',
        PHONE_AUTH_COUNTRIES: '',
      });
      expect(error).toBeUndefined();
      expect(value).toMatchObject({
        WHATSAPP_OTP_LANG_AR: 'ar',
        WHATSAPP_OTP_LANG_EN: 'en',
        WHATSAPP_GRAPH_VERSION: 'v26.0',
        PHONE_AUTH_COUNTRIES: 'EG',
      });
      expect(value.PHONE_CODE_CHANNEL).toBeUndefined();
    });

    it.each(['sms', 'whatsapp'])('accepts %s as the channel', (channel) => {
      const { error, value } = validate({ PHONE_CODE_CHANNEL: channel });
      expect(error).toBeUndefined();
      expect(value.PHONE_CODE_CHANNEL).toBe(channel);
    });

    it('accepts a list of countries, a sending ceiling of zero and numbers as strings', () => {
      const { error, value } = validate({
        PHONE_AUTH_COUNTRIES: 'EG, sa,AE',
        PHONE_CODE_DAILY_GLOBAL_LIMIT: '0',
        PHONE_CODE_MAX_PER_IP_24H: '50',
        WHATSAPP_GRAPH_VERSION: 'v25.0',
      });
      expect(error).toBeUndefined();
      expect(value.PHONE_AUTH_COUNTRIES).toBe('EG, sa,AE');
      expect(value.PHONE_CODE_DAILY_GLOBAL_LIMIT).toBe(0);
      expect(value.PHONE_CODE_MAX_PER_IP_24H).toBe(50);
    });

    it('accepts * for every country', () => {
      const { error, value } = validate({ PHONE_AUTH_COUNTRIES: ' * ' });
      expect(error).toBeUndefined();
      expect(value.PHONE_AUTH_COUNTRIES).toBe(' * ');
    });

    it.each([
      ['a country name', { PHONE_AUTH_COUNTRIES: 'Egypt' }],
      ['* inside a list', { PHONE_AUTH_COUNTRIES: 'EG,*' }],
      ['a list with a gap', { PHONE_AUTH_COUNTRIES: 'EG,,SA' }],
      ['a negative ceiling', { PHONE_CODE_DAILY_GLOBAL_LIMIT: -1 }],
      ['a per-IP limit of zero', { PHONE_CODE_MAX_PER_IP_24H: 0 }],
      ['a Graph version without its v', { WHATSAPP_GRAPH_VERSION: '26.0' }],
      ['a channel nothing sends on', { PHONE_CODE_CHANNEL: 'email' }],
    ])('rejects %s', (_label, env) => {
      expect(validate(env).error).toBeDefined();
    });
  });

  it.each(Object.keys(REQUIRED))('requires %s', (key) => {
    const env: Record<string, unknown> = { ...REQUIRED };
    delete env[key];
    const { error } = envValidationSchema.validate(env);
    expect(error?.message).toContain(key);
  });

  it('coerces numbers and booleans from strings', () => {
    const { error, value } = validate({
      PORT: '3100',
      SMTP_PORT: '587',
      SMTP_SECURE: 'true',
      S3_FORCE_PATH_STYLE: 'false',
    });
    expect(error).toBeUndefined();
    expect(value.PORT).toBe(3100);
    expect(value.SMTP_PORT).toBe(587);
    expect(value.SMTP_SECURE).toBe(true);
    expect(value.S3_FORCE_PATH_STYLE).toBe(false);
  });

  it('allows empty optional strings and unknown keys', () => {
    const { error, value } = validate({
      ANTHROPIC_API_KEY: '',
      LIVEKIT_URL: '',
      SOMETHING_ELSE: 'x',
    });
    expect(error).toBeUndefined();
    expect(value.SOMETHING_ELSE).toBe('x');
  });

  it.each<[string, Record<string, unknown>]>([
    ['an unknown NODE_ENV', { NODE_ENV: 'staging' }],
    ['a non-uri DATABASE_URL', { DATABASE_URL: 'not a url' }],
    ['a non-uri API_PUBLIC_URL', { API_PUBLIC_URL: 'nope' }],
    ['an unknown MEDIA_DRIVER', { MEDIA_DRIVER: 'ftp' }],
    ['a non-numeric PORT', { PORT: 'eighty' }],
    [
      'a negative AI_PACK_DAILY_GLOBAL_LIMIT',
      { AI_PACK_DAILY_GLOBAL_LIMIT: -1 },
    ],
    [
      'a fractional AI_PACK_DAILY_GLOBAL_LIMIT',
      { AI_PACK_DAILY_GLOBAL_LIMIT: 1.5 },
    ],
    ['AI_PACK_TTL_DAYS of 0', { AI_PACK_TTL_DAYS: 0 }],
    ['AI_PACK_TTL_DAYS above 90', { AI_PACK_TTL_DAYS: 91 }],
    ['a non-boolean SMTP_SECURE', { SMTP_SECURE: 'maybe' }],
  ])('rejects %s', (_label, env) => {
    expect(validate(env).error).toBeDefined();
  });

  it.each(['development', 'test'])('accepts NODE_ENV=%s', (n) => {
    expect(validate({ NODE_ENV: n }).error).toBeUndefined();
  });

  it.each(['auto', 'local', 's3'])('accepts MEDIA_DRIVER=%s', (d) => {
    expect(validate({ MEDIA_DRIVER: d }).error).toBeUndefined();
  });

  it('accepts AI_PACK_TTL_DAYS at its bounds', () => {
    expect(validate({ AI_PACK_TTL_DAYS: 1 }).error).toBeUndefined();
    expect(validate({ AI_PACK_TTL_DAYS: 90 }).error).toBeUndefined();
  });

  describe('in production', () => {
    const LIVE = {
      NODE_ENV: 'production',
      API_PUBLIC_URL: 'https://api.lamma.game',
      OAUTH_ISSUER: 'https://api.lamma.game',
      APP_LINK_BASE: 'https://lamma.game',
      IDENTITY_HASH_PEPPER: 'p'.repeat(32),
      SMTP_HOST: 'smtp.resend.com',
      MAIL_FROM: 'no-reply@lamma.game',
      S3_BUCKET: 'lamma-media',
    };

    it('accepts a complete live configuration', () => {
      expect(validate(LIVE).error).toBeUndefined();
    });

    it('keeps the checked URLs and sender address as written', () => {
      const { value } = validate(LIVE);
      expect(value).toMatchObject({
        API_PUBLIC_URL: 'https://api.lamma.game',
        OAUTH_ISSUER: 'https://api.lamma.game',
        APP_LINK_BASE: 'https://lamma.game',
        MAIL_FROM: 'no-reply@lamma.game',
      });
    });

    it.each(Object.keys(LIVE).filter((k) => k !== 'NODE_ENV'))(
      'requires %s',
      (key) => {
        const env: Record<string, unknown> = { ...LIVE };
        delete env[key];
        expect(validate(env).error?.message).toContain(key);
      },
    );

    it.each<[string, Record<string, unknown>]>([
      ['an http API_PUBLIC_URL', { API_PUBLIC_URL: 'http://api.lamma.game' }],
      ['a localhost API_PUBLIC_URL', { API_PUBLIC_URL: 'https://localhost' }],
      ['a loopback OAUTH_ISSUER', { OAUTH_ISSUER: 'https://127.0.0.1:3100' }],
      [
        'the example APP_LINK_BASE',
        { APP_LINK_BASE: 'https://app.example.com' },
      ],
      [
        'the infra template APP_LINK_BASE',
        { APP_LINK_BASE: 'https://CHANGE-ME.example' },
      ],
      ['a template MAIL_FROM', { MAIL_FROM: 'no-reply@CHANGE-ME.example' }],
      ['a MAIL_FROM that is not an address', { MAIL_FROM: 'Lamma' }],
      ['a short IDENTITY_HASH_PEPPER', { IDENTITY_HASH_PEPPER: 'short' }],
      ['an empty SMTP_HOST', { SMTP_HOST: '' }],
      ['an empty S3_BUCKET', { S3_BUCKET: '' }],
    ])('rejects %s', (_label, env) => {
      expect(validate({ ...LIVE, ...env }).error).toBeDefined();
    });

    it('leaves the optional services optional', () => {
      const { error } = validate({
        ...LIVE,
        ANTHROPIC_API_KEY: '',
        AZURE_SPEECH_KEY: '',
        LIVEKIT_URL: '',
        FIREBASE_SERVICE_ACCOUNT_B64: '',
      });
      expect(error).toBeUndefined();
    });

    it('accepts the Architecto admin bridge with live URLs', () => {
      const bridge = {
        ARCHITECTO_JWKS_URL: 'https://api.archeticto.com/api/auth/jwks',
        ARCHITECTO_ISSUER: 'https://www.archeticto.com',
      };
      expect(validate({ ...LIVE, ...bridge }).error).toBeUndefined();
      expect(
        validate({
          ...LIVE,
          ...bridge,
          ARCHITECTO_JWKS_URL: 'http://localhost:3000/api/auth/jwks',
        }).error,
      ).toBeDefined();
    });

    it('accepts Resend in place of SMTP', () => {
      const env: Record<string, unknown> = { ...LIVE, RESEND_API_KEY: 're_x' };
      delete env.SMTP_HOST;
      expect(validate(env).error).toBeUndefined();
      expect(validate({ ...env, SMTP_HOST: '' }).error).toBeUndefined();
    });

    it('refuses to start with no mail transport at all', () => {
      const env: Record<string, unknown> = { ...LIVE, RESEND_API_KEY: '' };
      delete env.SMTP_HOST;
      expect(validate(env).error?.message).toContain('SMTP_HOST');
    });
  });

  it('needs both halves of the Architecto admin bridge or neither', () => {
    expect(
      validate({ ARCHITECTO_JWKS_URL: 'http://localhost:3000/api/auth/jwks' })
        .error?.message,
    ).toContain('ARCHITECTO_ISSUER');
    expect(
      validate({
        ARCHITECTO_JWKS_URL: 'http://localhost:3000/api/auth/jwks',
        ARCHITECTO_ISSUER: 'http://localhost:3000',
      }).error,
    ).toBeUndefined();
  });

  it('keeps the development defaults outside production', () => {
    const { error, value } = validate({ NODE_ENV: 'test' });
    expect(error).toBeUndefined();
    expect(value.APP_LINK_BASE).toBe('https://app.example.com');
    expect(value.OAUTH_ISSUER).toBe('http://localhost:3100');
  });
});
