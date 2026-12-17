import { HttpException } from '@nestjs/common';
import { generateKeyPairSync } from 'crypto';
import { JwtStrategy } from './jwt.strategy';
import { makeConfig, makePrisma, makeRedis } from '../../../test/kit/mocks';

const { publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const USER = {
  id: 'u1',
  email: 'a@test.local',
  name: 'A',
  isAdmin: false,
  isGuest: false,
  isBanned: false,
  banReason: null as string | null,
  isEmailVerified: true,
  locale: 'en',
  trustLevel: 1,
};

function setup(user: Partial<typeof USER> | null = {}) {
  const prisma = makePrisma();
  prisma.user.findUnique.mockResolvedValue(
    user === null ? null : { ...USER, ...user },
  );
  const redis = makeRedis();
  const config = makeConfig({
    JWT_PUBLIC_KEY: Buffer.from(publicKey).toString('base64'),
    OAUTH_ISSUER: 'http://issuer.test',
  });
  const strategy = new JwtStrategy(config as any, prisma as any, redis as any);
  return { strategy, prisma, redis };
}

const nowSec = () => Math.floor(Date.now() / 1000);

async function failure(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException)
      return { status: e.getStatus(), ...(e.getResponse() as object) } as any;
    throw e;
  }
  throw new Error('expected a rejection');
}

describe('JwtStrategy', () => {
  it('accepts a raw PEM as well as a base64 one', () => {
    const config = makeConfig({ JWT_PUBLIC_KEY: publicKey });
    expect(
      () =>
        new JwtStrategy(config as any, makePrisma() as any, makeRedis() as any),
    ).not.toThrow();
  });

  it('refuses to start without a public key', () => {
    expect(
      () =>
        new JwtStrategy(
          makeConfig({}) as any,
          makePrisma() as any,
          makeRedis() as any,
        ),
    ).toThrow(/JWT_PUBLIC_KEY/);
  });

  it('returns the auth user for a valid access token', async () => {
    const { strategy, prisma } = setup();
    const user = await strategy.validate({
      sub: 'u1',
      email: 'a@test.local',
      typ: 'access',
      iat: nowSec(),
    });
    expect(user).toEqual({
      id: 'u1',
      email: 'a@test.local',
      name: 'A',
      isAdmin: false,
      isGuest: false,
      locale: 'en',
      trustLevel: 1,
    });
    expect(prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'u1' } }),
    );
  });

  it('rejects a refresh token used as an access token', async () => {
    const { strategy } = setup();
    const err = await failure(
      strategy.validate({ sub: 'u1', email: 'e', typ: 'refresh' }),
    );
    expect(err).toMatchObject({ status: 401, code: 'REFRESH_AS_ACCESS' });
  });

  it('rejects a deleted user', async () => {
    const { strategy } = setup(null);
    const err = await failure(strategy.validate({ sub: 'u1', email: 'e' }));
    expect(err).toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
  });

  it('rejects an unverified email', async () => {
    const { strategy } = setup({ isEmailVerified: false });
    const err = await failure(strategy.validate({ sub: 'u1', email: 'e' }));
    expect(err).toMatchObject({ status: 401, code: 'EMAIL_NOT_VERIFIED' });
  });

  it('rejects a banned user, with the reason when there is one', async () => {
    const plain = await failure(
      setup({ isBanned: true }).strategy.validate({ sub: 'u1', email: 'e' }),
    );
    expect(plain).toMatchObject({ status: 403, code: 'ACCOUNT_SUSPENDED' });
    const reason = await failure(
      setup({ isBanned: true, banReason: 'spam' }).strategy.validate({
        sub: 'u1',
        email: 'e',
      }),
    );
    expect(reason).toMatchObject({
      status: 403,
      code: 'ACCOUNT_SUSPENDED_REASON',
      params: { reason: 'spam' },
    });
  });

  it('says a ban before the sign-out the ban also set', async () => {
    const { strategy, redis } = setup({ isBanned: true, banReason: 'abuse' });
    await redis.client.set('auth:revoked:u1', String(Date.now()));
    const err = await failure(
      strategy.validate({ sub: 'u1', email: 'e', iat: nowSec() - 60 }),
    );
    expect(err).toMatchObject({
      status: 403,
      code: 'ACCOUNT_SUSPENDED_REASON',
    });
  });

  it('exposes isSuperAdmin, read fresh on every request', async () => {
    const { strategy } = setup({ isSuperAdmin: true });
    await expect(
      strategy.validate({ sub: 'u1', email: 'e' }),
    ).resolves.toMatchObject({ id: 'u1', isSuperAdmin: true });
  });

  it('rejects an access token issued before logout-everywhere', async () => {
    const { strategy, redis } = setup();
    const iat = nowSec() - 60;
    await redis.client.set('auth:revoked:u1', String(Date.now() - 30_000));
    const err = await failure(
      strategy.validate({ sub: 'u1', email: 'e', typ: 'access', iat }),
    );
    expect(err).toMatchObject({ status: 401, code: 'SESSION_SIGNED_OUT' });
  });

  it('accepts an access token issued after logout-everywhere', async () => {
    const { strategy, redis } = setup();
    await redis.client.set('auth:revoked:u1', String(Date.now() - 30_000));
    await expect(
      strategy.validate({ sub: 'u1', email: 'e', iat: nowSec() }),
    ).resolves.toMatchObject({ id: 'u1' });
  });

  it('only looks up the revocation stamp of the token subject', async () => {
    const { strategy, redis } = setup();
    await redis.client.set('auth:revoked:someone-else', String(Date.now()));
    await expect(
      strategy.validate({ sub: 'u1', email: 'e', iat: nowSec() - 10 }),
    ).resolves.toMatchObject({ id: 'u1' });
    expect(redis.client.get).toHaveBeenCalledWith('auth:revoked:u1');
  });
});
