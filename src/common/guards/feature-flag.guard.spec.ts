import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FeatureFlagGuard } from './feature-flag.guard';
import { FEATURE_FLAG_KEY } from '../decorators/require-feature.decorator';
import { makeFlags } from '../../../test/kit/mocks';

function contextFor(flag: string | undefined) {
  const req: { user?: { isAdmin?: boolean } } = {};
  const handler = () => undefined;
  if (flag) Reflect.defineMetadata(FEATURE_FLAG_KEY, flag, handler);
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }),
    getHandler: () => handler,
    getClass: () => class {},
  } as unknown as ExecutionContext;
  return { ctx, req };
}

describe('FeatureFlagGuard', () => {
  const parent = Object.getPrototypeOf(FeatureFlagGuard.prototype) as {
    canActivate: (ctx: ExecutionContext) => Promise<boolean>;
  };
  let jwt: jest.SpyInstance;
  beforeEach(() => {
    jwt = jest.spyOn(parent, 'canActivate');
  });
  afterEach(() => jwt.mockRestore());

  const guard = (flags: Record<string, boolean>) =>
    new FeatureFlagGuard(new Reflector(), makeFlags(flags) as any);

  it('allows a route without a flag and never authenticates', async () => {
    const { ctx } = contextFor(undefined);
    await expect(guard({}).canActivate(ctx)).resolves.toBe(true);
    expect(jwt).not.toHaveBeenCalled();
  });

  it('allows anyone, even without a token, while the flag is on', async () => {
    jwt.mockRejectedValue(new Error('no token'));
    const { ctx } = contextFor('rooms');
    await expect(guard({ rooms: true }).canActivate(ctx)).resolves.toBe(true);
  });

  it('treats a missing flag as on', async () => {
    jwt.mockResolvedValue(true);
    const { ctx } = contextFor('unknown_flag');
    await expect(guard({}).canActivate(ctx)).resolves.toBe(true);
  });

  it('returns 403 FEATURE_UNAVAILABLE when the flag is off', async () => {
    jwt.mockResolvedValue(true);
    const { ctx, req } = contextFor('rooms');
    req.user = { isAdmin: false };
    const err = (await guard({ rooms: false })
      .canActivate(ctx)
      .catch((e: unknown) => e)) as HttpException;
    expect(err.getStatus()).toBe(403);
    expect(err.getResponse()).toMatchObject({ code: 'FEATURE_UNAVAILABLE' });
  });

  it('lets an admin preview a disabled feature', async () => {
    const { ctx, req } = contextFor('rooms');
    jwt.mockImplementation(() => {
      req.user = { isAdmin: true };
      return Promise.resolve(true);
    });
    await expect(guard({ rooms: false }).canActivate(ctx)).resolves.toBe(true);
  });

  it('never throws from handleRequest, whatever passport reports', () => {
    const g = guard({});
    expect(g.handleRequest(new Error('bad token'), false)).toBeFalsy();
    expect(g.handleRequest(null, undefined)).toBeUndefined();
    const user = { id: 'u' };
    expect(g.handleRequest(null, user)).toBe(user);
  });
});
