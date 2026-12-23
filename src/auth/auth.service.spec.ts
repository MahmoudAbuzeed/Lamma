import { HttpException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService, guestUpgradeKey } from './auth.service';
import {
  emailHash,
  hashIp,
  phoneHash,
  subjectHash,
} from '../common/utils/hash';
import {
  makeAudit,
  makeConfig,
  makeFlags,
  makePrisma,
  makeRedis,
} from '../../test/kit/mocks';

jest.mock('bcrypt', () => ({
  hash: jest.fn((pw: string) => Promise.resolve(`hashed:${pw}`)),
  compare: jest.fn((pw: string, hash: string) =>
    Promise.resolve(hash === `hashed:${pw}`),
  ),
}));

type Row = Record<string, any>;

/** A tiny user table: findUnique/findFirst/create/update/delete over plain rows. */
function userTable(prisma: ReturnType<typeof makePrisma>) {
  const rows: Row[] = [];
  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'OR') return (v as Row[]).some((w) => matches(row, w));
      if (k === 'NOT') return !matches(row, v as Row);
      return row[k] === v;
    });
  const insert = (data: Row): Row => {
    const row: Row = {
      id: data.id ?? `u-${rows.length + 1}`,
      name: 'User',
      password: 'hashed:Passw0rd!',
      locale: 'ar-EG',
      isGuest: false,
      isAdmin: false,
      isBanned: false,
      banReason: null,
      isEmailVerified: true,
      failedLoginAttempts: 0,
      lockedUntil: null,
      failedOtpAttempts: 0,
      otpLockedUntil: null,
      emailVerificationToken: null,
      emailVerificationExpiry: null,
      passwordResetToken: null,
      passwordResetExpiry: null,
      googleId: null,
      appleId: null,
      trustLevel: 0,
      xp: 0,
      coins: 0,
      ...data,
    };
    row.normalizedEmail ??= row.email;
    rows.push(row);
    return row;
  };
  const find = (where: Row) => rows.find((r) => matches(r, where)) ?? null;
  prisma.user.findUnique.mockImplementation(({ where }: Row) =>
    Promise.resolve(find(where)),
  );
  prisma.user.findFirst.mockImplementation(({ where }: Row) =>
    Promise.resolve(find(where)),
  );
  prisma.user.create.mockImplementation(({ data }: Row) =>
    Promise.resolve(insert(data)),
  );
  prisma.user.update.mockImplementation(({ where, data }: Row) => {
    const row = find(where);
    if (!row) return Promise.reject(new Error('not found'));
    for (const [k, v] of Object.entries(data as Row))
      row[k] =
        v && typeof v === 'object' && 'increment' in v
          ? row[k] + v.increment
          : v;
    return Promise.resolve(row);
  });
  prisma.user.delete.mockImplementation(({ where }: Row) => {
    const i = rows.findIndex((r) => matches(r, where));
    return Promise.resolve(rows.splice(i, 1)[0]);
  });
  return { rows, insert, find };
}

function makeMail() {
  return {
    sendOtpEmail: jest.fn().mockResolvedValue(undefined),
    sendWelcomeEmail: jest.fn().mockResolvedValue(undefined),
    sendNewUserNotificationEmail: jest.fn().mockResolvedValue(undefined),
    sendAccountLockedEmail: jest.fn().mockResolvedValue(undefined),
    sendPasswordResetCodeEmail: jest.fn().mockResolvedValue(undefined),
    sendPasswordChangedEmail: jest.fn().mockResolvedValue(undefined),
    sendAccountDeletedEmail: jest.fn().mockResolvedValue(undefined),
  };
}

function setup(flagMap: Record<string, boolean> = {}) {
  const prisma = makePrisma();
  const users = userTable(prisma);
  prisma.signupAttempt.count.mockResolvedValue(0);
  const redis = makeRedis();
  const jwt = new JwtService({ secret: 'unit-secret' });
  const config = makeConfig({});
  const mail = makeMail();
  const audit = makeAudit();
  const flags = makeFlags(flagMap);
  const turnstile = { verify: jest.fn().mockResolvedValue(true) };
  const pow = {
    verify: jest.fn().mockReturnValue(true),
    createChallenge: jest.fn().mockReturnValue(null),
  };
  const media = {
    assertAvatarAsset: jest.fn().mockResolvedValue(undefined),
    avatarUrl: jest.fn(
      (id: string) => `http://api.test/api/media/${id}/avatar`,
    ),
    remove: jest.fn().mockResolvedValue({ removed: true }),
  };
  const service = new AuthService(
    prisma as any,
    redis as any,
    jwt,
    config as any,
    mail as any,
    audit as any,
    flags as any,
    turnstile as any,
    pow as any,
    media as any,
  );
  return {
    service,
    prisma,
    users,
    redis,
    jwt,
    mail,
    audit,
    flags,
    turnstile,
    pow,
    media,
  };
}

/** The coded body of a thrown HttpException, plus its status. */
async function failure(p: Promise<unknown>): Promise<Row> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException)
      return { status: e.getStatus(), ...(e.getResponse() as Row) };
    throw e;
  }
  throw new Error('expected a rejection');
}

const REG = {
  name: 'Omar',
  email: 'Omar.Test@Example.com',
  password: 'Passw0rd!',
  ageConfirmed: true,
};

const minutesFromNow = (d: Date) => (d.getTime() - Date.now()) / 60_000;

describe('AuthService', () => {
  // Pinned, so the cases below do not move with the default or a local .env.
  let savedLimit: string | undefined;
  beforeAll(() => {
    savedLimit = process.env.MAX_SIGNUPS_PER_IP_24H;
    process.env.MAX_SIGNUPS_PER_IP_24H = '5';
  });
  afterAll(() => {
    if (savedLimit === undefined) delete process.env.MAX_SIGNUPS_PER_IP_24H;
    else process.env.MAX_SIGNUPS_PER_IP_24H = savedLimit;
  });

  describe('getPowChallenge', () => {
    it('reports disabled when no challenge is issued', () => {
      const { service } = setup();
      expect(service.getPowChallenge()).toEqual({ enabled: false });
    });

    it('wraps an issued challenge', () => {
      const { service, pow } = setup();
      pow.createChallenge.mockReturnValue({ challenge: 'c' });
      expect(service.getPowChallenge()).toEqual({
        enabled: true,
        challenge: { challenge: 'c' },
      });
    });
  });

  describe('register', () => {
    const ctx = { ip: '1.2.3.4', locale: 'en' as const };

    it('checks proof-of-work first, before captcha', async () => {
      const { service, pow, turnstile } = setup();
      pow.verify.mockReturnValue(false);
      turnstile.verify.mockResolvedValue(false);
      const err = await failure(service.register(REG, ctx));
      expect(err).toMatchObject({ status: 400, code: 'POW_FAILED' });
      expect(turnstile.verify).not.toHaveBeenCalled();
    });

    it('checks captcha before the disposable-email rule', async () => {
      const { service, turnstile } = setup();
      turnstile.verify.mockResolvedValue(false);
      const err = await failure(
        service.register(
          { ...REG, email: 'x@mailinator.com', turnstileToken: 't' },
          ctx,
        ),
      );
      expect(err).toMatchObject({ status: 400, code: 'CAPTCHA_FAILED' });
      expect(turnstile.verify).toHaveBeenCalledWith('t', '1.2.3.4');
    });

    it('rejects a disposable email before counting the IP', async () => {
      const { service, prisma } = setup();
      prisma.signupAttempt.count.mockResolvedValue(99);
      const err = await failure(
        service.register({ ...REG, email: 'x@mailinator.com' }, ctx),
      );
      expect(err).toMatchObject({ status: 400, code: 'DISPOSABLE_EMAIL' });
      expect(prisma.signupAttempt.count).not.toHaveBeenCalled();
    });

    it('allows a disposable email when signup_block_disposable is off', async () => {
      const { service } = setup({ signup_block_disposable: false });
      const res = await service.register(
        { ...REG, email: 'x@mailinator.com' },
        ctx,
      );
      expect(res.requiresVerification).toBe(true);
    });

    it('enforces IP velocity before the duplicate check', async () => {
      const { service, prisma, users } = setup();
      users.insert({ email: REG.email });
      prisma.signupAttempt.count.mockResolvedValue(5);
      const err = await failure(service.register(REG, ctx));
      expect(err).toMatchObject({ status: 403, code: 'SIGNUP_VELOCITY' });
      expect(prisma.signupAttempt.count).toHaveBeenCalledWith({
        where: expect.objectContaining({
          ipHash: hashIp('1.2.3.4'),
          succeeded: true,
        }),
      });
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
    });

    it('allows twenty new accounts per IP when no limit is configured', async () => {
      const prev = process.env.MAX_SIGNUPS_PER_IP_24H;
      delete process.env.MAX_SIGNUPS_PER_IP_24H;
      try {
        const under = setup();
        under.prisma.signupAttempt.count.mockResolvedValue(19);
        await expect(
          under.service.register(REG as any, ctx),
        ).resolves.toBeTruthy();
        const at = setup();
        at.prisma.signupAttempt.count.mockResolvedValue(20);
        expect((await failure(at.service.register(REG, ctx))).code).toBe(
          'SIGNUP_VELOCITY',
        );
      } finally {
        process.env.MAX_SIGNUPS_PER_IP_24H = prev;
      }
    });

    it('reads MAX_SIGNUPS_PER_IP_24H at call time', async () => {
      const { service, prisma } = setup();
      prisma.signupAttempt.count.mockResolvedValue(5);
      const prev = process.env.MAX_SIGNUPS_PER_IP_24H;
      process.env.MAX_SIGNUPS_PER_IP_24H = '6';
      try {
        await expect(service.register(REG as any, ctx)).resolves.toBeTruthy();
      } finally {
        if (prev === undefined) delete process.env.MAX_SIGNUPS_PER_IP_24H;
        else process.env.MAX_SIGNUPS_PER_IP_24H = prev;
      }
    });

    it('skips velocity when the flag is off or there is no IP', async () => {
      const off = setup({ signup_ip_velocity: false });
      off.prisma.signupAttempt.count.mockResolvedValue(50);
      await expect(off.service.register(REG as any, ctx)).resolves.toBeTruthy();
      const noIp = setup();
      noIp.prisma.signupAttempt.count.mockResolvedValue(50);
      await expect(noIp.service.register(REG as any, {})).resolves.toBeTruthy();
      expect(noIp.prisma.signupAttempt.create).not.toHaveBeenCalled();
    });

    it('rejects an email that is already registered (normalized match)', async () => {
      const { service, users } = setup();
      users.insert({
        email: 'OmarTest@gmail.com',
        normalizedEmail: 'omartest@gmail.com',
      });
      const err = await failure(
        service.register(
          { ...REG, email: 'omar.test+promo@googlemail.com' },
          ctx,
        ),
      );
      expect(err).toMatchObject({
        status: 409,
        code: 'EMAIL_ALREADY_REGISTERED',
      });
      expect(users.rows).toHaveLength(1);
    });

    it('creates an unverified user, mails a 6-digit OTP, records the attempt', async () => {
      const { service, users, mail, prisma } = setup();
      const res = await service.register(
        { ...REG, country: 'eg', signupSource: 'ad' },
        ctx,
      );
      expect(res).toEqual({
        message: expect.any(String),
        email: REG.email,
        requiresVerification: true,
      });
      const row = users.rows[0];
      expect(row).toMatchObject({
        email: REG.email,
        password: 'hashed:Passw0rd!',
        country: 'EG',
        locale: 'en',
        signupSource: 'ad',
      });
      expect(row.ageConfirmedAt).toBeInstanceOf(Date);
      expect(row.emailVerificationToken).toMatch(/^\d{6}$/);
      expect(minutesFromNow(row.emailVerificationExpiry)).toBeCloseTo(10, 0);
      expect(mail.sendOtpEmail).toHaveBeenCalledWith(
        REG.email,
        'Omar',
        row.emailVerificationToken,
        'en',
      );
      expect(prisma.signupAttempt.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          ipHash: hashIp('1.2.3.4'),
          succeeded: true,
        }),
      });
    });

    it('prefers the body locale, then the request locale, then the default', async () => {
      const a = setup();
      await a.service.register({ ...REG, locale: 'ar' }, ctx);
      expect(a.users.rows[0].locale).toBe('ar');
      const b = setup();
      await b.service.register(REG, {});
      expect(b.users.rows[0].locale).toBe('ar-EG');
    });
  });

  describe('verifyOtp', () => {
    function pending(over: Row = {}) {
      const s = setup();
      s.users.insert({
        id: 'u1',
        email: 'a@test.local',
        isEmailVerified: false,
        emailVerificationToken: '123456',
        emailVerificationExpiry: new Date(Date.now() + 60_000),
        ...over,
      });
      return s;
    }

    it('rejects an unknown email', async () => {
      const { service } = setup();
      const err = await failure(service.verifyOtp('x@test.local', '123456'));
      expect(err).toMatchObject({ status: 400, code: 'OTP_INVALID' });
    });

    it('treats a guest as unknown and counts nothing against it', async () => {
      const { service, users } = setup();
      users.insert({
        id: 'g1',
        email: 'guest+g1@guest.invalid',
        isGuest: true,
      });
      const err = await failure(
        service.verifyOtp('guest+g1@guest.invalid', '000000'),
      );
      expect(err).toMatchObject({ status: 400, code: 'OTP_INVALID' });
      expect(users.rows[0].failedOtpAttempts).toBe(0);
    });

    it('counts a wrong code and locks on the fifth', async () => {
      const { service, users } = pending();
      for (let i = 1; i <= 4; i++) {
        await failure(service.verifyOtp('a@test.local', '000000'));
        expect(users.rows[0].failedOtpAttempts).toBe(i);
        expect(users.rows[0].otpLockedUntil).toBeNull();
      }
      await failure(service.verifyOtp('a@test.local', '000000'));
      expect(minutesFromNow(users.rows[0].otpLockedUntil)).toBeCloseTo(15, 0);
      const locked = await failure(service.verifyOtp('a@test.local', '123456'));
      expect(locked).toMatchObject({
        status: 403,
        code: 'OTP_LOCKED',
        params: { mins: 15 },
      });
    });

    it('rejects an expired code and counts it', async () => {
      const { service, users } = pending({
        emailVerificationExpiry: new Date(Date.now() - 1000),
      });
      const err = await failure(service.verifyOtp('a@test.local', '123456'));
      expect(err.code).toBe('OTP_INVALID');
      expect(users.rows[0].failedOtpAttempts).toBe(1);
    });

    it('rejects when no code was issued', async () => {
      const { service } = pending({ emailVerificationToken: null });
      const err = await failure(service.verifyOtp('a@test.local', '123456'));
      expect(err.code).toBe('OTP_INVALID');
    });

    it('verifies, clears the counters and returns a session', async () => {
      const { service, users, mail, jwt } = pending({
        failedOtpAttempts: 3,
        otpLockedUntil: new Date(Date.now() - 1000),
      });
      const res = await service.verifyOtp('a@test.local', '123456');
      expect(users.rows[0]).toMatchObject({
        isEmailVerified: true,
        emailVerificationToken: null,
        emailVerificationExpiry: null,
        failedOtpAttempts: 0,
        otpLockedUntil: null,
      });
      expect(res.user).toMatchObject({ id: 'u1', email: 'a@test.local' });
      expect(jwt.decode(res.accessToken)).toMatchObject({
        sub: 'u1',
        typ: 'access',
      });
      expect(jwt.decode(res.refreshToken)).toMatchObject({
        sub: 'u1',
        typ: 'refresh',
        jti: expect.any(String),
      });
      expect(mail.sendWelcomeEmail).toHaveBeenCalled();
      expect(mail.sendNewUserNotificationEmail).toHaveBeenCalled();
    });
  });

  describe('resendOtp', () => {
    it('answers generically for an unknown email without mailing', async () => {
      const { service, mail } = setup();
      const res = await service.resendOtp('x@test.local', 'en');
      expect(res.message).toBeTruthy();
      expect(mail.sendOtpEmail).not.toHaveBeenCalled();
    });

    it('says already verified for a verified user', async () => {
      const { service, users, mail } = setup();
      users.insert({ email: 'a@test.local' });
      const generic = await service.resendOtp('x@test.local', 'en');
      const res = await service.resendOtp('a@test.local', 'en');
      expect(res.message).not.toBe(generic.message);
      expect(mail.sendOtpEmail).not.toHaveBeenCalled();
    });

    it('issues a fresh code to an unverified user', async () => {
      const { service, users, mail } = setup();
      users.insert({
        email: 'a@test.local',
        isEmailVerified: false,
        emailVerificationToken: '111111',
      });
      await service.resendOtp('a@test.local');
      const code = users.rows[0].emailVerificationToken;
      expect(code).toMatch(/^\d{6}$/);
      expect(mail.sendOtpEmail).toHaveBeenCalledWith(
        'a@test.local',
        'User',
        code,
        'ar-EG',
      );
    });
  });

  describe('login', () => {
    const creds = { email: 'a@test.local', password: 'Passw0rd!' };

    it('rejects an unknown email and a guest the same way', async () => {
      const { service, users } = setup();
      users.insert({ email: 'g@test.local', isGuest: true });
      for (const email of ['x@test.local', 'g@test.local']) {
        const err = await failure(service.login({ ...creds, email }));
        expect(err).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
      }
    });

    it('counts wrong passwords and locks on the fifth with a mail', async () => {
      const { service, users, mail, audit } = setup();
      users.insert({ email: 'a@test.local' });
      for (let i = 1; i <= 5; i++) {
        const err = await failure(
          service.login({ ...creds, password: 'wrong' }),
        );
        expect(err.code).toBe('INVALID_CREDENTIALS');
        expect(users.rows[0].failedLoginAttempts).toBe(i);
      }
      expect(minutesFromNow(users.rows[0].lockedUntil)).toBeCloseTo(15, 0);
      expect(mail.sendAccountLockedEmail).toHaveBeenCalledTimes(1);
      expect(audit.log).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: 'user.account_locked' }),
      );
      const locked = await failure(service.login(creds));
      expect(locked).toMatchObject({ status: 403, code: 'ACCOUNT_LOCKED' });
      expect(locked.params.mins).toBe(15);
    });

    it('clears the counters on success', async () => {
      const { service, users } = setup();
      users.insert({
        email: 'a@test.local',
        failedLoginAttempts: 3,
        lockedUntil: new Date(Date.now() - 1000),
      });
      const res: any = await service.login(creds);
      expect(res.accessToken).toBeTruthy();
      expect(users.rows[0]).toMatchObject({
        failedLoginAttempts: 0,
        lockedUntil: null,
      });
    });

    it('asks an unverified user to verify and mails a new code', async () => {
      const { service, users, mail } = setup();
      users.insert({ email: 'a@test.local', isEmailVerified: false });
      const res: any = await service.login(creds, { locale: 'en' });
      expect(res).toEqual({
        requiresVerification: true,
        email: 'a@test.local',
        message: expect.any(String),
      });
      expect(res.accessToken).toBeUndefined();
      expect(mail.sendOtpEmail).toHaveBeenCalledWith(
        'a@test.local',
        'User',
        users.rows[0].emailVerificationToken,
        'ar-EG',
      );
    });

    it('refuses a banned user with the suspension error', async () => {
      const { service, users } = setup();
      users.insert({
        email: 'a@test.local',
        isBanned: true,
        banReason: 'cheating',
      });
      const err = await failure(service.login(creds));
      expect(err).toMatchObject({
        status: 403,
        code: 'ACCOUNT_SUSPENDED_REASON',
        params: { reason: 'cheating' },
      });
      users.rows[0].banReason = null;
      expect(await failure(service.login(creds))).toMatchObject({
        status: 403,
        code: 'ACCOUNT_SUSPENDED',
      });
    });

    it('does not reveal a ban to a wrong password', async () => {
      const { service, users } = setup();
      users.insert({ email: 'a@test.local', isBanned: true });
      const err = await failure(service.login({ ...creds, password: 'x' }));
      expect(err.code).toBe('INVALID_CREDENTIALS');
    });
  });

  describe('refreshToken', () => {
    async function withSession() {
      const s = setup();
      s.users.insert({ id: 'u1', email: 'a@test.local' });
      const session: any = await s.service.login({
        email: 'a@test.local',
        password: 'Passw0rd!',
      });
      return { ...s, session };
    }

    it('rejects a token that does not verify', async () => {
      const { service } = setup();
      const err = await failure(service.refreshToken('garbage'));
      expect(err).toMatchObject({ status: 401, code: 'REFRESH_INVALID' });
    });

    it('rejects an access token', async () => {
      const { service, session } = await withSession();
      const err = await failure(service.refreshToken(session.accessToken));
      expect(err.code).toBe('REFRESH_NOT_REFRESH');
    });

    it('rotates: returns a new pair and denylists the used jti until it expires', async () => {
      const { service, session, redis, jwt } = await withSession();
      const res = await service.refreshToken(session.refreshToken);
      expect(res.refreshToken).not.toBe(session.refreshToken);
      const { jti, exp } = jwt.decode(session.refreshToken);
      const call = redis.client.set.mock.calls.find(
        (c: unknown[]) => c[0] === `auth:deny:${jti}`,
      );
      expect(call?.[2]).toBe('EX');
      expect(call?.[3]).toBeGreaterThan(exp - Date.now() / 1000 - 5);
      const reuse = await failure(service.refreshToken(session.refreshToken));
      expect(reuse.code).toBe('REFRESH_REVOKED');
    });

    it('rejects a token issued before logout-everywhere', async () => {
      const { service, session, redis } = await withSession();
      await redis.client.set('auth:revoked:u1', String(Date.now() + 5000));
      const err = await failure(service.refreshToken(session.refreshToken));
      expect(err.code).toBe('SESSION_SIGNED_OUT');
    });

    it('accepts a token issued after logout-everywhere', async () => {
      const { service, session, redis } = await withSession();
      await redis.client.set('auth:revoked:u1', String(Date.now() - 5000));
      await expect(
        service.refreshToken(session.refreshToken),
      ).resolves.toHaveProperty('accessToken');
    });

    it('says a banned user is suspended, before the sign-out a ban also sets', async () => {
      const { service, session, users, redis } = await withSession();
      users.rows[0].isBanned = true;
      users.rows[0].banReason = 'abuse in a room';
      await redis.client.set('auth:revoked:u1', String(Date.now() + 60_000));
      const err = await failure(service.refreshToken(session.refreshToken));
      expect(err.status).toBe(403);
      expect(err.code).toBe('ACCOUNT_SUSPENDED_REASON');
    });

    it('rejects a deleted user', async () => {
      const { service, users, jwt } = await withSession();
      users.rows.length = 0;
      const other = await jwt.signAsync({
        sub: 'u1',
        typ: 'refresh',
        jti: 'j2',
      });
      expect((await failure(service.refreshToken(other))).code).toBe(
        'UNAUTHORIZED',
      );
    });
  });

  describe('logout', () => {
    it('denylists the caller’s own refresh token only', async () => {
      const { service, redis, jwt } = setup();
      const mine = await jwt.signAsync({ sub: 'u1', jti: 'mine' });
      const theirs = await jwt.signAsync({ sub: 'u2', jti: 'theirs' });
      await service.logout('u1', mine);
      await service.logout('u1', theirs);
      await service.logout('u1', 'not-a-jwt');
      expect(redis.store.kv.has('auth:deny:mine')).toBe(true);
      expect(redis.store.kv.has('auth:deny:theirs')).toBe(false);
      expect(redis.store.kv.has('auth:revoked:u1')).toBe(false);
    });

    it('stamps the revocation time for logout everywhere', async () => {
      const { service, redis, audit } = setup();
      const before = Date.now();
      const res = await service.logout('u1', undefined, true);
      expect(res).toEqual({ loggedOut: true, everywhere: true });
      expect(
        Number(redis.store.kv.get('auth:revoked:u1')),
      ).toBeGreaterThanOrEqual(before);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'user.logout_all' }),
      );
    });
  });

  describe('createGuest', () => {
    it('is refused when guest_play is off', async () => {
      const { service } = setup({ guest_play: false });
      const err = await failure(service.createGuest({}));
      expect(err).toMatchObject({ status: 403, code: 'GUEST_PLAY_OFF' });
    });

    it('is not held back by the IP velocity limit, and is not counted', async () => {
      const { service, prisma } = setup();
      prisma.signupAttempt.count.mockResolvedValue(99);
      const res = await service.createGuest({}, { ip: '9.9.9.9' });
      expect(res.user.isGuest).toBe(true);
      expect(prisma.signupAttempt.count).not.toHaveBeenCalled();
      expect(prisma.signupAttempt.create).not.toHaveBeenCalled();
    });

    it('creates a verified guest with a placeholder email and hides it', async () => {
      const { service, users, prisma } = setup();
      const res = await service.createGuest(
        { name: '  ضيف  ', locale: 'ar', country: 'sa' },
        { ip: '9.9.9.9' },
      );
      const row = users.rows[0];
      expect(row).toMatchObject({
        name: 'ضيف',
        locale: 'ar',
        country: 'SA',
        isGuest: true,
        isEmailVerified: true,
      });
      expect(row.email).toBe(`guest+${row.id}@guest.invalid`);
      expect(res.user.email).toBeNull();
      expect(res.user.isGuest).toBe(true);
      expect(prisma.signupAttempt.create).not.toHaveBeenCalled();
    });

    it('numbers an unnamed guest in the guest’s language', async () => {
      const { service, users } = setup();
      await service.createGuest({ name: '   ', locale: 'en' });
      await service.createGuest({ locale: 'ar' });
      await service.createGuest({ locale: 'ar-EG' });
      await service.createGuest({}, { locale: 'en' });
      await service.createGuest({});
      const names = users.rows.map((r) => r.name as string);
      expect(names[0]).toMatch(/^Guest [1-9]\d{3}$/);
      expect(names[1]).toMatch(/^ضيف [1-9]\d{3}$/);
      expect(names[2]).toMatch(/^ضيف [1-9]\d{3}$/);
      expect(names[3]).toMatch(/^Guest [1-9]\d{3}$/);
      // No locale anywhere: the default one, Egyptian Arabic.
      expect(names[4]).toMatch(/^ضيف [1-9]\d{3}$/);
    });
  });

  describe('guest upgrade', () => {
    const ME = { id: 'g1', isGuest: true, locale: 'ar-EG' };
    const UP = {
      name: 'Omar',
      email: 'Omar.Up@Example.com',
      password: 'Passw0rd!',
      ageConfirmed: true,
    };

    function guest(over: Row = {}) {
      const s = setup();
      s.users.insert({
        id: 'g1',
        email: 'guest+g1@guest.invalid',
        name: 'Guest',
        isGuest: true,
        xp: 40,
        ...over,
      });
      return s;
    }

    async function held(s: ReturnType<typeof setup>): Promise<Row | null> {
      const raw = await s.redis.client.get(guestUpgradeKey('g1'));
      return raw ? (JSON.parse(raw) as Row) : null;
    }

    it('is refused for an account that is not a guest', async () => {
      const { service, users } = setup();
      users.insert({ id: 'u1', email: 'u@test.local' });
      const member = { id: 'u1', isGuest: false, locale: 'en' };
      for (const p of [
        service.requestGuestUpgrade(member, UP),
        service.resendGuestUpgrade(member),
        service.confirmGuestUpgrade('u1', '123456'),
        service.confirmGuestUpgrade('missing', '123456'),
      ])
        expect(await failure(p)).toMatchObject({
          status: 403,
          code: 'NOT_A_GUEST',
        });
    });

    it('refuses a disposable email and one that is already registered', async () => {
      const s = guest();
      s.users.insert({
        email: 'OmarTest@gmail.com',
        normalizedEmail: 'omartest@gmail.com',
      });
      expect(
        await failure(
          s.service.requestGuestUpgrade(ME, {
            ...UP,
            email: 'x@mailinator.com',
          }),
        ),
      ).toMatchObject({ status: 400, code: 'DISPOSABLE_EMAIL' });
      expect(
        await failure(
          s.service.requestGuestUpgrade(ME, {
            ...UP,
            email: 'omar.test+promo@googlemail.com',
          }),
        ),
      ).toMatchObject({ status: 409, code: 'EMAIL_ALREADY_REGISTERED' });
      expect(await held(s)).toBeNull();
    });

    it('is refused past the IP velocity limit, and nothing is held or mailed', async () => {
      const s = guest();
      s.prisma.signupAttempt.count.mockResolvedValue(5);
      expect(
        await failure(s.service.requestGuestUpgrade(ME, UP, { ip: '1.2.3.4' })),
      ).toMatchObject({ status: 403, code: 'SIGNUP_VELOCITY' });
      expect(await held(s)).toBeNull();
      expect(s.mail.sendOtpEmail).not.toHaveBeenCalled();
    });

    it('holds the sign-up in Redis and leaves the guest row alone', async () => {
      const s = guest();
      s.prisma.signupAttempt.count.mockResolvedValue(4);
      const res = await s.service.requestGuestUpgrade(
        ME,
        { ...UP, country: 'eg' },
        { ip: '1.2.3.4', locale: 'en' },
      );
      expect(res).toEqual({
        message: expect.any(String),
        email: UP.email,
        requiresVerification: true,
      });
      const pending = await held(s);
      expect(pending).toMatchObject({
        email: UP.email,
        normalizedEmail: 'omar.up@example.com',
        password: 'hashed:Passw0rd!',
        name: 'Omar',
        country: 'EG',
        locale: 'en',
      });
      expect(pending!.otp).toMatch(/^\d{6}$/);
      expect(s.redis.client.set).toHaveBeenCalledWith(
        guestUpgradeKey('g1'),
        expect.any(String),
        'EX',
        600,
      );
      expect(s.mail.sendOtpEmail).toHaveBeenCalledWith(
        UP.email,
        'Omar',
        pending!.otp,
        'en',
      );
      expect(s.users.rows).toHaveLength(1);
      expect(s.users.rows[0]).toMatchObject({
        email: 'guest+g1@guest.invalid',
        isGuest: true,
        emailVerificationToken: null,
      });
      // The account is counted once it exists: when the code is confirmed.
      expect(s.prisma.signupAttempt.count).toHaveBeenCalledWith({
        where: expect.objectContaining({ ipHash: hashIp('1.2.3.4') }),
      });
      expect(s.prisma.signupAttempt.create).not.toHaveBeenCalled();
    });

    it('lets a second request replace the first, so a typo is not kept', async () => {
      const s = guest();
      await s.service.requestGuestUpgrade(ME, {
        ...UP,
        email: 'typo@test.local',
      });
      await s.service.requestGuestUpgrade(ME, UP);
      expect((await held(s))!.email).toBe(UP.email);
      expect(s.users.rows).toHaveLength(1);
    });

    it('resends a fresh code for the held sign-up, and nothing without one', async () => {
      const s = guest();
      await s.service.resendGuestUpgrade(ME);
      expect(s.mail.sendOtpEmail).not.toHaveBeenCalled();
      await s.service.requestGuestUpgrade(ME, UP);
      const first = (await held(s))!.otp;
      let next = first;
      for (let i = 0; i < 5 && next === first; i++) {
        await s.service.resendGuestUpgrade(ME);
        next = (await held(s))!.otp;
      }
      expect(next).not.toBe(first);
      expect(s.mail.sendOtpEmail).toHaveBeenLastCalledWith(
        UP.email,
        'Omar',
        next,
        'ar-EG',
      );
    });

    it('counts a wrong or missing code and locks on the fifth', async () => {
      const s = guest();
      expect(
        await failure(s.service.confirmGuestUpgrade('g1', '123456')),
      ).toMatchObject({ status: 400, code: 'OTP_INVALID' });
      expect(s.users.rows[0].failedOtpAttempts).toBe(1);
      await s.service.requestGuestUpgrade(ME, UP);
      const { otp } = (await held(s))!;
      const wrong = otp === '000000' ? '111111' : '000000';
      for (let i = 2; i <= 5; i++)
        await failure(s.service.confirmGuestUpgrade('g1', wrong));
      expect(minutesFromNow(s.users.rows[0].otpLockedUntil)).toBeCloseTo(15, 0);
      expect(
        await failure(s.service.confirmGuestUpgrade('g1', otp)),
      ).toMatchObject({ status: 403, code: 'OTP_LOCKED' });
      expect(s.users.rows[0].isGuest).toBe(true);
    });

    it('turns the guest into an account with the same id and progress', async () => {
      const s = guest({ failedOtpAttempts: 2 });
      await s.service.requestGuestUpgrade(ME, {
        ...UP,
        locale: 'en',
        signupSource: 'ad',
      });
      const { otp } = (await held(s))!;
      const res = await s.service.confirmGuestUpgrade('g1', otp, {
        ip: '1.2.3.4',
      });
      expect(s.users.rows).toHaveLength(1);
      expect(s.users.rows[0]).toMatchObject({
        id: 'g1',
        email: UP.email,
        normalizedEmail: 'omar.up@example.com',
        password: 'hashed:Passw0rd!',
        name: 'Omar',
        locale: 'en',
        signupSource: 'ad',
        isGuest: false,
        isEmailVerified: true,
        failedOtpAttempts: 0,
        otpLockedUntil: null,
        xp: 40,
      });
      expect(s.users.rows[0].ageConfirmedAt).toBeInstanceOf(Date);
      expect(res.user).toMatchObject({
        id: 'g1',
        email: UP.email,
        isGuest: false,
        xp: 40,
      });
      expect(s.jwt.decode(res.accessToken)).toMatchObject({ sub: 'g1' });
      expect(await held(s)).toBeNull();
      expect(s.mail.sendWelcomeEmail).toHaveBeenCalledWith(
        UP.email,
        'Omar',
        'en',
      );
      expect(s.prisma.signupAttempt.create).toHaveBeenCalledWith({
        data: {
          ipHash: hashIp('1.2.3.4'),
          normalizedEmail: 'omar.up@example.com',
          succeeded: true,
        },
      });
      // The same person can now log in with the password they chose.
      const login = await s.service.login({
        email: UP.email,
        password: UP.password,
      });
      expect((login as Row).user.id).toBe('g1');
    });

    it('keeps the guest locale when the request names none', async () => {
      const s = guest({ locale: 'ar' });
      await s.service.requestGuestUpgrade({ ...ME, locale: 'ar' }, UP);
      const { otp } = (await held(s))!;
      await s.service.confirmGuestUpgrade('g1', otp);
      expect(s.users.rows[0].locale).toBe('ar');
    });

    it('answers 409 and drops the held sign-up when the email was taken meanwhile', async () => {
      const s = guest();
      await s.service.requestGuestUpgrade(ME, UP);
      const { otp } = (await held(s))!;
      s.prisma.user.update.mockRejectedValueOnce(
        Object.assign(new Error('unique'), { code: 'P2002' }),
      );
      expect(
        await failure(s.service.confirmGuestUpgrade('g1', otp)),
      ).toMatchObject({ status: 409, code: 'EMAIL_ALREADY_REGISTERED' });
      expect(await held(s)).toBeNull();
      expect(s.users.rows[0].isGuest).toBe(true);
    });

    it('answers NOT_A_GUEST when the row stopped being a guest mid-request', async () => {
      const s = guest();
      await s.service.requestGuestUpgrade(ME, UP);
      const { otp } = (await held(s))!;
      s.prisma.user.update.mockRejectedValueOnce(
        Object.assign(new Error('gone'), { code: 'P2025' }),
      );
      expect(
        await failure(s.service.confirmGuestUpgrade('g1', otp)),
      ).toMatchObject({ status: 403, code: 'NOT_A_GUEST' });
    });
  });

  describe('social login', () => {
    const google = { email: 'g@test.local', name: 'G', googleId: 'gid-1' };

    it('requires an email', async () => {
      const { service } = setup();
      const err = await failure(service.googleLogin({ ...google, email: '' }));
      expect(err).toMatchObject({ status: 400, code: 'SOCIAL_NO_EMAIL' });
    });

    it('creates a verified user on first sign-in', async () => {
      const { service, users, mail, prisma } = setup();
      const res = await service.googleLogin(
        google,
        { ip: '1.1.1.1', locale: 'en' },
        undefined,
        true,
      );
      expect(res.isNewUser).toBe(true);
      expect(users.rows[0]).toMatchObject({
        email: 'g@test.local',
        googleId: 'gid-1',
        isEmailVerified: true,
        locale: 'en',
      });
      expect(users.rows[0].ageConfirmedAt).toBeInstanceOf(Date);
      expect(mail.sendWelcomeEmail).toHaveBeenCalled();
      expect(prisma.signupAttempt.create).toHaveBeenCalled();
    });

    it('names the user from the email when the provider gives no name', async () => {
      const { service, users } = setup();
      await service.appleLogin({
        email: 'x.y@test.local',
        name: '',
        appleId: 'a1',
      });
      expect(users.rows[0]).toMatchObject({ name: 'x.y', appleId: 'a1' });
    });

    it('refuses a disposable email and velocity on a new account', async () => {
      const a = setup();
      expect(
        (
          await failure(
            a.service.googleLogin({ ...google, email: 'z@mailinator.com' }),
          )
        ).code,
      ).toBe('DISPOSABLE_EMAIL');
      const b = setup();
      b.prisma.signupAttempt.count.mockResolvedValue(5);
      expect(
        (await failure(b.service.googleLogin(google, { ip: '1.1.1.1' }))).code,
      ).toBe('SIGNUP_VELOCITY');
    });

    it('signs an existing email user in and links the provider id', async () => {
      const { service, users, mail } = setup();
      users.insert({ id: 'u1', email: 'g@test.local', isEmailVerified: false });
      const res = await service.googleLogin(google);
      expect(res.isNewUser).toBe(false);
      expect(res.user.id).toBe('u1');
      expect(users.rows[0]).toMatchObject({
        googleId: 'gid-1',
        isEmailVerified: true,
      });
      expect(mail.sendWelcomeEmail).not.toHaveBeenCalled();
    });

    it('drops the password of an unconfirmed sign-up the provider now verifies', async () => {
      const { service, users } = setup();
      users.insert({ id: 'u1', email: 'g@test.local', isEmailVerified: false });
      await service.googleLogin(google);
      expect(users.rows[0].isEmailVerified).toBe(true);
      expect(users.rows[0].password).not.toBe('hashed:Passw0rd!');
      await expect(
        service.login({ email: 'g@test.local', password: 'Passw0rd!' }),
      ).rejects.toMatchObject({ status: 401 });
    });

    it('keeps the password of a confirmed account it links', async () => {
      const { service, users } = setup();
      users.insert({ id: 'u1', email: 'g@test.local' });
      await service.googleLogin(google);
      expect(users.rows[0]).toMatchObject({
        googleId: 'gid-1',
        password: 'hashed:Passw0rd!',
      });
    });

    it('finds a user by provider id even after an email change', async () => {
      const { service, users } = setup();
      users.insert({ id: 'u1', email: 'old@test.local', appleId: 'a1' });
      const res = await service.appleLogin({
        email: 'new@test.local',
        name: '',
        appleId: 'a1',
      });
      expect(res.user.id).toBe('u1');
      expect(users.rows).toHaveLength(1);
    });

    it('signs a known Apple user in when the token names no email', async () => {
      const { service, users } = setup();
      users.insert({ id: 'u1', email: 'a@test.local', appleId: 'a1' });
      const res = await service.appleLogin({
        email: '',
        name: '',
        appleId: 'a1',
      });
      expect(res).toMatchObject({ isNewUser: false, user: { id: 'u1' } });
      expect(users.rows[0].email).toBe('a@test.local');
    });

    it('makes no account for an unknown Apple user without an email', async () => {
      const { service, users } = setup();
      const err = await failure(
        service.appleLogin({ email: '', name: '', appleId: 'a-new' }),
      );
      expect(err).toMatchObject({ status: 400, code: 'SOCIAL_NO_EMAIL' });
      expect(users.rows).toHaveLength(0);
    });

    it('prefers the account of the provider id over one that holds the email', async () => {
      const { service, users } = setup();
      users.insert({ id: 'by-email', email: 'shared@test.local' });
      users.insert({
        id: 'by-apple',
        email: 'relay@test.local',
        appleId: 'a1',
      });
      const res = await service.appleLogin({
        email: 'shared@test.local',
        name: '',
        appleId: 'a1',
      });
      expect(res.user.id).toBe('by-apple');
      expect(users.find({ id: 'by-email' }).appleId).toBeNull();
    });

    it('upgrades a guest in place so the id is kept', async () => {
      const { service, users, prisma } = setup();
      users.insert({
        id: '11111111-1111-4111-8111-111111111111',
        email: 'guest+x@guest.invalid',
        isGuest: true,
      });
      const res = await service.googleLogin(
        google,
        { ip: '1.1.1.1' },
        '11111111-1111-4111-8111-111111111111',
        true,
      );
      expect(res.isNewUser).toBe(true);
      expect(res.user.id).toBe('11111111-1111-4111-8111-111111111111');
      expect(users.rows).toHaveLength(1);
      expect(users.rows[0]).toMatchObject({
        email: 'g@test.local',
        googleId: 'gid-1',
        isGuest: false,
      });
      expect(users.rows[0].ageConfirmedAt).toBeInstanceOf(Date);
      // Becoming an account is what the IP limit counts, guest or not.
      expect(prisma.signupAttempt.create).toHaveBeenCalledWith({
        data: {
          ipHash: hashIp('1.1.1.1'),
          normalizedEmail: 'g@test.local',
          succeeded: true,
        },
      });
    });

    it('holds a guest to the IP velocity limit when it becomes an account', async () => {
      const { service, users, prisma } = setup();
      users.insert({
        id: '11111111-1111-4111-8111-111111111111',
        email: 'guest+x@guest.invalid',
        isGuest: true,
      });
      prisma.signupAttempt.count.mockResolvedValue(5);
      const err = await failure(
        service.googleLogin(
          google,
          { ip: '1.1.1.1' },
          '11111111-1111-4111-8111-111111111111',
        ),
      );
      expect(err.code).toBe('SIGNUP_VELOCITY');
      expect(users.rows[0].isGuest).toBe(true);
    });

    it('ignores a guestUserId that is not a guest', async () => {
      const { service, users } = setup();
      users.insert({ id: 'real', email: 'r@test.local' });
      const res = await service.googleLogin(google, {}, 'real');
      expect(res.user.id).not.toBe('real');
      expect(users.rows).toHaveLength(2);
    });

    it('refuses a banned user with the suspension error', async () => {
      const { service, users } = setup();
      users.insert({
        email: 'g@test.local',
        googleId: 'gid-1',
        isBanned: true,
        banReason: 'spam',
      });
      const err = await failure(service.googleLogin(google));
      expect(err).toMatchObject({
        status: 403,
        code: 'ACCOUNT_SUSPENDED_REASON',
        params: { reason: 'spam' },
      });
      users.rows[0].banReason = null;
      const apple = await failure(
        service.appleLogin({ email: 'g@test.local', name: '', appleId: 'a9' }),
      );
      expect(apple).toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' });
    });

    it('refuses to upgrade a banned guest', async () => {
      const { service, users } = setup();
      users.insert({
        id: 'g1',
        email: 'guest+g1@guest.invalid',
        isGuest: true,
        isBanned: true,
      });
      const err = await failure(service.googleLogin(google, {}, 'g1'));
      expect(err.code).toBe('ACCOUNT_SUSPENDED');
      expect(users.rows[0].isGuest).toBe(true);
    });
  });

  describe('password reset', () => {
    function withCode(over: Row = {}) {
      const s = setup();
      s.users.insert({
        id: 'u1',
        email: 'a@test.local',
        passwordResetToken: '654321',
        passwordResetExpiry: new Date(Date.now() + 60_000),
        failedLoginAttempts: 4,
        lockedUntil: new Date(Date.now() + 60_000),
        ...over,
      });
      return s;
    }

    it('forgotPassword answers generically and mails only real users', async () => {
      const { service, users, mail } = setup();
      users.insert({ email: 'g@test.local', isGuest: true });
      users.insert({ email: 'a@test.local' });
      const a = await service.forgotPassword('x@test.local');
      const b = await service.forgotPassword('g@test.local');
      const c = await service.forgotPassword('a@test.local');
      expect(a).toEqual(b);
      expect(c).toEqual(a);
      expect(mail.sendPasswordResetCodeEmail).toHaveBeenCalledTimes(1);
      const row = users.rows[1];
      expect(row.passwordResetToken).toMatch(/^\d{6}$/);
      expect(minutesFromNow(row.passwordResetExpiry)).toBeCloseTo(10, 0);
    });

    it('resets the password, clears the code and the login lock', async () => {
      const { service, users, mail } = withCode();
      const res = await service.resetPassword(
        'a@test.local',
        '654321',
        'NewPassw0rd',
        'en',
      );
      expect(res.message).toBeTruthy();
      expect(users.rows[0]).toMatchObject({
        password: 'hashed:NewPassw0rd',
        passwordResetToken: null,
        passwordResetExpiry: null,
        failedLoginAttempts: 0,
        lockedUntil: null,
        isEmailVerified: true,
      });
      expect(mail.sendPasswordChangedEmail).toHaveBeenCalled();
    });

    it.each([
      ['a wrong code', {}, '000000'],
      [
        'an expired code',
        { passwordResetExpiry: new Date(Date.now() - 1) },
        '654321',
      ],
      ['no code issued', { passwordResetToken: null }, '654321'],
      ['a guest', { isGuest: true }, '654321'],
    ])('rejects %s', async (_label, over, code) => {
      const { service } = withCode(over);
      const err = await failure(
        service.resetPassword('a@test.local', code, 'NewPassw0rd'),
      );
      expect(err).toMatchObject({ status: 400, code: 'OTP_INVALID' });
    });

    it('rejects an unknown email', async () => {
      const { service } = setup();
      const err = await failure(
        service.resetPassword('x@test.local', '123456', 'NewPassw0rd'),
      );
      expect(err.code).toBe('OTP_INVALID');
    });

    it('locks after five wrong codes so the code cannot be brute-forced', async () => {
      const { service, users } = withCode();
      for (let i = 1; i <= 5; i++) {
        const err = await failure(
          service.resetPassword('a@test.local', '000000', 'NewPassw0rd'),
        );
        expect(err.code).toBe('OTP_INVALID');
        expect(users.rows[0].failedOtpAttempts).toBe(i);
      }
      expect(minutesFromNow(users.rows[0].otpLockedUntil)).toBeCloseTo(15, 0);
      const locked = await failure(
        service.resetPassword('a@test.local', '654321', 'NewPassw0rd'),
      );
      expect(locked).toMatchObject({
        status: 403,
        code: 'OTP_LOCKED',
        params: { mins: 15 },
      });
      expect(users.rows[0].password).toBe('hashed:Passw0rd!');
    });

    it('clears the attempt counter on a successful reset', async () => {
      const { service, users } = withCode({ failedOtpAttempts: 3 });
      await service.resetPassword('a@test.local', '654321', 'NewPassw0rd');
      expect(users.rows[0]).toMatchObject({
        failedOtpAttempts: 0,
        otpLockedUntil: null,
      });
    });
  });

  describe('profile', () => {
    it('getProfile hides a guest email and normalizes the subscription', async () => {
      const { service, users } = setup();
      users.insert({ id: 'g', email: 'guest+g@guest.invalid', isGuest: true });
      users.insert({
        id: 'u',
        email: 'u@test.local',
        subscription: {
          planSlug: 'pro',
          status: 'ACTIVE',
          currentPeriodEnd: null,
          extra: 1,
        },
      });
      expect((await service.getProfile('g')).email).toBeNull();
      const u = await service.getProfile('u');
      expect(u.email).toBe('u@test.local');
      expect(u.subscription).toEqual({
        planSlug: 'pro',
        status: 'ACTIVE',
        currentPeriodEnd: null,
      });
      expect((await failure(service.getProfile('missing'))).code).toBe(
        'UNAUTHORIZED',
      );
    });

    it('updateProfile refuses a taken username', async () => {
      const { service, users } = setup();
      users.insert({ id: 'a', email: 'a@test.local', username: 'taken' });
      users.insert({ id: 'b', email: 'b@test.local' });
      const err = await failure(
        service.updateProfile('b', { username: 'taken' }),
      );
      expect(err).toMatchObject({ status: 409, code: 'USERNAME_TAKEN' });
      await expect(
        service.updateProfile('a', { username: 'taken' }),
      ).resolves.toBeTruthy();
    });

    it('updateProfile writes only the given fields and uppercases country', async () => {
      const { service, users } = setup();
      users.insert({ id: 'a', email: 'a@test.local', bio: 'keep' });
      const res = await service.updateProfile('a', {
        country: 'eg',
        pushEnabled: false,
      });
      expect(res).toMatchObject({
        country: 'EG',
        pushEnabled: false,
        bio: 'keep',
      });
      await service.updateProfile('a', { country: '' });
      expect(users.rows[0].country).toBeNull();
    });

    it('keeps one country code for Palestine, whichever way the account is made or edited', async () => {
      const { service, users } = setup();
      await service.register({ ...REG, country: 'il' }, { ip: '9.9.9.8' });
      await service.createGuest(
        { name: 'ضيف', country: 'IL' },
        { ip: '9.9.9.9' },
      );
      expect(users.rows.map((row) => row.country)).toEqual(['PS', 'PS']);
      users.insert({ id: 'a', email: 'a@test.local' });
      expect(await service.updateProfile('a', { country: 'il' })).toMatchObject(
        { country: 'PS' },
      );
      expect(await service.updateProfile('a', { country: 'ps' })).toMatchObject(
        { country: 'PS' },
      );
    });

    it('updateProfile sets the picture from an uploaded asset', async () => {
      const { service, users, media } = setup();
      users.insert({ id: 'a', email: 'a@test.local' });
      const res = await service.updateProfile('a', { avatarMediaId: 'm1' });
      expect(media.assertAvatarAsset).toHaveBeenCalledWith('a', 'm1');
      expect(users.rows[0]).toMatchObject({
        avatarMediaId: 'm1',
        avatarUrl: 'http://api.test/api/media/m1/avatar',
      });
      expect(res.avatarUrl).toBe('http://api.test/api/media/m1/avatar');
      expect(media.remove).not.toHaveBeenCalled();
    });

    it('updateProfile refuses an asset the media service rejects', async () => {
      const { service, users, media } = setup();
      users.insert({ id: 'a', email: 'a@test.local', avatarMediaId: 'old' });
      media.assertAvatarAsset.mockRejectedValue(new Error('not yours'));
      await expect(
        service.updateProfile('a', { avatarMediaId: 'm1' }),
      ).rejects.toThrow('not yours');
      expect(users.rows[0].avatarMediaId).toBe('old');
      expect(media.remove).not.toHaveBeenCalled();
    });

    it('updateProfile deletes the picture it replaces, not the same one again', async () => {
      const { service, users, media } = setup();
      users.insert({
        id: 'a',
        email: 'a@test.local',
        avatarMediaId: 'old',
        avatarUrl: 'http://api.test/api/media/old/avatar',
      });
      await service.updateProfile('a', { avatarMediaId: 'new' });
      expect(media.remove).toHaveBeenCalledWith('a', 'old');
      media.remove.mockClear();
      await service.updateProfile('a', { avatarMediaId: 'new' });
      expect(media.remove).not.toHaveBeenCalled();
    });

    it.each([
      ['avatarMediaId: null', { avatarMediaId: null }],
      ['avatarUrl: null', { avatarUrl: null }],
    ])('updateProfile clears the picture with %s', async (_label, patch) => {
      const { service, users, media } = setup();
      users.insert({
        id: 'a',
        email: 'a@test.local',
        avatarMediaId: 'old',
        avatarUrl: 'http://api.test/api/media/old/avatar',
      });
      await service.updateProfile('a', patch);
      expect(users.rows[0]).toMatchObject({
        avatarMediaId: null,
        avatarUrl: null,
      });
      expect(media.remove).toHaveBeenCalledWith('a', 'old');
    });

    it('updateProfile leaves the picture alone when it is not mentioned', async () => {
      const { service, users, media } = setup();
      users.insert({
        id: 'a',
        email: 'a@test.local',
        avatarMediaId: 'old',
        avatarUrl: 'keep',
      });
      await service.updateProfile('a', { bio: 'hi' });
      expect(users.rows[0]).toMatchObject({
        avatarMediaId: 'old',
        avatarUrl: 'keep',
      });
      expect(media.assertAvatarAsset).not.toHaveBeenCalled();
      expect(media.remove).not.toHaveBeenCalled();
    });
  });

  describe('deleteAccount', () => {
    it('writes a tombstone for a real user and mails them', async () => {
      const { service, users, prisma, mail } = setup();
      users.insert({ id: 'u', email: 'U@Test.local' });
      const res = await service.deleteAccount('u', { ip: '5.5.5.5' });
      expect(res).toEqual({ deleted: true });
      expect(prisma.identityTombstone.upsert).toHaveBeenCalledWith({
        where: { emailHash: emailHash('U@Test.local') },
        update: expect.objectContaining({
          deleteCount: { increment: 1 },
          lastIpHash: hashIp('5.5.5.5'),
        }),
        create: {
          emailHash: emailHash('U@Test.local'),
          deleteCount: 1,
          lastIpHash: hashIp('5.5.5.5'),
        },
      });
      expect(users.rows).toHaveLength(0);
      expect(mail.sendAccountDeletedEmail).toHaveBeenCalled();
    });

    it('records what became of the Apple sign-in, when there was one', async () => {
      const { service, users, audit } = setup();
      users.insert({ id: 'u', email: 'u@test.local' });
      users.insert({ id: 'a', email: 'a@test.local', appleId: 'a1' });
      await service.deleteAccount('u', {}, null);
      expect(audit.log).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ metadata: expect.anything() }),
      );
      await service.deleteAccount('a', {}, 'revoked');
      expect(audit.log).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: 'user.deleted',
          resourceId: 'a',
          metadata: { apple: 'revoked' },
        }),
      );
    });

    it("hands over another player's pinned room before it goes", async () => {
      const { service, users, prisma } = setup();
      users.insert({ id: 'u', email: 'u@test.local' });
      prisma.room.findMany.mockResolvedValueOnce([
        {
          id: 'r1',
          pinnedById: 'owner',
          members: [
            { userId: 'w', role: 'SPECTATOR' },
            { userId: 'p', role: 'PLAYER' },
          ],
        },
        { id: 'r2', pinnedById: 'owner', members: [] },
      ]);
      await service.deleteAccount('u');
      expect(prisma.room.update.mock.calls.map((c: any) => c[0])).toEqual([
        { where: { id: 'r1' }, data: { hostUserId: 'p' } },
        { where: { id: 'r2' }, data: { hostUserId: 'owner' } },
      ]);
      expect(users.rows).toHaveLength(0);
    });

    it('deletes a guest without a tombstone or mail', async () => {
      const { service, users, prisma, mail } = setup();
      users.insert({ id: 'g', email: 'guest+g@guest.invalid', isGuest: true });
      await service.deleteAccount('g');
      expect(prisma.identityTombstone.upsert).not.toHaveBeenCalled();
      expect(mail.sendAccountDeletedEmail).not.toHaveBeenCalled();
      expect(users.rows).toHaveLength(0);
    });

    it('rejects a missing user', async () => {
      const { service } = setup();
      expect((await failure(service.deleteAccount('x'))).code).toBe(
        'UNAUTHORIZED',
      );
    });

    it('remembers a phone account by its number, and writes it no mail', async () => {
      const { service, users, prisma, mail } = setup();
      users.insert({
        id: 'p',
        email: 'a1b2@phone.invalid',
        phone: '+201001234567',
      });
      await service.deleteAccount('p', { ip: '5.5.5.5' });
      expect(prisma.identityTombstone.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { emailHash: phoneHash('+201001234567') },
          create: {
            emailHash: phoneHash('+201001234567'),
            deleteCount: 1,
            lastIpHash: hashIp('5.5.5.5'),
          },
        }),
      );
      expect(mail.sendAccountDeletedEmail).not.toHaveBeenCalled();
      expect(users.rows).toHaveLength(0);
    });

    it('remembers an email account by its email even when it also has a number', async () => {
      const { service, users, prisma, mail } = setup();
      users.insert({ id: 'u', email: 'u@test.local', phone: '+201001234567' });
      await service.deleteAccount('u');
      expect(prisma.identityTombstone.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { emailHash: emailHash('u@test.local') },
        }),
      );
      expect(mail.sendAccountDeletedEmail).toHaveBeenCalled();
    });
  });

  describe('phone sign-in', () => {
    const PHONE = '+201001234567';
    const GUEST = '11111111-1111-4111-8111-111111111111';
    const number = { phone: PHONE, country: 'EG' };

    it('makes a verified account for a new number, with a placeholder email nobody can guess', async () => {
      const { service, users, prisma, mail, audit } = setup();
      const res = await service.phoneLogin(
        { ...number, name: '  Mona  ', signupSource: 'invite' },
        { ip: '1.1.1.1', locale: 'en', userAgent: 'app' },
      );

      expect(res.isNewUser).toBe(true);
      expect(res.accessToken).toEqual(expect.any(String));
      const row = users.rows[0];
      expect(row).toMatchObject({
        phone: PHONE,
        name: 'Mona',
        country: 'EG',
        locale: 'en',
        signupSource: 'invite',
        isEmailVerified: true,
      });
      expect(row.email).toMatch(/^[0-9a-f-]{36}@phone\.invalid$/);
      expect(row.email).not.toContain(row.id);
      expect(row.normalizedEmail).toBe(row.email);
      expect(row.ageConfirmedAt).toBeInstanceOf(Date);
      // Not the password of anything: nobody signs in to this account with one.
      expect(row.password).toMatch(/^hashed:[0-9a-f]{64}$/);

      expect(prisma.signupAttempt.create).toHaveBeenCalledWith({
        data: {
          ipHash: hashIp('1.1.1.1'),
          normalizedEmail: `phone:${phoneHash(PHONE)}`,
          succeeded: true,
        },
      });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'user.register',
          metadata: { method: 'phone' },
          ipAddress: '1.1.1.1',
          userAgent: 'app',
        }),
      );
      expect(mail.sendWelcomeEmail).not.toHaveBeenCalled();
      expect(mail.sendNewUserNotificationEmail).toHaveBeenCalledWith({
        name: 'Mona',
        phone: '+20******4567',
        method: 'phone',
      });
    });

    it('hands the owner their number and no email', async () => {
      const { service } = setup();
      const res = await service.phoneLogin(number);
      expect(res.user).toMatchObject({ phone: PHONE, email: null });
      expect(await service.getProfile(res.user.id)).toMatchObject({
        phone: PHONE,
        email: null,
      });
    });

    it.each([
      ['ar-EG', /^لاعب \d{4}$/],
      ['ar', /^لاعب \d{4}$/],
      ['en', /^Player \d{4}$/],
    ] as const)(
      'names an unnamed %s player with a number',
      async (locale, pattern) => {
        const { service, users } = setup();
        await service.phoneLogin(number, { locale });
        expect(users.rows[0].name).toMatch(pattern);
      },
    );

    it('falls back to the default language when the request names none', async () => {
      const { service, users } = setup();
      await service.phoneLogin(number);
      expect(users.rows[0].locale).toBe('ar-EG');
    });

    it('signs a known number in: same account, nothing rewritten, no sign-up counted', async () => {
      const { service, users, prisma, mail, audit } = setup();
      users.insert({
        id: 'p1',
        email: 'a1b2@phone.invalid',
        phone: PHONE,
        name: 'Mona',
      });
      const res = await service.phoneLogin(
        { ...number, name: 'Someone else' },
        { ip: '1.1.1.1' },
      );

      expect(res.isNewUser).toBe(false);
      expect(res.user.id).toBe('p1');
      expect(users.rows).toHaveLength(1);
      expect(users.rows[0]).toMatchObject({
        name: 'Mona',
        email: 'a1b2@phone.invalid',
      });
      expect(prisma.signupAttempt.count).not.toHaveBeenCalled();
      expect(prisma.signupAttempt.create).not.toHaveBeenCalled();
      expect(mail.sendNewUserNotificationEmail).not.toHaveBeenCalled();
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'user.login',
          metadata: { method: 'phone' },
        }),
      );
    });

    it('refuses a banned account', async () => {
      const { service, users } = setup();
      users.insert({
        email: 'a1b2@phone.invalid',
        phone: PHONE,
        isBanned: true,
        banReason: 'spam',
      });
      expect(await failure(service.phoneLogin(number))).toMatchObject({
        status: 403,
        code: 'ACCOUNT_SUSPENDED_REASON',
      });
    });

    it('holds a new number to the sign-up limit of its address, and a known one to none', async () => {
      const fresh = setup();
      fresh.prisma.signupAttempt.count.mockResolvedValue(5);
      expect(
        await failure(fresh.service.phoneLogin(number, { ip: '1.1.1.1' })),
      ).toMatchObject({ status: 403, code: 'SIGNUP_VELOCITY' });
      expect(fresh.users.rows).toHaveLength(0);

      const known = setup();
      known.prisma.signupAttempt.count.mockResolvedValue(5);
      known.users.insert({ email: 'a1b2@phone.invalid', phone: PHONE });
      await expect(
        known.service.phoneLogin(number, { ip: '1.1.1.1' }),
      ).resolves.toMatchObject({ isNewUser: false });
    });

    describe('with a guest', () => {
      const guestRow = {
        id: GUEST,
        email: `guest+${GUEST}@guest.invalid`,
        name: 'ضيف 4821',
        isGuest: true,
        xp: 340,
        country: 'SA',
      };

      it('turns the guest into the account, keeping its id, name and progress', async () => {
        const { service, users, prisma, audit } = setup();
        users.insert(guestRow);
        const res = await service.phoneLogin(number, { ip: '1.1.1.1' }, GUEST);

        expect(res.isNewUser).toBe(true);
        expect(res.user.id).toBe(GUEST);
        expect(users.rows).toHaveLength(1);
        const row = users.rows[0];
        expect(row).toMatchObject({
          phone: PHONE,
          isGuest: false,
          name: 'ضيف 4821',
          xp: 340,
          // The guest said where they are; the number does not overrule it.
          country: 'SA',
        });
        expect(row.ageConfirmedAt).toBeInstanceOf(Date);
        // The guest placeholder followed from the public id.
        expect(row.email).toMatch(/^[0-9a-f-]{36}@phone\.invalid$/);
        expect(row.email).not.toContain(GUEST);
        expect(row.normalizedEmail).toBe(row.email);
        // Becoming an account is what the IP limit counts, guest or not.
        expect(prisma.signupAttempt.create).toHaveBeenCalled();
        expect(audit.log).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'user.register',
            metadata: { method: 'phone', guestUpgrade: true },
          }),
        );
      });

      it('takes the name the request gives over the guest name', async () => {
        const { service, users } = setup();
        users.insert(guestRow);
        await service.phoneLogin({ ...number, name: 'Mona' }, {}, GUEST);
        expect(users.rows[0].name).toBe('Mona');
      });

      it('signs into the account a known number already has and leaves the guest alone', async () => {
        const { service, users } = setup();
        users.insert(guestRow);
        users.insert({ id: 'p1', email: 'a1b2@phone.invalid', phone: PHONE });
        const res = await service.phoneLogin(number, {}, GUEST);
        expect(res.isNewUser).toBe(false);
        expect(res.user.id).toBe('p1');
        expect(users.rows[0]).toMatchObject({ id: GUEST, isGuest: true });
        expect(users.rows[0].phone).toBeUndefined();
      });

      it('does not carry a banned guest over', async () => {
        const { service, users } = setup();
        users.insert({ ...guestRow, isBanned: true });
        expect(
          (await failure(service.phoneLogin(number, {}, GUEST))).code,
        ).toBe('ACCOUNT_SUSPENDED');
        expect(users.rows[0]).toMatchObject({ isGuest: true });
      });

      it('makes a new account when the id is not a guest', async () => {
        const { service, users } = setup();
        users.insert({ id: GUEST, email: 'u@test.local' });
        const res = await service.phoneLogin(number, {}, GUEST);
        expect(res.user.id).not.toBe(GUEST);
        expect(users.rows).toHaveLength(2);
        expect(users.rows[0]).toMatchObject({ email: 'u@test.local' });
      });
    });

    // The placeholder is an address like any other to these open routes, so
    // each must act as if the account were not there.
    describe('on the email routes', () => {
      const phoneAccount = () => {
        const ctx = setup();
        const row = ctx.users.insert({
          id: 'p1',
          email: 'a1b2@phone.invalid',
          phone: PHONE,
          emailVerificationToken: '123456',
          emailVerificationExpiry: new Date(Date.now() + 60_000),
          passwordResetToken: '654321',
          passwordResetExpiry: new Date(Date.now() + 60_000),
          isEmailVerified: false,
        });
        return { ...ctx, row };
      };
      const EMAIL = 'a1b2@phone.invalid';

      it('verify-otp refuses it and counts nothing', async () => {
        const { service, row } = phoneAccount();
        expect((await failure(service.verifyOtp(EMAIL, '123456'))).code).toBe(
          'OTP_INVALID',
        );
        expect((await failure(service.verifyOtp(EMAIL, '000000'))).code).toBe(
          'OTP_INVALID',
        );
        expect(row.failedOtpAttempts).toBe(0);
        expect(row.isEmailVerified).toBe(false);
      });

      it('resend-otp answers as for an unknown address and sends nothing', async () => {
        const { service, mail, row } = phoneAccount();
        expect(await service.resendOtp(EMAIL, 'en')).toEqual(
          await service.resendOtp('nobody@test.local', 'en'),
        );
        expect(mail.sendOtpEmail).not.toHaveBeenCalled();
        expect(row.emailVerificationToken).toBe('123456');
      });

      it('login refuses it as it refuses an unknown email, and counts nothing', async () => {
        const { service, row } = phoneAccount();
        expect(
          await failure(service.login({ email: EMAIL, password: 'Passw0rd!' })),
        ).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
        expect(row.failedLoginAttempts).toBe(0);
      });

      it('forgot-password answers generically and writes no code', async () => {
        const { service, mail, row } = phoneAccount();
        expect(await service.forgotPassword(EMAIL, 'en')).toEqual(
          await service.forgotPassword('nobody@test.local', 'en'),
        );
        expect(mail.sendPasswordResetCodeEmail).not.toHaveBeenCalled();
        expect(row.passwordResetToken).toBe('654321');
      });

      it('reset-password refuses it and leaves the password alone', async () => {
        const { service, row } = phoneAccount();
        expect(
          (await failure(service.resetPassword(EMAIL, '654321', 'NewPassw0rd')))
            .code,
        ).toBe('OTP_INVALID');
        expect(row.password).toBe('hashed:Passw0rd!');
        expect(row.failedOtpAttempts).toBe(0);
      });

      it.each(['lamma-ai@system.invalid', 'architecto-abc@staff.invalid'])(
        'treats %s the same way',
        async (email) => {
          const { service, users, mail } = setup();
          users.insert({ email, passwordResetToken: '654321' });
          await service.forgotPassword(email);
          expect(mail.sendPasswordResetCodeEmail).not.toHaveBeenCalled();
          expect(
            (await failure(service.login({ email, password: 'Passw0rd!' })))
              .code,
          ).toBe('INVALID_CREDENTIALS');
        },
      );
    });
  });

  describe('banned identities', () => {
    const ctx = { ip: '1.2.3.4', locale: 'en' as const };

    /** A setup where one identity hash is on the banned list. */
    function banned(kind: string, hash: string) {
      const s = setup();
      s.prisma.bannedIdentity.findFirst.mockImplementation(({ where }: Row) =>
        Promise.resolve(
          where.OR.some((h: Row) => h.kind === kind && h.hash === hash)
            ? { id: 'b1' }
            : null,
        ),
      );
      return s;
    }

    it('refuses an email sign-up with a banned address, after the usual checks', async () => {
      const s = banned('EMAIL', emailHash(REG.email));
      const err = await failure(s.service.register(REG, ctx));
      expect(err).toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' });
      expect(s.users.rows).toHaveLength(0);
      expect(s.mail.sendOtpEmail).not.toHaveBeenCalled();
    });

    it('lets a different address sign up', async () => {
      const s = banned('EMAIL', emailHash('someone.else@example.com'));
      await s.service.register(REG, ctx);
      expect(s.users.rows).toHaveLength(1);
    });

    it('refuses a guest upgrade to a banned address before a code is sent', async () => {
      const s = banned('EMAIL', emailHash('up@example.com'));
      s.users.insert({
        id: 'g1',
        email: 'guest+g1@guest.invalid',
        isGuest: true,
      });
      const err = await failure(
        s.service.requestGuestUpgrade(
          { id: 'g1', isGuest: true, locale: 'en' },
          {
            name: 'Up',
            email: 'up@example.com',
            password: 'Passw0rd!',
            ageConfirmed: true,
          },
        ),
      );
      expect(err).toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' });
      expect(s.mail.sendOtpEmail).not.toHaveBeenCalled();
    });

    it.each([
      ['Google', 'GOOGLE', subjectHash('google', 'gid-9')],
      ['Google', 'EMAIL', emailHash('g9@test.local')],
    ])('refuses a new %s account by its %s', async (_provider, kind, hash) => {
      const s = banned(kind, hash);
      const err = await failure(
        s.service.googleLogin({
          email: 'g9@test.local',
          name: 'G',
          googleId: 'gid-9',
        }),
      );
      expect(err).toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' });
      expect(s.users.rows).toHaveLength(0);
    });

    it('refuses a new Apple account by its subject', async () => {
      const s = banned('APPLE', subjectHash('apple', 'apple-9'));
      const err = await failure(
        s.service.appleLogin({
          email: 'a9@privaterelay.appleid.com',
          name: '',
          appleId: 'apple-9',
        }),
      );
      expect(err).toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' });
      expect(s.users.rows).toHaveLength(0);
    });

    it('refuses a new phone account by its number, guest or not', async () => {
      const phone = '+201001239999';
      const s = banned('PHONE', phoneHash(phone));
      s.users.insert({
        id: 'g1',
        email: 'guest+g1@guest.invalid',
        isGuest: true,
      });
      for (const guest of [undefined, 'g1']) {
        const err = await failure(
          s.service.phoneLogin({ phone, country: 'EG' }, ctx, guest),
        );
        expect(err).toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' });
      }
      expect(s.users.rows.filter((u) => u.phone === phone)).toHaveLength(0);
    });

    it('a code proven for a banned account signs nothing in', async () => {
      const { service, users } = setup();
      users.insert({
        id: 'u1',
        email: 'a@test.local',
        isEmailVerified: false,
        emailVerificationToken: '123456',
        emailVerificationExpiry: new Date(Date.now() + 60_000),
        isBanned: true,
        banReason: null,
      });
      const err = await failure(service.verifyOtp('a@test.local', '123456'));
      expect(err).toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' });
      expect(users.rows[0].isEmailVerified).toBe(false);
    });

    it('a wrong code says nothing about a ban', async () => {
      const { service, users } = setup();
      users.insert({
        id: 'u1',
        email: 'a@test.local',
        emailVerificationToken: '123456',
        emailVerificationExpiry: new Date(Date.now() + 60_000),
        isBanned: true,
        banReason: 'abuse',
      });
      const err = await failure(service.verifyOtp('a@test.local', '000000'));
      expect(err).toMatchObject({ status: 400, code: 'OTP_INVALID' });
    });
  });
});
