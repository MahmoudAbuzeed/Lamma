import { TrackSource } from 'livekit-server-sdk';
import { CallRoomsService } from './call-rooms.service';
import { makeConfig } from '../../test/kit/mocks';

const mockRoomClient = {
  removeParticipant: jest.fn(),
  deleteRoom: jest.fn(),
  updateParticipant: jest.fn(),
};
jest.mock('livekit-server-sdk', () => ({
  ...jest.requireActual('livekit-server-sdk'),
  RoomServiceClient: jest.fn(() => mockRoomClient),
}));

const ENV = {
  LIVEKIT_URL: 'ws://livekit.test:7880',
  LIVEKIT_API_KEY: 'devkey',
  LIVEKIT_API_SECRET: 'secret-that-is-long-enough-for-hs256',
};
const ROOM = 'r1';

describe('CallRoomsService', () => {
  const make = (env: Record<string, unknown> = ENV) =>
    new CallRoomsService(makeConfig(env) as never);

  beforeEach(() => {
    jest.clearAllMocks();
    mockRoomClient.removeParticipant.mockResolvedValue(undefined);
    mockRoomClient.deleteRoom.mockResolvedValue(undefined);
    mockRoomClient.updateParticipant.mockResolvedValue({});
  });

  it('has a client only with url, key and secret', () => {
    expect(make().client).not.toBeNull();
    expect(make().isConfigured()).toBe(true);
    expect(make({ ...ENV, LIVEKIT_API_SECRET: '' }).client).toBeNull();
    expect(make({ ...ENV, LIVEKIT_API_SECRET: '' }).isConfigured()).toBe(false);
    expect(make({}).client).toBeNull();
  });

  it('remove takes the member out of the room call', async () => {
    await make().remove(ROOM, 'u1');
    expect(mockRoomClient.removeParticipant).toHaveBeenCalledWith(
      'room-r1',
      'u1',
    );
  });

  it('remove is quiet when the member is not in the call', async () => {
    mockRoomClient.removeParticipant.mockRejectedValue(new Error('not found'));
    await expect(make().remove(ROOM, 'u1')).resolves.toBeUndefined();
  });

  it('close ends the call and survives a LiveKit outage', async () => {
    await make().close(ROOM);
    expect(mockRoomClient.deleteRoom).toHaveBeenCalledWith('room-r1');
    mockRoomClient.deleteRoom.mockRejectedValue(new Error('down'));
    await expect(make().close(ROOM)).resolves.toBeUndefined();
  });

  it('setPublish lets a player publish and limits an audio-only room to the mic', async () => {
    await make().setPublish(ROOM, 'u1', { canPublish: true, video: true });
    await make().setPublish(ROOM, 'u1', { canPublish: true, video: false });
    const permissions = mockRoomClient.updateParticipant.mock.calls.map(
      (c) => c[2].permission,
    );
    expect(mockRoomClient.updateParticipant.mock.calls[0].slice(0, 2)).toEqual([
      'room-r1',
      'u1',
    ]);
    expect(permissions[0]).toMatchObject({
      canPublish: true,
      canSubscribe: true,
      canPublishSources: [],
    });
    expect(permissions[1].canPublishSources).toEqual([TrackSource.MICROPHONE]);
  });

  it('setPublish stops a spectator publishing but keeps them listening', async () => {
    await make().setPublish(ROOM, 'u1', { canPublish: false, video: true });
    expect(
      mockRoomClient.updateParticipant.mock.calls[0][2].permission,
    ).toMatchObject({ canPublish: false, canSubscribe: true });
    mockRoomClient.updateParticipant.mockRejectedValue(new Error('not found'));
    await expect(
      make().setPublish(ROOM, 'u1', { canPublish: false, video: true }),
    ).resolves.toBeUndefined();
  });

  it('silence leaves a member the camera alone and survives a LiveKit outage', async () => {
    await make().silence(ROOM, 'u1');
    expect(mockRoomClient.updateParticipant).toHaveBeenCalledWith(
      'room-r1',
      'u1',
      {
        permission: expect.objectContaining({
          canPublish: true,
          canSubscribe: true,
          canPublishSources: [TrackSource.CAMERA],
        }),
      },
    );
    mockRoomClient.updateParticipant.mockRejectedValue(new Error('not found'));
    await expect(make().silence(ROOM, 'u1')).resolves.toBeUndefined();
  });

  it('does nothing without LiveKit', async () => {
    const off = make({});
    await off.remove(ROOM, 'u1');
    await off.close(ROOM);
    await off.silence(ROOM, 'u1');
    await off.setPublish(ROOM, 'u1', { canPublish: true, video: true });
    expect(mockRoomClient.removeParticipant).not.toHaveBeenCalled();
    expect(mockRoomClient.deleteRoom).not.toHaveBeenCalled();
    expect(mockRoomClient.updateParticipant).not.toHaveBeenCalled();
  });
});
