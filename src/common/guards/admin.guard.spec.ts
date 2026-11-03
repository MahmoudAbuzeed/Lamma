import { ExecutionContext, HttpException } from '@nestjs/common';
import { AdminGuard } from './admin.guard';

function contextFor(user?: { isAdmin?: boolean }): ExecutionContext {
  const req = { user };
  return {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }),
    getHandler: () => () => undefined,
    getClass: () => class {},
  } as unknown as ExecutionContext;
}

describe('AdminGuard', () => {
  const parent = Object.getPrototypeOf(AdminGuard.prototype) as {
    canActivate: (ctx: ExecutionContext) => Promise<boolean>;
  };
  let jwt: jest.SpyInstance;
  beforeEach(() => {
    jwt = jest.spyOn(parent, 'canActivate');
  });
  afterEach(() => jwt.mockRestore());

  it('lets an admin through', async () => {
    jwt.mockResolvedValue(true);
    await expect(
      new AdminGuard().canActivate(contextFor({ isAdmin: true })),
    ).resolves.toBe(true);
  });

  it('refuses a signed-in non-admin with ADMIN_REQUIRED', async () => {
    jwt.mockResolvedValue(true);
    const err = await new AdminGuard()
      .canActivate(contextFor({ isAdmin: false }))
      .catch((e: HttpException) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(403);
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'ADMIN_REQUIRED',
    });
  });

  it('passes the JWT guard’s rejection through (no token → 401)', async () => {
    const unauthorized = new HttpException({ code: 'UNAUTHORIZED' }, 401);
    jwt.mockRejectedValue(unauthorized);
    await expect(new AdminGuard().canActivate(contextFor())).rejects.toBe(
      unauthorized,
    );
  });

  it('returns false when the JWT guard declines', async () => {
    jwt.mockResolvedValue(false);
    await expect(
      new AdminGuard().canActivate(contextFor({ isAdmin: true })),
    ).resolves.toBe(false);
  });
});
