import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { makePrisma, PrismaMock } from '../../../test/kit/mocks';
import { StaffIdentityService, staffHandle } from './staff-identity.service';

const CLAIMS = { sub: 'arch-1', email: 'admin@archeticto.com', name: 'Admin' };

function link(
  over: Record<string, unknown> = {},
  user: Record<string, unknown> = {},
) {
  return {
    id: 'link-1',
    email: CLAIMS.email,
    lastSeenAt: new Date(),
    user: {
      id: 'staff-1',
      email: staffHandle('arch-1').email,
      name: 'Admin',
      isAdmin: true,
      isGuest: false,
      isBanned: false,
      banReason: null,
      locale: 'en',
      trustLevel: 3,
      ...user,
    },
    ...over,
  };
}

describe('StaffIdentityService', () => {
  let prisma: PrismaMock;
  let svc: StaffIdentityService;

  beforeEach(() => {
    prisma = makePrisma();
    svc = new StaffIdentityService(prisma as never);
  });

  it('reuses the staff user already linked to the Architecto admin', async () => {
    prisma.staffIdentity.findUnique.mockResolvedValue(link());
    await expect(svc.resolve(CLAIMS)).resolves.toEqual({
      id: 'staff-1',
      email: staffHandle('arch-1').email,
      name: 'Admin',
      isAdmin: true,
      isGuest: false,
      locale: 'en',
      trustLevel: 3,
    });
    expect(prisma.staffIdentity.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('creates an admin user that cannot sign in on first use', async () => {
    prisma.staffIdentity.findUnique.mockResolvedValue(null);
    prisma.staffIdentity.create.mockResolvedValue(link());
    await svc.resolve(CLAIMS);
    const data = prisma.staffIdentity.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      provider: 'architecto',
      subject: 'arch-1',
      email: CLAIMS.email,
      user: {
        create: {
          email: staffHandle('arch-1').email,
          username: staffHandle('arch-1').username,
          isAdmin: true,
          isEmailVerified: true,
          signupSource: 'architecto_staff',
        },
      },
    });
    expect(data.user.create.email).toMatch(/@staff\.invalid$/);
    expect(data.user.create.password).toMatch(/^\$2[aby]\$/);
  });

  it('takes the row another request created at the same moment', async () => {
    prisma.staffIdentity.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(link());
    prisma.staffIdentity.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(svc.resolve(CLAIMS)).resolves.toMatchObject({ id: 'staff-1' });
  });

  it('refuses a staff user banned in Lamma', async () => {
    prisma.staffIdentity.findUnique.mockResolvedValue(
      link({}, { isBanned: true, banReason: 'left the team' }),
    );
    const err = await svc.resolve(CLAIMS).catch((e: unknown) => e);
    expect((err as HttpException).getStatus()).toBe(403);
  });

  it('follows a renamed admin and notes the visit at most every few minutes', async () => {
    prisma.staffIdentity.findUnique.mockResolvedValue(
      link({ lastSeenAt: new Date(Date.now() - 10 * 60 * 1000) }),
    );
    const user = await svc.resolve({ ...CLAIMS, name: 'Mahmoud' });
    expect(user.name).toBe('Mahmoud');
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: 'Mahmoud' }),
      }),
    );
  });

  it('derives a stable handle and address per admin', () => {
    expect(staffHandle('arch-1')).toEqual(staffHandle('arch-1'));
    expect(staffHandle('arch-1').username).not.toBe(
      staffHandle('arch-2').username,
    );
    expect(staffHandle('arch-1').username).toMatch(/^staff_[0-9a-f]{10}$/);
  });
});
