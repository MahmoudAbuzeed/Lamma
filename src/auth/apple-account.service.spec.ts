import { HttpException, Logger } from '@nestjs/common';
import {
  APPLE_CHALLENGE_REQUIRED_FLAG,
  AppleAccountService,
} from './apple-account.service';
import { AppleChallengeStore } from './apple-challenge.store';
import { CRON_LOCK } from '../prisma/prisma.service';
import { openSecret, sealSecret } from '../common/utils/secret-box';
import {
  makeConfig,
  makeFlags,
  makePrisma,
  makeRedis,
} from '../../test/kit/mocks';

type Row = Record<string, any>;
const PURPOSE = 'apple-refresh-token';
const seal = (token: string) => sealSecret(token, PURPOSE);

/** The AppleCredential table over plain rows, keyed by appleId. */
function credentialTable(prisma: ReturnType<typeof makePrisma>) {
  const rows = new Map<string, Row>();
  prisma.appleCredential.findUnique.mockImplementation(({ where }: Row) =>
    Promise.resolve(rows.get(where.appleId) ?? null),
  );
  prisma.appleCredential.upsert.mockImplementation(
    ({ where, create, update }: Row) => {
      const row = rows.has(where.appleId)
        ? { ...rows.get(where.appleId), ...update }
        : { ...create };
      rows.set(where.appleId, row);
      return Promise.resolve(row);
    },
  );
  prisma.appleCredential.update.mockImplementation(({ where, data }: Row) => {
    Object.assign(rows.get(where.appleId) as Row, data);
    return Promise.resolve(rows.get(where.appleId));
  });
  prisma.appleCredential.deleteMany.mockImplementation(({ where }: Row) =>
    Promise.resolve({ count: Number(rows.delete(where.appleId)) }),
  );
  return rows;
}

function setup(
  opts: {
    required?: boolean;
    configured?: boolean;
    env?: Record<string, string>;
  } = {},
) {
  const prisma = makePrisma();
  const credentials = credentialTable(prisma);
  const lock = jest.fn(async (_a: number, _b: number, fn: () => unknown) => {
    await fn();
    return true;
  });
  (prisma as any).withAdvisoryLock = lock;
  const flags = makeFlags({
    [APPLE_CHALLENGE_REQUIRED_FLAG]: opts.required ?? false,
  });
  const challenges = new AppleChallengeStore(makeRedis() as any);
  const verifier = {
    verify: jest.fn((_token: string, fullName?: string) =>
      Promise.resolve({
        email: 'a@privaterelay.appleid.com',
        name: (fullName ?? '').trim(),
        appleId: 'apple-1',
        clientId: 'app.lamma.lamma',
        nonce: null as string | null,
      }),
    ),
  };
  const apple = {
    configured: opts.configured ?? true,
    exchange: jest.fn(),
    revoke: jest.fn().mockResolvedValue(true),
  };
  const service = new AppleAccountService(
    prisma as any,
    flags as any,
    challenges,
    verifier as any,
    apple as any,
    makeConfig(
      opts.env ?? { APPLE_BUNDLE_ID: 'app.lamma.lamma, app.lamma.partner' },
    ) as any,
  );
  const signedWith = (nonce: string | null) =>
    verifier.verify.mockResolvedValueOnce({
      email: 'a@privaterelay.appleid.com',
      name: '',
      appleId: 'apple-1',
      clientId: 'app.lamma.lamma',
      nonce,
    });
  return {
    service,
    prisma,
    credentials,
    lock,
    flags,
    challenges,
    verifier,
    apple,
    signedWith,
  };
}

async function failure(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException)
      return {
        status: e.getStatus(),
        code: (e.getResponse() as { code: string }).code,
      };
    throw e;
  }
  throw new Error('expected a rejection');
}

const TOKEN = 'identity.token.of.at.least.twenty';

describe('AppleAccountService', () => {
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  describe('challenge', () => {
    it('issues an id, a nonce and how long they live', async () => {
      const { service } = setup();
      expect(await service.challenge()).toEqual({
        challengeId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        nonce: expect.stringMatching(/^[\w-]{43}$/),
        expiresInSeconds: 600,
      });
    });
  });

  describe('verify', () => {
    it('accepts a token that carries its challenge’s nonce', async () => {
      const { service, signedWith, verifier } = setup();
      const { challengeId, nonce } = await service.challenge();
      signedWith(nonce);
      const profile = await service.verify({
        identityToken: TOKEN,
        fullName: ' Omar ',
        challengeId,
        authorizationCode: 'code',
      });
      expect(profile).toMatchObject({ appleId: 'apple-1', nonce });
      expect(verifier.verify).toHaveBeenCalledWith(TOKEN, ' Omar ');
    });

    it('spends the challenge: a second token for it is refused', async () => {
      const { service, signedWith } = setup();
      const { challengeId, nonce } = await service.challenge();
      signedWith(nonce);
      await service.verify({ identityToken: TOKEN, challengeId });
      signedWith(nonce);
      expect(
        await failure(service.verify({ identityToken: TOKEN, challengeId })),
      ).toEqual({ status: 401, code: 'APPLE_CHALLENGE_INVALID' });
    });

    it('refuses an unknown challenge before looking at the token', async () => {
      const { service, verifier } = setup();
      expect(
        await failure(
          service.verify({
            identityToken: TOKEN,
            challengeId: '3f1c1b7e-0000-4000-8000-000000000000',
          }),
        ),
      ).toEqual({ status: 401, code: 'APPLE_CHALLENGE_INVALID' });
      expect(verifier.verify).not.toHaveBeenCalled();
    });

    it.each([
      ['another challenge’s nonce', 'someone-elses-nonce'],
      ['no nonce', null],
    ])('refuses a token with %s, and the challenge is gone', async (_l, n) => {
      const { service, signedWith, challenges } = setup();
      const { challengeId } = await service.challenge();
      signedWith(n);
      expect(
        await failure(service.verify({ identityToken: TOKEN, challengeId })),
      ).toEqual({ status: 401, code: 'APPLE_TOKEN_INVALID' });
      expect(await challenges.consume(challengeId)).toBeNull();
    });

    it('spends the challenge even when the token itself is bad', async () => {
      const { service, verifier, challenges } = setup();
      const { challengeId } = await service.challenge();
      verifier.verify.mockRejectedValueOnce(new Error('bad token'));
      await expect(
        service.verify({ identityToken: TOKEN, challengeId }),
      ).rejects.toThrow('bad token');
      expect(await challenges.consume(challengeId)).toBeNull();
    });

    describe('from a build that knows no challenge', () => {
      it('accepts a token with no nonce while the flag is off', async () => {
        const { service } = setup();
        await expect(
          service.verify({ identityToken: TOKEN }),
        ).resolves.toMatchObject({ appleId: 'apple-1', nonce: null });
      });

      it('refuses a token signed over a nonce: it was made for a challenge', async () => {
        const { service, signedWith } = setup();
        signedWith('nonce-of-a-challenge');
        expect(await failure(service.verify({ identityToken: TOKEN }))).toEqual(
          { status: 400, code: 'APPLE_CHALLENGE_REQUIRED' },
        );
      });
    });

    describe('with apple_challenge_required on', () => {
      it.each([
        ['neither', {}],
        ['no code', { challengeId: '3f1c1b7e-0000-4000-8000-000000000000' }],
        ['no challenge', { authorizationCode: 'code' }],
      ])('refuses a sign-in with %s', async (_l, extra) => {
        const { service, verifier } = setup({ required: true });
        expect(
          await failure(service.verify({ identityToken: TOKEN, ...extra })),
        ).toEqual({ status: 400, code: 'APPLE_CHALLENGE_REQUIRED' });
        expect(verifier.verify).not.toHaveBeenCalled();
      });

      it('accepts one with both', async () => {
        const { service, signedWith } = setup({ required: true });
        const { challengeId, nonce } = await service.challenge();
        signedWith(nonce);
        await expect(
          service.verify({
            identityToken: TOKEN,
            challengeId,
            authorizationCode: 'code',
          }),
        ).resolves.toMatchObject({ appleId: 'apple-1' });
      });
    });
  });

  describe('keep', () => {
    const profile = { appleId: 'apple-1', clientId: 'app.lamma.lamma' };

    it('exchanges the code under the token’s app and seals the refresh token', async () => {
      const { service, apple, credentials } = setup();
      apple.exchange.mockResolvedValue({
        ok: true,
        refreshToken: 'r.one',
        appleId: 'apple-1',
      });
      await service.keep('u1', profile, 'c.code');
      expect(apple.exchange).toHaveBeenCalledWith('c.code', 'app.lamma.lamma');
      const row = credentials.get('apple-1') as Row;
      expect(row).toMatchObject({
        appleId: 'apple-1',
        userId: 'u1',
        clientId: 'app.lamma.lamma',
        pendingSince: null,
      });
      expect(row.refreshToken).not.toContain('r.one');
      expect(openSecret(row.refreshToken, PURPOSE)).toBe('r.one');
    });

    it('replaces the token of an earlier sign-in, and follows the account', async () => {
      const { service, apple, credentials } = setup();
      credentials.set('apple-1', {
        appleId: 'apple-1',
        userId: 'gone',
        clientId: 'app.lamma.lamma',
        refreshToken: seal('r.old'),
        pendingSince: new Date(),
      });
      apple.exchange.mockResolvedValue({
        ok: true,
        refreshToken: 'r.new',
        appleId: 'apple-1',
      });
      await service.keep('u2', profile, 'c.code');
      const row = credentials.get('apple-1') as Row;
      expect(row).toMatchObject({ userId: 'u2', pendingSince: null });
      expect(openSecret(row.refreshToken, PURPOSE)).toBe('r.new');
    });

    it.each([
      ['no code', undefined, true],
      ['no Apple key', 'c.code', false],
    ])('does nothing with %s', async (_l, code, configured) => {
      const { service, apple, credentials } = setup({ configured });
      await service.keep('u1', profile, code);
      expect(apple.exchange).not.toHaveBeenCalled();
      expect(credentials.size).toBe(0);
    });

    it.each([
      ['a refused code', { ok: false, reason: 'refused' }],
      ['an Apple outage', { ok: false, reason: 'unavailable' }],
      [
        'a code of another Apple user',
        { ok: true, refreshToken: 'r', appleId: 'apple-2' },
      ],
    ])('keeps nothing after %s, and does not throw', async (_l, res) => {
      const { service, apple, credentials } = setup();
      apple.exchange.mockResolvedValue(res);
      await expect(
        service.keep('u1', profile, 'c.code'),
      ).resolves.toBeUndefined();
      expect(credentials.size).toBe(0);
      expect(warn).toHaveBeenCalled();
    });

    it('does not throw when the token cannot be written', async () => {
      const { service, apple, prisma } = setup();
      apple.exchange.mockResolvedValue({
        ok: true,
        refreshToken: 'r.one',
        appleId: 'apple-1',
      });
      prisma.appleCredential.upsert.mockRejectedValue(new Error('db down'));
      await expect(
        service.keep('u1', profile, 'c.code'),
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        'Apple refresh token not kept: db down',
      );
    });
  });

  describe('revokeForDeletion', () => {
    const appleUser = (prisma: ReturnType<typeof makePrisma>) =>
      prisma.user.findUnique.mockResolvedValue({ appleId: 'apple-1' });
    const keptRow = (overrides: Row = {}) => ({
      appleId: 'apple-1',
      userId: 'u1',
      clientId: 'app.lamma.lamma',
      refreshToken: seal('r.kept'),
      pendingSince: null,
      ...overrides,
    });

    it.each([
      ['an account Apple never signed in', { appleId: null }],
      ['an account that does not exist', null],
    ])('is null for %s', async (_l, user) => {
      const { service, prisma, apple } = setup();
      prisma.user.findUnique.mockResolvedValue(user);
      expect(await service.revokeForDeletion('u1', 'c.code')).toBeNull();
      expect(apple.exchange).not.toHaveBeenCalled();
      expect(apple.revoke).not.toHaveBeenCalled();
    });

    it('says so when there is no Apple key, whatever the flag', async () => {
      const { service, prisma, apple } = setup({
        configured: false,
        required: true,
      });
      appleUser(prisma);
      expect(await service.revokeForDeletion('u1')).toBe('not_configured');
      expect(apple.revoke).not.toHaveBeenCalled();
    });

    it('revokes the kept token under its app and forgets it', async () => {
      const { service, prisma, apple, credentials } = setup();
      appleUser(prisma);
      credentials.set('apple-1', keptRow({ clientId: 'app.lamma.partner' }));
      expect(await service.revokeForDeletion('u1')).toBe('revoked');
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: 'u1' },
        select: { appleId: true },
      });
      expect(apple.revoke).toHaveBeenCalledWith('r.kept', 'app.lamma.partner');
      expect(credentials.size).toBe(0);
    });

    it('leaves the token for the sweep when Apple does not confirm', async () => {
      const { service, prisma, apple, credentials } = setup();
      appleUser(prisma);
      credentials.set('apple-1', keptRow());
      apple.revoke.mockResolvedValue(false);
      expect(await service.revokeForDeletion('u1')).toBe('pending');
      expect(credentials.get('apple-1')?.pendingSince).toBeInstanceOf(Date);
    });

    describe('with no kept token', () => {
      it('deletes without a revocation while the flag is off', async () => {
        const { service, prisma, apple } = setup();
        appleUser(prisma);
        expect(await service.revokeForDeletion('u1')).toBe('no_token');
        expect(apple.revoke).not.toHaveBeenCalled();
      });

      it('asks for a confirmation once the flag is on', async () => {
        const { service, prisma } = setup({ required: true });
        appleUser(prisma);
        expect(await failure(service.revokeForDeletion('u1'))).toEqual({
          status: 409,
          code: 'APPLE_CONFIRM_REQUIRED',
        });
      });

      it('exchanges the player’s confirmation under the iOS app and revokes it', async () => {
        const { service, prisma, apple, credentials } = setup({
          required: true,
        });
        appleUser(prisma);
        apple.exchange.mockResolvedValue({
          ok: true,
          refreshToken: 'r.fresh',
          appleId: 'apple-1',
        });
        expect(await service.revokeForDeletion('u1', 'c.code')).toBe('revoked');
        expect(apple.exchange).toHaveBeenCalledWith(
          'c.code',
          'app.lamma.lamma',
        );
        expect(apple.revoke).toHaveBeenCalledWith('r.fresh', 'app.lamma.lamma');
        expect(credentials.size).toBe(0);
      });

      it('falls back to the web client id when no bundle id is set', async () => {
        const { service, prisma, apple } = setup({
          env: { APPLE_CLIENT_ID: 'web.lamma' },
        });
        appleUser(prisma);
        apple.exchange.mockResolvedValue({ ok: false, reason: 'refused' });
        await failure(service.revokeForDeletion('u1', 'c.code'));
        expect(apple.exchange).toHaveBeenCalledWith('c.code', 'web.lamma');
      });

      it.each([
        ['a code Apple refuses', { ok: false, reason: 'refused' }],
        [
          'a confirmation by another Apple user',
          { ok: true, refreshToken: 'r', appleId: 'apple-2' },
        ],
      ])('answers 400 to %s, and revokes nothing', async (_l, res) => {
        const { service, prisma, apple, credentials } = setup();
        appleUser(prisma);
        apple.exchange.mockResolvedValue(res);
        expect(
          await failure(service.revokeForDeletion('u1', 'c.code')),
        ).toEqual({ status: 400, code: 'APPLE_CODE_INVALID' });
        expect(apple.revoke).not.toHaveBeenCalled();
        expect(credentials.size).toBe(0);
      });

      it('answers 503 when Apple cannot be asked about the confirmation', async () => {
        const { service, prisma, apple } = setup();
        appleUser(prisma);
        apple.exchange.mockResolvedValue({ ok: false, reason: 'unavailable' });
        expect(
          await failure(service.revokeForDeletion('u1', 'c.code')),
        ).toEqual({ status: 503, code: 'APPLE_UNAVAILABLE' });
      });
    });

    describe('with a kept token and a confirmation', () => {
      it('revokes the fresh token when the confirmation is good', async () => {
        const { service, prisma, apple, credentials } = setup();
        appleUser(prisma);
        credentials.set('apple-1', keptRow({ clientId: 'app.lamma.partner' }));
        apple.exchange.mockResolvedValue({
          ok: true,
          refreshToken: 'r.fresh',
          appleId: 'apple-1',
        });
        expect(await service.revokeForDeletion('u1', 'c.code')).toBe('revoked');
        expect(apple.exchange).toHaveBeenCalledWith(
          'c.code',
          'app.lamma.partner',
        );
        expect(apple.revoke).toHaveBeenCalledWith(
          'r.fresh',
          'app.lamma.partner',
        );
      });

      it.each([
        [{ ok: false, reason: 'refused' }],
        [{ ok: false, reason: 'unavailable' }],
        [{ ok: true, refreshToken: 'r', appleId: 'apple-2' }],
      ])('uses the kept token when the confirmation is %j', async (res) => {
        const { service, prisma, apple, credentials } = setup();
        appleUser(prisma);
        credentials.set('apple-1', keptRow());
        apple.exchange.mockResolvedValue(res);
        expect(await service.revokeForDeletion('u1', 'c.code')).toBe('revoked');
        expect(apple.revoke).toHaveBeenCalledWith('r.kept', 'app.lamma.lamma');
        expect(credentials.size).toBe(0);
      });
    });

    it('treats a token it cannot open as no token', async () => {
      const { service, prisma, apple, credentials } = setup();
      appleUser(prisma);
      credentials.set('apple-1', keptRow({ refreshToken: 'v1.not.ours.x' }));
      expect(await service.revokeForDeletion('u1')).toBe('no_token');
      expect(apple.revoke).not.toHaveBeenCalled();
    });
  });

  describe('revokeLeftBehind', () => {
    const DAY = 24 * 3600 * 1000;
    const left = (overrides: Row = {}) => ({
      appleId: 'apple-1',
      clientId: 'app.lamma.lamma',
      refreshToken: seal('r.left'),
      pendingSince: null,
      ...overrides,
    });

    it('does nothing without an Apple key', async () => {
      const { service, lock } = setup({ configured: false });
      await service.revokeLeftBehind();
      expect(lock).not.toHaveBeenCalled();
    });

    it('runs under its own advisory lock, over accounts that are gone', async () => {
      const { service, prisma, lock } = setup();
      await service.revokeLeftBehind();
      expect(lock).toHaveBeenCalledWith(
        CRON_LOCK.NAMESPACE,
        CRON_LOCK.APPLE_REVOKE_SWEEP,
        expect.any(Function),
      );
      const [sql, limit] = prisma.$queryRaw.mock.calls[0] as [string[], number];
      const text = sql.join('?');
      expect(text).toContain('FROM "AppleCredential" c');
      expect(text).toMatch(
        /NOT EXISTS \(\s*SELECT 1 FROM "User" u\s*WHERE u."id" = c."userId" OR u."appleId" = c."appleId"\s*\)/,
      );
      expect(limit).toBe(25);
    });

    it('revokes each token and forgets it once Apple confirms', async () => {
      const { service, prisma, apple, credentials } = setup();
      credentials.set('apple-1', left());
      credentials.set('apple-2', left({ appleId: 'apple-2' }));
      prisma.$queryRaw.mockResolvedValue([...credentials.values()]);
      await service.revokeLeftBehind();
      expect(apple.revoke).toHaveBeenCalledTimes(2);
      expect(apple.revoke).toHaveBeenCalledWith('r.left', 'app.lamma.lamma');
      expect(credentials.size).toBe(0);
    });

    it('stamps a token Apple did not confirm, and keeps its first stamp', async () => {
      const { service, prisma, apple, credentials } = setup();
      const since = new Date(Date.now() - 3 * DAY);
      credentials.set('apple-1', left());
      credentials.set(
        'apple-2',
        left({ appleId: 'apple-2', pendingSince: since }),
      );
      prisma.$queryRaw.mockResolvedValue([...credentials.values()]);
      apple.revoke.mockResolvedValue(false);
      await service.revokeLeftBehind();
      expect(credentials.get('apple-1')?.pendingSince).toBeInstanceOf(Date);
      expect(credentials.get('apple-2')?.pendingSince).toBe(since);
      expect(error).not.toHaveBeenCalled();
    });

    it('gives up after thirty days, and says so', async () => {
      const { service, prisma, apple, credentials } = setup();
      credentials.set(
        'apple-1',
        left({ pendingSince: new Date(Date.now() - 31 * DAY) }),
      );
      prisma.$queryRaw.mockResolvedValue([...credentials.values()]);
      apple.revoke.mockResolvedValue(false);
      await service.revokeLeftBehind();
      expect(credentials.size).toBe(0);
      expect(error).toHaveBeenCalledWith(
        'Apple has not confirmed a revocation for 30 days: token dropped',
      );
    });

    it('drops a token it cannot open without calling Apple', async () => {
      const { service, prisma, apple, credentials } = setup();
      credentials.set('apple-1', left({ refreshToken: 'v1.not.ours.x' }));
      prisma.$queryRaw.mockResolvedValue([...credentials.values()]);
      await service.revokeLeftBehind();
      expect(apple.revoke).not.toHaveBeenCalled();
      expect(credentials.size).toBe(0);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('cannot be opened'),
      );
    });
  });
});
