import { createHash, randomUUID } from 'crypto';
import { AccessToken, TokenVerifier } from 'livekit-server-sdk';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { LIVEKIT_KEY, LIVEKIT_SECRET } from '../kit/env';
import { closeAll, OpenRoom, openRoom, quiesce } from '../kit/live';

export const COVERS = [
  'POST /rooms/{id}/livekit/token',
  'POST /rooms/{id}/livekit/mute',
  'POST /rooms/{id}/livekit/kick',
  'POST /livekit/webhook',
];

/** Signs a webhook body the way LiveKit does: a JWT whose sha256 claim is the body hash. */
async function signed(body: string, secret = LIVEKIT_SECRET) {
  const at = new AccessToken(LIVEKIT_KEY, secret, { identity: 'webhook' });
  at.sha256 = createHash('sha256').update(body).digest('base64');
  return at.toJwt();
}

describe('livekit (e2e)', () => {
  let t: TestApp;
  let host: Actor, player: Actor, watcher: Actor, outsider: Actor;
  let r: OpenRoom;

  const decode = (jwt: string) =>
    JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
  const hook = (body: string, authorization?: string) => {
    let req = t.http
      .post('/api/livekit/webhook')
      .set('content-type', 'application/webhook+json');
    if (authorization) req = req.set('authorization', authorization);
    return req.send(body);
  };

  beforeAll(async () => {
    t = await createTestApp();
    [host, player, watcher, outsider] = await Promise.all([
      signUp(t),
      signUp(t),
      signUp(t),
      signUp(t),
    ]);
    r = await openRoom(t, host, [player, watcher], {
      settings: { maxPlayers: 2, videoEnabled: true },
    });
    expect(r.joins[2].snapshot.me.role).toBe('SPECTATOR');
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t, r.clients);
    await t.close();
  });

  describe('POST /rooms/{id}/livekit/token', () => {
    it('mints a publishing token for a player with the room grants', async () => {
      const res = await client(t, host).post(
        `/rooms/${r.roomId}/livekit/token`,
      );
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        url: 'ws://127.0.0.1:7880',
        roomName: `room-${r.roomId}`,
        canPublish: true,
        videoAllowed: true,
        policy: {
          maxVideoHeight: 360,
          stageVideoHeight: 720,
          simulcast: true,
          adaptiveStream: true,
          dynacast: true,
          audioOnlyAfterPoorMs: 5000,
        },
      });
      const claims = await new TokenVerifier(
        LIVEKIT_KEY,
        LIVEKIT_SECRET,
      ).verify(res.body.token);
      expect(claims.sub).toBe(host.id);
      expect(claims.video).toMatchObject({
        roomJoin: true,
        room: `room-${r.roomId}`,
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
        canUpdateOwnMetadata: false,
      });
      expect(claims.video?.canPublishSources).toBeUndefined();
      expect(JSON.parse(claims.metadata!)).toMatchObject({ role: 'HOST' });
      const raw = decode(res.body.token);
      // The SDK reads the clock once for nbf and again for exp: a second can tick between.
      expect(Math.abs(raw.exp - raw.nbf - 2 * 3600)).toBeLessThanOrEqual(1);

      const state = await client(t, host).get(`/rooms/${r.roomId}`);
      expect(state.body.room.livekitRoom).toBe(`room-${r.roomId}`);
    });

    it('a spectator only subscribes', async () => {
      const res = await client(t, watcher).post(
        `/rooms/${r.roomId}/livekit/token`,
      );
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        canPublish: false,
        videoAllowed: false,
        policy: { maxVideoHeight: 0 },
      });
      const claims = decode(res.body.token);
      expect(claims.video).toMatchObject({
        canPublish: false,
        canSubscribe: true,
        canPublishSources: ['microphone'],
      });
    });

    it('audio-only when the room turns video off', async () => {
      const h = await signUp(t);
      const audio = await openRoom(t, h, [], {
        settings: { videoEnabled: false },
      });
      try {
        const res = await client(t, h).post(
          `/rooms/${audio.roomId}/livekit/token`,
        );
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({
          canPublish: true,
          videoAllowed: false,
        });
        expect(decode(res.body.token).video.canPublishSources).toEqual([
          'microphone',
        ]);
      } finally {
        closeAll(...audio.clients);
      }
    });

    it('audio-only when the video_rooms flag is off', async () => {
      const admin = await asAdmin(t);
      const restore = await setFlags(t, admin, { video_rooms: false });
      try {
        const off = await client(t, player).post(
          `/rooms/${r.roomId}/livekit/token`,
        );
        expect(off.status).toBe(201);
        expect(off.body).toMatchObject({
          canPublish: true,
          videoAllowed: false,
          policy: { maxVideoHeight: 0 },
        });
      } finally {
        await restore();
      }
    });

    it('404 LIVEKIT_JOIN_ROOM_FIRST for a non-member or a closed room', async () => {
      const res = await client(t, outsider).post(
        `/rooms/${r.roomId}/livekit/token`,
      );
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('LIVEKIT_JOIN_ROOM_FIRST');
      const unknown = await client(t, host).post(
        `/rooms/${randomUUID()}/livekit/token`,
      );
      expect(unknown.status).toBe(404);

      const [h] = await Promise.all([signUp(t)]);
      const room = (await client(t, h).post('/rooms', {})).body.room;
      await client(t, h).post(`/rooms/${room.id}/close`);
      const closed = await client(t, h).post(`/rooms/${room.id}/livekit/token`);
      expect(closed.status).toBe(404);
      expect(closed.body.code).toBe('LIVEKIT_JOIN_ROOM_FIRST');
    });

    it('401 without a token', async () => {
      expect(
        (await client(t).post(`/rooms/${r.roomId}/livekit/token`)).status,
      ).toBe(401);
    });
  });

  describe('POST /rooms/{id}/livekit/mute', () => {
    it('host mutes everyone or one participant; the room hears media:muted', async () => {
      const [hc, pc] = r.clients;
      const all = await client(t, host).post(`/rooms/${r.roomId}/livekit/mute`);
      expect(all.status).toBe(201);
      // Nobody is published on the LiveKit server in tests, so nothing is muted.
      expect(all.body).toEqual({ muted: 0 });
      const ev = await pc.waitFor('media:muted', (p) => p.userId === null);
      expect(ev.byHost).toBe(true);

      const one = await client(t, host).post(
        `/rooms/${r.roomId}/livekit/mute`,
        {
          userId: player.id,
        },
      );
      expect(one.body).toEqual({ muted: 0 });
      await hc.waitFor('media:muted', (p) => p.userId === player.id);
    });

    it('403 NOT_HOST for anyone else, 404 for an unknown room, 401 without a token', async () => {
      const res = await client(t, player).post(
        `/rooms/${r.roomId}/livekit/mute`,
      );
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('NOT_HOST');
      const unknown = await client(t, host).post(
        `/rooms/${randomUUID()}/livekit/mute`,
      );
      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe('ROOM_NOT_FOUND');
      expect(
        (await client(t).post(`/rooms/${r.roomId}/livekit/mute`)).status,
      ).toBe(401);
    });

    it('mute: 400 VALIDATION for an unknown field or a non-string userId', async () => {
      for (const bad of [{ nope: 1 }, { userId: 7 }, { userId: { id: 'x' } }]) {
        const res = await client(t, host).post(
          `/rooms/${r.roomId}/livekit/mute`,
          bad,
        );
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION');
      }
    });
  });

  describe('POST /rooms/{id}/livekit/kick', () => {
    it('host removes a participant from the call', async () => {
      const res = await client(t, host).post(
        `/rooms/${r.roomId}/livekit/kick`,
        {
          userId: player.id,
        },
      );
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ removed: true });
    });

    it('403 NOT_HOST for anyone else, 404 for an unknown room, 401 without a token', async () => {
      const res = await client(t, player).post(
        `/rooms/${r.roomId}/livekit/kick`,
        { userId: host.id },
      );
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('NOT_HOST');
      const unknown = await client(t, host).post(
        `/rooms/${randomUUID()}/livekit/kick`,
        { userId: player.id },
      );
      expect(unknown.status).toBe(404);
      expect(
        (
          await client(t).post(`/rooms/${r.roomId}/livekit/kick`, {
            userId: player.id,
          })
        ).status,
      ).toBe(401);
    });

    it('400 VALIDATION without a userId, with a non-string one or an unknown field', async () => {
      for (const bad of [{}, { userId: 7 }, { userId: player.id, nope: 1 }]) {
        const res = await client(t, host).post(
          `/rooms/${r.roomId}/livekit/kick`,
          bad,
        );
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION');
      }
    });
  });

  describe('POST /livekit/webhook', () => {
    const event = (name: string, extra: object = {}) =>
      JSON.stringify({
        event: name,
        room: { name: `room-${r.roomId}` },
        ...extra,
      });

    it('a signed participant_joined reaches the room as media:participant', async () => {
      const body = event('participant_joined', {
        participant: { identity: player.id },
      });
      const res = await hook(body, await signed(body));
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ ok: true, event: 'participant_joined' });
      const ev = await r.clients[0].waitFor(
        'media:participant',
        (p) => p.userId === player.id && p.joined === true,
      );
      expect(typeof ev.serverNow).toBe('number');
    });

    it('participant_left broadcasts joined=false', async () => {
      const body = event('participant_left', {
        participant: { identity: watcher.id },
      });
      const res = await hook(body, await signed(body));
      expect(res.status).toBe(201);
      await r.clients[1].waitFor(
        'media:participant',
        (p) => p.userId === watcher.id && p.joined === false,
      );
    });

    it('room_finished clears the stored LiveKit room', async () => {
      await client(t, host).post(`/rooms/${r.roomId}/livekit/token`);
      expect(
        (await t.prisma.room.findUniqueOrThrow({ where: { id: r.roomId } }))
          .livekitRoom,
      ).toBe(`room-${r.roomId}`);
      const body = event('room_finished');
      const res = await hook(body, await signed(body));
      expect(res.body).toEqual({ ok: true, event: 'room_finished' });
      expect(
        (await t.prisma.room.findUniqueOrThrow({ where: { id: r.roomId } }))
          .livekitRoom,
      ).toBeNull();
    });

    it('events for rooms that are not ours are acknowledged and ignored', async () => {
      const body = JSON.stringify({
        event: 'participant_joined',
        room: { name: 'someone-else' },
        participant: { identity: 'x' },
      });
      const res = await hook(body, await signed(body));
      expect(res.status).toBe(201);
      expect(res.body.event).toBe('participant_joined');
    });

    it('401 WEBHOOK_SIGNATURE_INVALID for a bad, missing or mismatched signature', async () => {
      const body = event('participant_joined', {
        participant: { identity: host.id },
      });
      for (const auth of [
        'nope',
        undefined,
        await signed(body, 'wrong-secret'),
        await signed(`${body} `),
      ]) {
        const res = await hook(body, auth);
        expect(res.status).toBe(401);
        expect(res.body.code).toBe('WEBHOOK_SIGNATURE_INVALID');
      }
    });
  });
});
