import { RoomSweepService } from './room-sweep.service';
import { ROOM_EMPTY_CLOSE_MS } from './room.service';
import { CRON_LOCK } from '../prisma/prisma.service';
import { makePrisma, makeRealtime, PrismaMock } from '../../test/kit/mocks';

const NOW = 1_800_000_000_000;
const CUTOFF = NOW - ROOM_EMPTY_CLOSE_MS;

describe('RoomSweepService', () => {
  let prisma: PrismaMock;
  let rooms: {
    connectedSet: jest.Mock;
    emptySince: jest.Mock;
    markEmpty: jest.Mock;
    currentMatchId: jest.Mock;
    close: jest.Mock;
    rest: jest.Mock;
    setCurrentMatch: jest.Mock;
  };
  let realtime: ReturnType<typeof makeRealtime>;
  let state: { meta: jest.Mock };
  let svc: RoomSweepService;

  const found = (...rows: Array<{ id: string; status?: string }>) =>
    prisma.room.findMany.mockResolvedValueOnce(
      rows.map((r) => ({ status: 'OPEN', ...r })),
    );

  beforeEach(() => {
    prisma = makePrisma();
    prisma.withAdvisoryLock = jest.fn(
      async (_ns: number, _key: number, fn: () => Promise<void>) => {
        await fn();
        return true;
      },
    );
    prisma.room.findMany.mockResolvedValue([]);
    rooms = {
      connectedSet: jest.fn().mockResolvedValue(new Set()),
      emptySince: jest.fn().mockResolvedValue(CUTOFF - 1),
      markEmpty: jest.fn().mockResolvedValue(undefined),
      currentMatchId: jest.fn().mockResolvedValue(null),
      close: jest.fn().mockResolvedValue({ closed: true }),
      rest: jest.fn().mockResolvedValue(false),
      setCurrentMatch: jest.fn().mockResolvedValue(undefined),
    };
    realtime = makeRealtime();
    state = { meta: jest.fn().mockResolvedValue(null) };
    svc = new RoomSweepService(
      prisma as never,
      rooms as never,
      realtime as never,
      state as never,
    );
  });

  it('closes a room nobody has been connected to for the whole wait', async () => {
    found({ id: 'r1' });
    await expect(svc.closeEmpty(NOW)).resolves.toBe(1);
    expect(rooms.close).toHaveBeenCalledWith('r1');
    expect(prisma.match.updateMany).not.toHaveBeenCalled();
  });

  it('asks only for open rooms that took nobody in since the cutoff', async () => {
    await svc.closeEmpty(NOW);
    expect(prisma.room.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        status: { in: ['OPEN', 'IN_MATCH'] },
        lastActivityAt: { lt: new Date(CUTOFF) },
        // A pinned room is looked at only while somebody holds a seat in it.
        OR: [{ pinnedById: null }, { members: { some: { leftAt: null } } }],
      },
      orderBy: { id: 'asc' },
    });
  });

  it('empties a pinned room instead of closing it, its lost match ended first', async () => {
    found({ id: 'r1', status: 'IN_MATCH' });
    rooms.rest.mockResolvedValue(true);
    await expect(svc.closeEmpty(NOW)).resolves.toBe(0);
    expect(prisma.match.updateMany).toHaveBeenCalled();
    expect(rooms.setCurrentMatch).toHaveBeenCalledWith('r1', null);
    expect(rooms.setCurrentMatch.mock.invocationCallOrder[0]).toBeLessThan(
      rooms.rest.mock.invocationCallOrder[0],
    );
    expect(rooms.rest).toHaveBeenCalledWith('r1');
    expect(rooms.close).not.toHaveBeenCalled();
  });

  it('leaves a room with someone connected', async () => {
    found({ id: 'r1' });
    rooms.connectedSet.mockResolvedValue(new Set(['u1']));
    await expect(svc.closeEmpty(NOW)).resolves.toBe(0);
    expect(rooms.close).not.toHaveBeenCalled();
    expect(rooms.markEmpty).not.toHaveBeenCalled();
  });

  it('starts the wait of a room with no record of when it emptied', async () => {
    found({ id: 'r1' });
    rooms.emptySince.mockResolvedValue(null);
    await expect(svc.closeEmpty(NOW)).resolves.toBe(0);
    expect(rooms.markEmpty).toHaveBeenCalledWith('r1', NOW);
    expect(rooms.close).not.toHaveBeenCalled();
  });

  it('leaves a room that emptied less than the wait ago', async () => {
    found({ id: 'r1' });
    rooms.emptySince.mockResolvedValue(CUTOFF + 1);
    await expect(svc.closeEmpty(NOW)).resolves.toBe(0);
    expect(rooms.close).not.toHaveBeenCalled();
    expect(realtime.memberSockets).not.toHaveBeenCalled();
  });

  it('leaves a room a member socket is in, or whose sockets cannot be told', async () => {
    found({ id: 'r1' }, { id: 'r2' });
    realtime.memberSockets.mockResolvedValueOnce(1).mockResolvedValueOnce(null);
    await expect(svc.closeEmpty(NOW)).resolves.toBe(0);
    expect(rooms.close).not.toHaveBeenCalled();
  });

  it('leaves a room in a match to the engine while the match is alive', async () => {
    found({ id: 'r1', status: 'IN_MATCH' });
    rooms.currentMatchId.mockResolvedValue('m1');
    state.meta.mockResolvedValue({ id: 'm1' });
    await expect(svc.closeEmpty(NOW)).resolves.toBe(0);
    expect(state.meta).toHaveBeenCalledWith('m1');
    expect(rooms.close).not.toHaveBeenCalled();
    expect(prisma.match.updateMany).not.toHaveBeenCalled();
  });

  it('ends the match rows of a room whose match is gone, then closes it', async () => {
    found({ id: 'r1', status: 'IN_MATCH' }, { id: 'r2', status: 'IN_MATCH' });
    rooms.currentMatchId
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('m2');
    await expect(svc.closeEmpty(NOW)).resolves.toBe(2);
    expect(prisma.match.updateMany).toHaveBeenCalledWith({
      where: { roomId: 'r1', status: 'RUNNING' },
      data: { status: 'ABORTED', endedAt: expect.any(Date) },
    });
    expect(prisma.match.updateMany).toHaveBeenCalledTimes(2);
    expect(rooms.close.mock.calls).toEqual([['r1'], ['r2']]);
  });

  it('a room that fails does not stop the others', async () => {
    found({ id: 'r1' }, { id: 'r2' });
    rooms.close.mockRejectedValueOnce(new Error('gone'));
    await expect(svc.closeEmpty(NOW)).resolves.toBe(1);
    expect(rooms.close.mock.calls).toEqual([['r1'], ['r2']]);
  });

  it('reads the rooms a page at a time, each after the last', async () => {
    const page = Array.from({ length: 200 }, (_, i) => ({
      id: `r${String(i).padStart(3, '0')}`,
    }));
    found(...page);
    found({ id: 'r200' });
    await expect(svc.closeEmpty(NOW)).resolves.toBe(201);
    expect(prisma.room.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.room.findMany.mock.calls[0][0].where.id).toBeUndefined();
    expect(prisma.room.findMany.mock.calls[1][0].where.id).toEqual({
      gt: 'r199',
    });
  });

  it('the job runs under its own lock, by the clock', async () => {
    found({ id: 'r1' });
    rooms.emptySince.mockResolvedValue(Date.now() - ROOM_EMPTY_CLOSE_MS - 1);
    await svc.sweep();
    expect(prisma.withAdvisoryLock).toHaveBeenCalledWith(
      CRON_LOCK.NAMESPACE,
      CRON_LOCK.ROOM_CLEANUP,
      expect.any(Function),
    );
    expect(rooms.close).toHaveBeenCalledWith('r1');
  });
});
