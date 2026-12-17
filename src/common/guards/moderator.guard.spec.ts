import { ExecutionContext, HttpException } from '@nestjs/common';
import { ModeratorGuard } from './moderator.guard';

function contextFor(user?: Record<string, unknown>, authorization?: string) {
  const req: Record<string, unknown> = {
    user,
    headers: authorization ? { authorization } : {},
  };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }),
    getHandler: () => () => undefined,
    getClass: () => class {},
  } as unknown as ExecutionContext;
  return { ctx, req };
}

async function refusal(p: Promise<unknown>) {
  const err = await p.then(
    () => null,
    (e: HttpException) => e,
  );
  expect(err).toBeInstanceOf(HttpException);
  return {
    status: (err as HttpException).getStatus(),
    ...((err as HttpException).getResponse() as object),
  };
}

describe('ModeratorGuard', () => {
  const parent = Object.getPrototypeOf(ModeratorGuard.prototype) as {
    canActivate: (ctx: ExecutionContext) => Promise<boolean>;
  };
  let jwt: jest.SpyInstance;
  beforeEach(() => {
    jwt = jest.spyOn(parent, 'canActivate');
  });
  afterEach(() => jwt.mockRestore());

  function staff(
    user: unknown = { id: 'staff-1', isAdmin: true, isStaff: true },
  ) {
    return {
      isStaffToken: jest.fn((t: string) => t === 'architecto-token'),
      authenticate: jest.fn().mockResolvedValue(user),
    };
  }

  it('lets a super admin through on their own session', async () => {
    jwt.mockResolvedValue(true);
    const { ctx } = contextFor({ id: 'u1', isSuperAdmin: true });
    await expect(new ModeratorGuard().canActivate(ctx)).resolves.toBe(true);
  });

  it.each([
    ['a player', { id: 'u1' }],
    ['an app admin who is no super admin', { id: 'u1', isAdmin: true }],
  ])('refuses %s with SUPER_ADMIN_REQUIRED', async (_who, user) => {
    jwt.mockResolvedValue(true);
    const { ctx } = contextFor(user);
    expect(await refusal(new ModeratorGuard().canActivate(ctx))).toMatchObject({
      status: 403,
      code: 'SUPER_ADMIN_REQUIRED',
    });
  });

  it('passes the JWT guard’s refusal through', async () => {
    const unauthorized = new HttpException({ code: 'UNAUTHORIZED' }, 401);
    jwt.mockRejectedValue(unauthorized);
    await expect(
      new ModeratorGuard().canActivate(contextFor().ctx),
    ).rejects.toBe(unauthorized);
  });

  it('stops when the JWT guard says no without throwing', async () => {
    jwt.mockResolvedValue(false);
    await expect(
      new ModeratorGuard().canActivate(contextFor().ctx),
    ).resolves.toBe(false);
  });

  it('lets an Architecto admin through on the token Architecto signed', async () => {
    const s = staff();
    const { ctx, req } = contextFor(undefined, 'Bearer architecto-token');
    await expect(new ModeratorGuard(s as any).canActivate(ctx)).resolves.toBe(
      true,
    );
    expect(s.authenticate).toHaveBeenCalledWith('architecto-token');
    expect(req.user).toEqual({ id: 'staff-1', isAdmin: true, isStaff: true });
    expect(jwt).not.toHaveBeenCalled();
  });

  it('refuses a staff identity that is no admin', async () => {
    const s = staff({ id: 'staff-2', isAdmin: false });
    const { ctx } = contextFor(undefined, 'Bearer architecto-token');
    expect(
      await refusal(new ModeratorGuard(s as any).canActivate(ctx)),
    ).toMatchObject({ status: 403, code: 'ADMIN_REQUIRED' });
  });

  it('reads any other bearer as an app session', async () => {
    jwt.mockResolvedValue(true);
    const s = staff();
    const { ctx } = contextFor(
      { id: 'u1', isSuperAdmin: true },
      'Bearer app-token',
    );
    await expect(new ModeratorGuard(s as any).canActivate(ctx)).resolves.toBe(
      true,
    );
    expect(s.authenticate).not.toHaveBeenCalled();
    expect(jwt).toHaveBeenCalled();
  });
});
