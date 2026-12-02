import { HttpException } from '@nestjs/common';
import {
  makeAudit,
  makeFlags,
  makePrisma,
  makeRedis,
  PrismaMock,
} from '../../../test/kit/mocks';
import { AdminPushService } from './admin-push.service';

describe('AdminPushService', () => {
  let prisma: PrismaMock;
  let redis: ReturnType<typeof makeRedis>;
  let audit: ReturnType<typeof makeAudit>;
  let push: { isConfigured: jest.Mock; send: jest.Mock };
  let queues: { add: jest.Mock; worker: jest.Mock };
  let flags: ReturnType<typeof makeFlags>;
  let svc: AdminPushService;
  const msg = { title: 'جديد', body: 'باكدجات جديدة', lang: 'ar' as const };

  beforeEach(() => {
    prisma = makePrisma();
    prisma.user.count.mockResolvedValue(42);
    redis = makeRedis();
    audit = makeAudit();
    push = {
      isConfigured: jest.fn(() => true),
      send: jest.fn().mockResolvedValue('push'),
    };
    queues = { add: jest.fn().mockResolvedValue({}), worker: jest.fn() };
    flags = makeFlags({ push: true });
    svc = new AdminPushService(
      prisma as never,
      redis as never,
      audit as never,
      flags as never,
      push as never,
      queues as never,
    );
  });

  it('counts the phones a dry run would reach, sending nothing', async () => {
    await expect(svc.broadcast('a', { ...msg, dryRun: true })).resolves.toEqual(
      { recipients: 42, ready: true, sent: false },
    );
    expect(prisma.user.count.mock.calls[0][0].where.deviceTokens).toEqual({
      some: { lang: { in: ['ar', 'ar-EG'] } },
    });
    expect(queues.add).not.toHaveBeenCalled();
  });

  it('queues one broadcast and audits it', async () => {
    await expect(svc.broadcast('a', msg)).resolves.toMatchObject({
      sent: true,
    });
    expect(queues.add).toHaveBeenCalledWith(
      'push-broadcast',
      'broadcast',
      { title: msg.title, body: msg.body, lang: 'ar' },
      expect.objectContaining({ jobId: expect.not.stringContaining(':') }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin.push.broadcast' }),
    );
  });

  it('refuses a second broadcast within ten minutes', async () => {
    await svc.broadcast('a', msg);
    const err = await svc.broadcast('a', msg).catch((e: unknown) => e);
    expect((err as HttpException).getStatus()).toBe(429);
    expect(queues.add).toHaveBeenCalledTimes(1);
  });

  it('answers 503 while push is off or not set up', async () => {
    push.isConfigured.mockReturnValue(false);
    const err = await svc.broadcast('a', msg).catch((e: unknown) => e);
    expect((err as HttpException).getStatus()).toBe(503);
    await expect(
      svc.broadcast('a', { ...msg, dryRun: true }),
    ).resolves.toMatchObject({ ready: false });
  });

  it('delivers to every recipient page by page', async () => {
    svc.onModuleInit();
    const deliver = queues.worker.mock.calls[0][1] as (job: {
      data: unknown;
    }) => Promise<void>;
    prisma.user.findMany
      .mockResolvedValueOnce([{ id: 'u1' }, { id: 'u2' }])
      .mockResolvedValueOnce([]);
    push.send.mockResolvedValueOnce('push').mockRejectedValueOnce(new Error());
    await deliver({ data: { title: 't', body: 'b', lang: 'all' } });
    expect(push.send).toHaveBeenCalledWith('u1', {
      kind: 'generic',
      vars: { title: 't', body: 'b' },
      data: { kind: 'broadcast' },
    });
    expect(prisma.user.findMany.mock.calls[1][0]).toMatchObject({
      cursor: { id: 'u2' },
      skip: 1,
    });
  });
});
