import { makePrisma, makeRedis } from '../../test/kit/mocks';
import {
  REPORT_OPENS_WATCH_MS,
  RoomWatchService,
  WATCH_WINDOW_MS,
} from './room-watch.service';

function setup(rows: { targetId: string; watchOpenedAt: Date | null }[] = []) {
  const prisma = makePrisma();
  prisma.report.findMany.mockResolvedValue(rows);
  prisma.report.updateMany.mockResolvedValue({ count: 1 });
  const redis = makeRedis();
  const emit = jest.fn();
  const socketsLeave = jest.fn();
  const io = {
    to: jest.fn(() => ({ emit })),
    in: jest.fn(() => ({ socketsLeave })),
  };
  const calls = { remove: jest.fn().mockResolvedValue(undefined) };
  const service = new RoomWatchService(
    prisma as any,
    redis as any,
    { io } as any,
    calls as any,
  );
  return { service, prisma, redis, io, emit, socketsLeave, calls };
}

describe('RoomWatchService', () => {
  it('counts only open room reports by players, fresh or in their window', async () => {
    const k = setup();
    const before = Date.now();
    expect((await k.service.accessOf(['r1'])).size).toBe(0);
    const { where } = k.prisma.report.findMany.mock.calls[0][0];
    expect(where).toMatchObject({
      targetType: 'ROOM',
      status: 'OPEN',
      targetId: { in: ['r1'] },
      reporter: {
        isAdmin: false,
        isSuperAdmin: false,
        staffIdentity: { is: null },
      },
    });
    const [waiting, opened] = where.OR;
    expect(waiting.watchOpenedAt).toBeNull();
    const age = (d: Date) => before - d.getTime();
    expect(age(waiting.createdAt.gt)).toBeLessThanOrEqual(
      REPORT_OPENS_WATCH_MS,
    );
    expect(age(opened.watchOpenedAt.gt)).toBeLessThanOrEqual(WATCH_WINDOW_MS);
  });

  it('refuses a room with no such report', async () => {
    const k = setup();
    await expect(k.service.assertReported('r1')).rejects.toMatchObject({
      status: 403,
      response: { code: 'ROOM_NOT_REPORTED' },
    });
  });

  it('the first watch starts one window for every waiting report', async () => {
    const at = new Date();
    const k = setup([
      { targetId: 'r1', watchOpenedAt: at },
      { targetId: 'r1', watchOpenedAt: at },
    ]);
    const until = await k.service.open('r1');
    expect(until.getTime()).toBe(at.getTime() + WATCH_WINDOW_MS);
    const update = k.prisma.report.updateMany.mock.calls[0][0];
    expect(update.where.watchOpenedAt).toBeNull();
    expect((await k.service.accessOf(['r1'])).get('r1')).toEqual({
      reports: 2,
      until,
    });
  });

  it('puts watchers out of a room no report keeps open, and again if they come back', async () => {
    const k = setup();
    await k.service.rememberSeat(
      'r1',
      'watch-mod-1',
      new Date(Date.now() + 60_000),
    );
    await k.service.sweep();
    await k.service.sweep();
    expect(k.calls.remove).toHaveBeenCalledTimes(2);
    expect(k.calls.remove).toHaveBeenCalledWith('r1', 'watch-mod-1');
    expect(k.io.to).toHaveBeenCalledWith('watch:r1');
    expect(k.emit).toHaveBeenCalledWith('mod:watch_ended', {
      roomId: 'r1',
      serverNow: expect.any(Number),
    });
    expect(k.socketsLeave).toHaveBeenCalledWith(['room:r1', 'watch:r1']);
  });

  it('forgets a seat once its token has expired', async () => {
    const k = setup();
    await k.service.rememberSeat('r1', 'watch-mod-1', new Date(Date.now() - 1));
    await k.service.sweep();
    expect(k.calls.remove).toHaveBeenCalledTimes(1);
    await k.service.sweep();
    expect(k.calls.remove).toHaveBeenCalledTimes(1);
  });

  it('leaves the watchers of a reported room alone', async () => {
    const k = setup([{ targetId: 'r1', watchOpenedAt: new Date() }]);
    await k.service.rememberSeat(
      'r1',
      'watch-mod-1',
      new Date(Date.now() + 60_000),
    );
    await k.service.sweep();
    expect(k.calls.remove).not.toHaveBeenCalled();
    expect(k.socketsLeave).not.toHaveBeenCalled();
  });

  it('a sweep that fails is logged, not thrown', async () => {
    const k = setup();
    k.redis.client.hkeys = jest.fn().mockRejectedValue(new Error('down'));
    await expect(k.service.sweep()).resolves.toBeUndefined();
  });
});
