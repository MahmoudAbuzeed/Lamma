import { AuditService } from './audit.service';
import { makePrisma } from '../../test/kit/mocks';

describe('AuditService', () => {
  it('writes the entry with nulls for a system action', async () => {
    const prisma = makePrisma();
    await new AuditService(prisma as never).log({ action: 'cron.run' });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: {
        userId: null,
        action: 'cron.run',
        resource: undefined,
        resourceId: undefined,
        metadata: undefined,
        ipAddress: undefined,
        userAgent: undefined,
      },
    });
  });

  it('keeps every field and truncates the user agent to 512 chars', async () => {
    const prisma = makePrisma();
    await new AuditService(prisma as never).log({
      userId: 'u',
      action: 'a',
      resource: 'r',
      resourceId: 'id',
      metadata: { x: 1 },
      ipAddress: '1.2.3.4',
      userAgent: 'x'.repeat(600),
    });
    const data = prisma.auditLog.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      userId: 'u',
      resource: 'r',
      resourceId: 'id',
      metadata: { x: 1 },
      ipAddress: '1.2.3.4',
    });
    expect(data.userAgent).toHaveLength(512);
  });

  it('never fails the caller when the write fails', async () => {
    const prisma = makePrisma();
    prisma.auditLog.create.mockRejectedValue(new Error('db down'));
    await expect(
      new AuditService(prisma as never).log({ action: 'a' }),
    ).resolves.toBeUndefined();
  });
});
