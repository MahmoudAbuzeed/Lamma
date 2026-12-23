import { RealtimeService } from './realtime.service';
import { makeRedis } from '../../test/kit/mocks';

describe('RealtimeService.memberSockets', () => {
  let svc: RealtimeService;
  let fetchSockets: jest.Mock;
  let inRoom: jest.Mock;

  beforeEach(() => {
    svc = new RealtimeService(makeRedis() as never);
    fetchSockets = jest.fn().mockResolvedValue([]);
    inRoom = jest.fn(() => ({ fetchSockets }));
  });

  it('cannot tell without a socket server', async () => {
    await expect(svc.memberSockets('r1')).resolves.toBeNull();
  });

  it('counts the sockets that joined as members, not a moderator watching', async () => {
    svc.attach({ in: inRoom } as never);
    fetchSockets.mockResolvedValue([
      { data: { roomId: 'r1' } },
      { data: { roomId: 'r1' } },
      { data: { watching: 'r1' } },
      { data: { roomId: 'r2', watching: 'r1' } },
      {},
    ]);
    await expect(svc.memberSockets('r1')).resolves.toBe(2);
    expect(inRoom).toHaveBeenCalledWith('room:r1');
    fetchSockets.mockResolvedValue([]);
    await expect(svc.memberSockets('r1')).resolves.toBe(0);
  });

  it('cannot tell when a task does not answer', async () => {
    svc.attach({ in: inRoom } as never);
    fetchSockets.mockRejectedValue(new Error('timeout reached'));
    await expect(svc.memberSockets('r1')).resolves.toBeNull();
  });
});
