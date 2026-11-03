import { CRON_LOCK, PrismaService } from './prisma.service';

describe('PrismaService.withAdvisoryLock', () => {
  let svc: PrismaService;
  let tx: { $queryRaw: jest.Mock };
  let txSpy: jest.SpyInstance;

  beforeEach(() => {
    svc = new PrismaService();
    tx = { $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]) };
    txSpy = jest
      .spyOn(svc, '$transaction')
      .mockImplementation(((fn: (t: unknown) => unknown) => fn(tx)) as never);
  });

  it('runs fn inside a long transaction when the lock is won', async () => {
    const fn = jest.fn().mockResolvedValue(undefined);
    await expect(svc.withAdvisoryLock(71, 2, fn)).resolves.toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(txSpy.mock.calls[0][1]).toEqual({
      maxWait: 10_000,
      timeout: 20 * 60 * 1000,
    });
    const [sql, k1, k2] = tx.$queryRaw.mock.calls[0];
    expect(sql.join('?')).toContain(
      'pg_try_advisory_xact_lock(?::int, ?::int)',
    );
    expect([k1, k2]).toEqual([71, 2]);
  });

  it.each([[[{ locked: false }]], [[]]])(
    'skips fn when the lock is held elsewhere (%j)',
    async (rows) => {
      tx.$queryRaw.mockResolvedValue(rows);
      const fn = jest.fn();
      await expect(svc.withAdvisoryLock(71, 2, fn)).resolves.toBe(false);
      expect(fn).not.toHaveBeenCalled();
    },
  );

  it('propagates an error from fn so the transaction rolls back', async () => {
    await expect(
      svc.withAdvisoryLock(71, 2, () =>
        Promise.reject(new Error('job failed')),
      ),
    ).rejects.toThrow('job failed');
  });

  it('gives each cron its own lock id in one namespace', () => {
    const { NAMESPACE, ...ids } = CRON_LOCK;
    expect(NAMESPACE).toBe(71);
    expect(new Set(Object.values(ids)).size).toBe(Object.keys(ids).length);
  });

  it('connects and disconnects with the module lifecycle', async () => {
    const connect = jest.spyOn(svc, '$connect').mockResolvedValue();
    const disconnect = jest.spyOn(svc, '$disconnect').mockResolvedValue();
    await svc.onModuleInit();
    await svc.onModuleDestroy();
    expect(connect).toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalled();
  });
});
