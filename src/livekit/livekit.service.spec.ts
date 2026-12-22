import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'crypto';
import { AccessToken, TokenVerifier, TrackType } from 'livekit-server-sdk';
import { LivekitService } from './livekit.service';
import { CallRoomsService } from './call-rooms.service';
import {
  makeConfig,
  makeFlags,
  makePrisma,
  makeRealtime,
  PrismaMock,
} from '../../test/kit/mocks';

const mockRoomClient = {
  listParticipants: jest.fn(),
  mutePublishedTrack: jest.fn(),
  removeParticipant: jest.fn(),
  deleteRoom: jest.fn(),
};
jest.mock('livekit-server-sdk', () => ({
  ...jest.requireActual('livekit-server-sdk'),
  RoomServiceClient: jest.fn(() => mockRoomClient),
}));

const KEY = 'devkey';
const SECRET = 'secret-that-is-long-enough-for-hs256';
const ENV = {
  LIVEKIT_URL: 'ws://livekit.test:7880',
  LIVEKIT_API_KEY: KEY,
  LIVEKIT_API_SECRET: SECRET,
};
const HOST = 'host';
const ROOM = 'r1';

async function signedWebhook(body: object) {
  const raw = JSON.stringify(body);
  const at = new AccessToken(KEY, SECRET, { ttl: '1m' });
  at.sha256 = createHash('sha256').update(raw).digest('base64');
  return { raw, auth: await at.toJwt() };
}

describe('LivekitService', () => {
  let prisma: PrismaMock;
  let flags: ReturnType<typeof makeFlags>;
  let realtime: ReturnType<typeof makeRealtime>;
  let rooms: {
    settingsOf: jest.Mock;
    assertHost: jest.Mock;
    silencedIn: jest.Mock;
  };
  let entitlements: { limitsFor: jest.Mock };
  const make = (env: Record<string, unknown> = ENV) =>
    new LivekitService(
      prisma as never,
      flags as never,
      realtime as never,
      rooms as never,
      entitlements as never,
      new CallRoomsService(makeConfig(env) as never),
      makeConfig(env) as never,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = makePrisma();
    flags = makeFlags();
    realtime = makeRealtime();
    rooms = {
      settingsOf: jest.fn((r: { settings: any }) => ({
        videoEnabled: true,
        ...(r.settings ?? {}),
      })),
      assertHost: jest.fn().mockResolvedValue({}),
      silencedIn: jest.fn().mockResolvedValue(null),
    };
    entitlements = {
      limitsFor: jest.fn().mockResolvedValue({ maxVideoHeight: 720 }),
    };
    mockRoomClient.listParticipants.mockResolvedValue([]);
    mockRoomClient.mutePublishedTrack.mockResolvedValue(undefined);
    mockRoomClient.removeParticipant.mockResolvedValue(undefined);
    mockRoomClient.deleteRoom.mockResolvedValue(undefined);
  });

  it('is configured only with url, key and secret', () => {
    expect(make().isConfigured()).toBe(true);
    expect(make({ ...ENV, LIVEKIT_API_SECRET: '' }).isConfigured()).toBe(false);
    expect(make({}).isConfigured()).toBe(false);
    expect(make().roomName(ROOM)).toBe('room-r1');
  });

  describe('token', () => {
    const asMember = (role: string, settings: object = {}) =>
      prisma.roomMember.findFirst.mockResolvedValue({
        role,
        room: { status: 'LOBBY', settings },
        user: { name: 'Mona', avatarUrl: null },
      });

    it('is LIVEKIT_OFF when not configured', async () => {
      await expect(make({}).token('u1', ROOM)).rejects.toMatchObject({
        response: { code: 'LIVEKIT_OFF' },
      });
    });

    it('requires an active membership of an open room', async () => {
      prisma.roomMember.findFirst.mockResolvedValue(null);
      await expect(make().token('u1', ROOM)).rejects.toMatchObject({
        response: { code: 'LIVEKIT_JOIN_ROOM_FIRST' },
      });
      prisma.roomMember.findFirst.mockResolvedValue({
        role: 'PLAYER',
        room: { status: 'CLOSED', settings: {} },
        user: { name: 'x', avatarUrl: null },
      });
      await expect(make().token('u1', ROOM)).rejects.toMatchObject({
        response: { code: 'LIVEKIT_JOIN_ROOM_FIRST' },
      });
    });

    it('mints a publishing token with video for a player', async () => {
      asMember('PLAYER');
      const res = await make().token('u1', ROOM);
      expect(res).toMatchObject({
        url: ENV.LIVEKIT_URL,
        roomName: 'room-r1',
        canPublish: true,
        videoAllowed: true,
        policy: { maxVideoHeight: 720, stageVideoHeight: 720, simulcast: true },
      });
      const claims = await new TokenVerifier(KEY, SECRET).verify(res.token);
      expect(claims.sub).toBe('u1');
      expect(claims.name).toBe('Mona');
      expect(JSON.parse(claims.metadata!)).toEqual({
        role: 'PLAYER',
        avatarUrl: null,
      });
      expect(claims.video).toMatchObject({
        roomJoin: true,
        room: 'room-r1',
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
      });
      expect(claims.video?.canPublishSources).toBeUndefined();
      expect(prisma.room.updateMany).toHaveBeenCalledWith({
        where: { id: ROOM, livekitRoom: null },
        data: { livekitRoom: 'room-r1' },
      });
      expect(prisma.clientEvent.create).toHaveBeenCalledWith({
        data: {
          userId: 'u1',
          name: 'srv.call_join',
          props: { roomId: ROOM, video: true },
          ts: expect.any(Date),
        },
      });
    });

    it('lets a player on the free plan publish the stage stream at 720', async () => {
      asMember('PLAYER');
      entitlements.limitsFor.mockResolvedValue({ maxVideoHeight: 360 });
      const res = await make().token('u1', ROOM);
      expect(res.policy).toMatchObject({
        maxVideoHeight: 360,
        stageVideoHeight: 720,
      });
      entitlements.limitsFor.mockResolvedValue({ maxVideoHeight: 1080 });
      expect((await make().token('u1', ROOM)).policy.stageVideoHeight).toBe(
        1080,
      );
    });

    it('gives the actor on stage in Aflam the camera and no microphone', async () => {
      asMember('PLAYER');
      rooms.silencedIn.mockResolvedValue('u1');
      const res = await make().token('u1', ROOM);
      expect(res).toMatchObject({ canPublish: true, videoAllowed: true });
      const claims = await new TokenVerifier(KEY, SECRET).verify(res.token);
      expect(claims.video?.canPublishSources).toEqual(['camera']);
      expect(rooms.silencedIn).toHaveBeenCalledWith(ROOM);
      // Someone else on stage changes nothing for this member.
      rooms.silencedIn.mockResolvedValue('u2');
      const other = await make().token('u1', ROOM);
      const otherClaims = await new TokenVerifier(KEY, SECRET).verify(
        other.token,
      );
      expect(otherClaims.video?.canPublishSources).toBeUndefined();
    });

    // Audio-only grants pass the string 'microphone' where the SDK needs
    // TrackSource.MICROPHONE, so toJwt() throws. Flip to `it` once fixed.
    it('limits a spectator to listening', async () => {
      asMember('SPECTATOR');
      const res = await make().token('u1', ROOM);
      expect(res).toMatchObject({
        canPublish: false,
        videoAllowed: false,
        policy: { maxVideoHeight: 0, stageVideoHeight: 0 },
      });
      const claims = await new TokenVerifier(KEY, SECRET).verify(res.token);
      expect(claims.video?.canPublish).toBe(false);
    });

    it.each([
      ['the room disabled video', { videoEnabled: false }, {}],
      ['video_rooms is off', {}, { video_rooms: false }],
    ])('is microphone-only when %s', async (_l, settings, flagMap) => {
      for (const [k, v] of Object.entries(flagMap)) flags.set(k, v);
      asMember('PLAYER', settings);
      const res = await make().token('u1', ROOM);
      expect(res.videoAllowed).toBe(false);
      const claims = await new TokenVerifier(KEY, SECRET).verify(res.token);
      expect(claims.video?.canPublishSources).toEqual(['microphone']);
    });
  });

  describe('watchToken', () => {
    it('is null without LiveKit', async () => {
      await expect(
        make({}).watchToken('mod', ROOM, new Date(Date.now() + 600_000)),
      ).resolves.toBeNull();
    });

    it('is a hidden, listen-only seat under an identity that is not the user id', async () => {
      const res = await make().watchToken(
        'mod',
        ROOM,
        new Date(Date.now() + 600_000),
      );
      expect(res).toMatchObject({
        url: ENV.LIVEKIT_URL,
        roomName: 'room-r1',
        identity: expect.stringMatching(/^watch-mod-[0-9a-f]{8}$/),
      });
      const claims = await new TokenVerifier(KEY, SECRET).verify(res!.token);
      expect(claims.sub).toBe(res!.identity);
      expect(claims.video).toMatchObject({
        roomJoin: true,
        room: 'room-r1',
        hidden: true,
        canPublish: false,
        canSubscribe: true,
        canPublishData: false,
      });
      expect(Number(claims.exp) - Number(claims.nbf)).toBeLessThanOrEqual(3600);
      expect(prisma.room.updateMany).not.toHaveBeenCalled();
      expect(prisma.room.update).not.toHaveBeenCalled();
    });

    it('gives each watch its own identity', async () => {
      const a = await make().watchToken(
        'mod',
        ROOM,
        new Date(Date.now() + 600_000),
      );
      const b = await make().watchToken(
        'mod',
        ROOM,
        new Date(Date.now() + 600_000),
      );
      expect(a!.identity).not.toBe(b!.identity);
    });
  });

  describe('host controls', () => {
    const participant = (identity: string, tracks: object[]) => ({
      identity,
      tracks,
    });

    it('mute requires the host', async () => {
      rooms.assertHost.mockRejectedValue(new ForbiddenException());
      await expect(make().mute('u1', ROOM)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('mute-all silences every unmuted audio track except the host', async () => {
      mockRoomClient.listParticipants.mockResolvedValue([
        participant(HOST, [{ type: TrackType.AUDIO, muted: false, sid: 'h' }]),
        participant('a', [
          { type: TrackType.AUDIO, muted: false, sid: 'a1' },
          { type: TrackType.VIDEO, muted: false, sid: 'a2' },
        ]),
        participant('b', [{ type: TrackType.AUDIO, muted: true, sid: 'b1' }]),
      ]);
      await expect(make().mute(HOST, ROOM)).resolves.toEqual({ muted: 1 });
      expect(mockRoomClient.mutePublishedTrack).toHaveBeenCalledWith(
        'room-r1',
        'a',
        'a1',
        true,
      );
      expect(realtime.events('media:muted')[0].payload).toMatchObject({
        byHost: true,
        userId: null,
      });
    });

    it('mute-all never touches a hidden watcher', async () => {
      mockRoomClient.listParticipants.mockResolvedValue([
        participant('watch-mod-0a1b2c3d', [
          { type: TrackType.AUDIO, muted: false, sid: 'w1' },
        ]),
        participant('a', [{ type: TrackType.AUDIO, muted: false, sid: 'a1' }]),
      ]);
      await expect(make().mute(HOST, ROOM)).resolves.toEqual({ muted: 1 });
      expect(mockRoomClient.mutePublishedTrack).toHaveBeenCalledTimes(1);
      expect(mockRoomClient.mutePublishedTrack).toHaveBeenCalledWith(
        'room-r1',
        'a',
        'a1',
        true,
      );
    });

    it('mute targets one user when given', async () => {
      mockRoomClient.listParticipants.mockResolvedValue([
        participant('a', [{ type: TrackType.AUDIO, muted: false, sid: 'a1' }]),
        participant('b', [{ type: TrackType.AUDIO, muted: false, sid: 'b1' }]),
      ]);
      await expect(make().mute(HOST, ROOM, 'b')).resolves.toEqual({ muted: 1 });
      expect(mockRoomClient.mutePublishedTrack).toHaveBeenCalledTimes(1);
      expect(realtime.events('media:muted')[0].payload).toMatchObject({
        userId: 'b',
      });
    });

    it('mute survives a LiveKit outage', async () => {
      mockRoomClient.listParticipants.mockRejectedValue(new Error('down'));
      await expect(make().mute(HOST, ROOM)).resolves.toEqual({ muted: 0 });
    });

    it('mute is a no-op without LiveKit', async () => {
      await expect(make({}).mute(HOST, ROOM)).resolves.toEqual({ muted: 0 });
    });

    it('kick removes the participant and tolerates errors', async () => {
      mockRoomClient.removeParticipant.mockRejectedValue(new Error('gone'));
      await expect(make().kick(HOST, ROOM, 'a')).resolves.toEqual({
        removed: true,
      });
      expect(mockRoomClient.removeParticipant).toHaveBeenCalledWith(
        'room-r1',
        'a',
      );
      await expect(make({}).kick(HOST, ROOM, 'a')).resolves.toEqual({
        removed: true,
      });
    });
  });

  describe('webhook', () => {
    it('is LIVEKIT_OFF when not configured', async () => {
      await expect(make({}).webhook('{}', 'x')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it.each([
      ['no authorization', undefined],
      ['a garbage authorization', 'not-a-jwt'],
    ])('rejects %s', async (_l, auth) => {
      await expect(make().webhook('{}', auth)).rejects.toMatchObject({
        response: { code: 'WEBHOOK_SIGNATURE_INVALID' },
      });
    });

    it('rejects a body that does not match the signed hash', async () => {
      const { auth } = await signedWebhook({ event: 'room_started' });
      await expect(
        make().webhook(JSON.stringify({ event: 'room_finished' }), auth),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects a token signed with another secret', async () => {
      const raw = '{"event":"room_started"}';
      const at = new AccessToken(KEY, 'another-secret-long-enough-xxxxxx');
      at.sha256 = createHash('sha256').update(raw).digest('base64');
      await expect(
        make().webhook(raw, await at.toJwt()),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it.each([
      ['participant_joined', true],
      ['participant_left', false],
    ])('mirrors %s to the room', async (event, joined) => {
      const { raw, auth } = await signedWebhook({
        event,
        room: { name: 'room-r1' },
        participant: { identity: 'u1' },
      });
      await expect(make().webhook(raw, auth)).resolves.toEqual({
        ok: true,
        event,
      });
      expect(realtime.events('media:participant')[0]).toMatchObject({
        to: 'room:r1',
        payload: { userId: 'u1', joined },
      });
    });

    it.each(['participant_joined', 'participant_left'])(
      'says nothing to the room when a watcher is %s',
      async (event) => {
        const { raw, auth } = await signedWebhook({
          event,
          room: { name: 'room-r1' },
          participant: { identity: 'watch-mod-0a1b2c3d' },
        });
        await expect(make().webhook(raw, auth)).resolves.toEqual({
          ok: true,
          event,
        });
        expect(realtime.events('media:participant')).toHaveLength(0);
      },
    );

    it('clears the room on room_finished', async () => {
      const { raw, auth } = await signedWebhook({
        event: 'room_finished',
        room: { name: 'room-r1' },
      });
      await make().webhook(raw, auth);
      expect(prisma.room.updateMany).toHaveBeenCalledWith({
        where: { id: ROOM },
        data: { livekitRoom: null },
      });
    });

    it('ignores rooms it does not own', async () => {
      const { raw, auth } = await signedWebhook({
        event: 'participant_joined',
        room: { name: 'other-room' },
        participant: { identity: 'u1' },
      });
      await make().webhook(raw, auth);
      expect(realtime.emitted).toHaveLength(0);
    });
  });
});
