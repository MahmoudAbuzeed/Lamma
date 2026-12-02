import { ExecutionContext, HttpException } from '@nestjs/common';
import { AdminGuard } from './admin.guard';

function contextFor(
  user?: { isAdmin?: boolean },
  authorization?: string,
): ExecutionContext {
  const req: Record<string, unknown> = {
    user,
    headers: authorization ? { authorization } : {},
  };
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

  describe('a token Architecto signed for one of its admins', () => {
    const staffUser = { id: 'staff-1', isAdmin: true };
    function staff(user: unknown = staffUser) {
      return {
        isStaffToken: jest.fn((t: string) => t === 'architecto-token'),
        authenticate: jest.fn().mockResolvedValue(user),
      };
    }

    it('signs the admin in through the staff path, not the Lamma JWT', async () => {
      const auth = staff();
      const ctx = contextFor(undefined, 'Bearer architecto-token');
      await expect(
        new AdminGuard(auth as never).canActivate(ctx),
      ).resolves.toBe(true);
      expect(auth.authenticate).toHaveBeenCalledWith('architecto-token');
      expect(jwt).not.toHaveBeenCalled();
      expect(ctx.switchToHttp().getRequest().user).toBe(staffUser);
    });

    it('refuses a staff user whose admin right was taken away in Lamma', async () => {
      const auth = staff({ id: 'staff-1', isAdmin: false });
      const err = await new AdminGuard(auth as never)
        .canActivate(contextFor(undefined, 'Bearer architecto-token'))
        .catch((e: HttpException) => e);
      expect((err as HttpException).getStatus()).toBe(403);
    });

    it('passes the verifier rejection through', async () => {
      const auth = staff();
      const unauthorized = new HttpException({ code: 'UNAUTHORIZED' }, 401);
      auth.authenticate.mockRejectedValue(unauthorized);
      await expect(
        new AdminGuard(auth as never).canActivate(
          contextFor(undefined, 'Bearer architecto-token'),
        ),
      ).rejects.toBe(unauthorized);
    });

    it('leaves a Lamma session on the Lamma JWT path', async () => {
      const auth = staff();
      jwt.mockResolvedValue(true);
      await expect(
        new AdminGuard(auth as never).canActivate(
          contextFor({ isAdmin: true }, 'Bearer lamma-token'),
        ),
      ).resolves.toBe(true);
      expect(auth.authenticate).not.toHaveBeenCalled();
      expect(jwt).toHaveBeenCalled();
    });
  });

  it('returns false when the JWT guard declines', async () => {
    jwt.mockResolvedValue(false);
    await expect(
      new AdminGuard().canActivate(contextFor({ isAdmin: true })),
    ).resolves.toBe(false);
  });
});
