import { createHash, randomUUID } from 'crypto';
import { AccessToken } from 'livekit-server-sdk';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, client, signUp } from '../kit/actors';
import { LIVEKIT_KEY, LIVEKIT_SECRET } from '../kit/env';
import { connect, GameClient } from '../kit/socket';
import { openRoom, OpenRoom, quiesce, sleep } from '../kit/live';
import { fakeArchitecto, FakeArchitecto } from '../kit/staff';

export const COVERS = [
  'GET /admin/moderation/rooms',
  'GET /admin/moderation/rooms/{id}',
  'POST /admin/moderation/rooms/{id}/watch',
];

const decode = (jwt: string) =>
  JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));

describe('unseen room watch (e2e)', () => {
  let t: TestApp;
  let architecto: FakeArchitecto;
  let mod: Actor, host: Actor, player: Actor;
  let r: OpenRoom;
  const subject = `arch-${randomUUID()}`;
  const open: GameClient[] = [];

  const conn = async (a: Actor) => {
    const c = await connect(t, a.accessToken);
    open.push(c);
    return c;
  };
  /** A player reports the room; the answer carries the report's id. */
  const report = (who: Actor, roomId = r.roomId) =>
    client(t, who).post('/reports', {
      targetType: 'ROOM',
      targetId: roomId,
      reason: 'harassment',
    });
  const silent = async (c: GameClient, event: string, ms = 400) => {
    await sleep(ms);
    return !c.events.some((e) => e.event === event);
  };

  beforeAll(async () => {
    architecto = await fakeArchitecto();
    t = await createTestApp({ overrides: architecto.overrides });
    await resetThrottles(t);
    [mod, host, player] = await Promise.all([
      signUp(t, { name: 'Moderator' }),
      signUp(t),
      signUp(t),
    ]);
    const staff = client(t, { accessToken: await architecto.token(subject) });
    await staff.patch(`/admin/users/${mod.id}`, { isSuperAdmin: true });
    r = await openRoom(t, host, [player], {
      visibility: 'PRIVATE',
      settings: { listed: false },
    });
    open.push(...r.clients);
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t, open);
    await t.prisma.user.deleteMany({ where: { staffIdentity: { subject } } });
    await t.close();
  });

  it('nobody watches a room that was not reported, and a report by the team opens nothing', async () => {
    const staff = client(t, { accessToken: await architecto.token(subject) });
    const refused = async () => {
      for (const res of [
        await client(t, mod).post(`/admin/moderation/rooms/${r.roomId}/watch`),
        await client(t, mod).get(`/admin/moderation/rooms/${r.roomId}`),
        await staff.get(`/admin/moderation/rooms/${r.roomId}`),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('ROOM_NOT_REPORTED');
        expect(res.body.livekit).toBeUndefined();
      }
      const c = await conn(mod);
      expect(await c.emit('mod:watch', { roomId: r.roomId })).toMatchObject({
        ok: false,
        error: { code: 'ROOM_NOT_REPORTED' },
      });
    };
    await refused();
    expect((await report(mod)).status).toBe(201);
    await refused();
    const missing = await report(player, randomUUID());
    expect(missing.status).toBe(404);
  });

  it('a player outside the room reports it, and the team gets a mail', async () => {
    const passerBy = await signUp(t);
    const res = await report(passerBy);
    expect(res.status).toBe(201);
    expect(res.body.duplicate).toBe(false);
    expect((await report(passerBy)).body).toEqual({
      id: res.body.id,
      duplicate: true,
    });
    await sleep(200);
    expect(t.mail.count('ROOM', 'report')).toBeGreaterThanOrEqual(1);
  });

  it('lists every open room to a moderator, unlisted private ones too', async () => {
    const res = await client(t, mod).get('/admin/moderation/rooms');
    expect(res.status).toBe(200);
    const row = res.body.items.find((x: any) => x.id === r.roomId);
    expect(row).toMatchObject({
      visibility: 'PRIVATE',
      listed: false,
      members: 2,
      connected: 2,
      callActive: false,
      match: null,
      host: { id: host.id },
      code: null,
      watch: { reports: 1, until: null },
    });
    const one = await client(t, mod).get(`/admin/moderation/rooms/${r.roomId}`);
    expect(one.status).toBe(200);
    expect(one.body.room).toMatchObject({
      room: { id: r.roomId, code: null },
      me: { role: 'OBSERVER' },
    });
    expect(one.body.room.players.map((p: any) => p.userId)).toEqual([
      host.id,
      player.id,
    ]);
    expect(
      (await client(t, player).get('/admin/moderation/rooms')).status,
    ).toBe(403);
  });

  it('the panel gets a hidden, listen-only call seat, and the watch is audited', async () => {
    const staff = client(t, { accessToken: await architecto.token(subject) });
    const early = await staff.post(`/admin/moderation/rooms/${r.roomId}/watch`);
    expect(early.status).toBe(403);
    expect(early.body.code).toBe('SUPER_ADMIN_REQUIRED');
    await t.prisma.user.updateMany({
      where: { staffIdentity: { subject } },
      data: { isSuperAdmin: true },
    });
    const res = await staff.post(`/admin/moderation/rooms/${r.roomId}/watch`);
    expect(res.status).toBe(200);
    const left = new Date(res.body.until).getTime() - Date.now();
    expect(left).toBeGreaterThan(29 * 60_000);
    expect(left).toBeLessThanOrEqual(30 * 60_000);
    expect(res.body.room.me).toEqual({ role: 'OBSERVER' });
    const { livekit } = res.body;
    expect(livekit).toMatchObject({
      url: 'ws://127.0.0.1:7880',
      roomName: `room-${r.roomId}`,
      identity: expect.stringMatching(/^watch-/),
    });
    const claims = decode(livekit.token);
    expect(claims.exp * 1000 - Date.now()).toBeLessThanOrEqual(31 * 60_000);
    expect(claims.sub).toBe(livekit.identity);
    expect(claims.video).toMatchObject({
      room: `room-${r.roomId}`,
      roomJoin: true,
      hidden: true,
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
    });
    const audit = await t.prisma.auditLog.findFirst({
      where: { action: 'moderation.watch_room', resourceId: r.roomId },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.metadata).toMatchObject({
      visibility: 'PRIVATE',
      via: 'panel',
    });
    const closed = await staff.post(
      `/admin/moderation/rooms/${randomUUID()}/watch`,
    );
    expect(closed.status).toBe(404);
  });

  it('a player cannot watch', async () => {
    const outsider = await signUp(t);
    const c = await conn(outsider);
    const ack = await c.emit('mod:watch', { roomId: r.roomId });
    expect(ack).toMatchObject({
      ok: false,
      error: { code: 'SUPER_ADMIN_REQUIRED' },
    });
  });

  it('a super admin hears a private room, and nobody there knows', async () => {
    const [hostSocket, playerSocket] = r.clients;
    hostSocket.clear();
    playerSocket.clear();
    const watcher = await conn(mod);
    const ack = await watcher.emit('mod:watch', { roomId: r.roomId });
    expect(ack.ok).toBe(true);
    expect(ack.snapshot).toMatchObject({
      room: { id: r.roomId, code: null },
      me: { role: 'OBSERVER' },
    });
    expect(ack.snapshot.players.map((p: any) => p.userId)).not.toContain(
      mod.id,
    );
    expect(ack.match).toBeNull();
    expect(decode(ack.livekit.token).video.hidden).toBe(true);
    const audit = await t.prisma.auditLog.findFirst({
      where: {
        action: 'moderation.watch_room',
        resourceId: r.roomId,
        userId: mod.id,
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.metadata).toMatchObject({ via: 'socket' });

    expect(await silent(hostSocket, 'room:player_joined')).toBe(true);
    expect(await silent(playerSocket, 'room:presence', 0)).toBe(true);
    expect(
      await t.prisma.roomMember.count({
        where: { roomId: r.roomId, userId: mod.id },
      }),
    ).toBe(0);
    const state = await client(t, host).get(`/rooms/${r.roomId}`);
    expect(state.body.players.map((p: any) => p.userId)).toEqual([
      host.id,
      player.id,
    ]);

    // It hears what the room hears.
    const settings = await hostSocket.emit('room:settings', {
      roomId: r.roomId,
      patch: { videoEnabled: false },
    });
    expect(settings.ok).toBe(true);
    await watcher.waitFor('room:settings_changed');

    // It can do nothing the room would see.
    const start = await watcher.emit('room:start', { roomId: r.roomId });
    expect(start.ok).toBe(false);
    const media = await watcher.emit('media:state', {
      roomId: r.roomId,
      mic: true,
      cam: true,
    });
    expect(media.ok).toBe(true);
    expect(await silent(hostSocket, 'media:state')).toBe(true);

    // Leaving says nothing either, and the room goes quiet for it.
    const left = await watcher.emit('room:leave', { roomId: r.roomId });
    expect(left).toEqual({ ok: true });
    expect(await silent(hostSocket, 'room:player_left')).toBe(true);
    watcher.clear();
    await hostSocket.emit('room:settings', {
      roomId: r.roomId,
      patch: { videoEnabled: true },
    });
    expect(await silent(watcher, 'room:settings_changed')).toBe(true);
  });

  it('a call webhook for a watcher is never repeated to the room', async () => {
    const [hostSocket] = r.clients;
    hostSocket.clear();
    const body = JSON.stringify({
      event: 'participant_joined',
      room: { name: `room-${r.roomId}` },
      participant: { identity: `watch-${mod.id}-0a1b2c3d` },
    });
    const at = new AccessToken(LIVEKIT_KEY, LIVEKIT_SECRET, {
      identity: 'webhook',
    });
    at.sha256 = createHash('sha256').update(body).digest('base64');
    const res = await t.http
      .post('/api/livekit/webhook')
      .set('content-type', 'application/webhook+json')
      .set('authorization', await at.toJwt())
      .send(body);
    expect(res.status).toBe(201);
    expect(await silent(hostSocket, 'media:participant')).toBe(true);
  });

  it('mod:unwatch and joining a room for real both end the watch', async () => {
    const watcher = await conn(mod);
    expect((await watcher.emit('mod:watch', { roomId: r.roomId })).ok).toBe(
      true,
    );
    expect(await watcher.emit('mod:unwatch', {})).toEqual({ ok: true });
    watcher.clear();
    await r.clients[0].emit('room:settings', {
      roomId: r.roomId,
      patch: { videoEnabled: false },
    });
    expect(await silent(watcher, 'room:settings_changed')).toBe(true);

    const own = await openRoom(t, mod, []);
    open.push(...own.clients);
    expect((await watcher.emit('mod:watch', { roomId: r.roomId })).ok).toBe(
      true,
    );
    const joined = await watcher.emit('room:join', { roomId: own.roomId });
    expect(joined.ok).toBe(true);
    watcher.clear();
    await r.clients[0].emit('room:settings', {
      roomId: r.roomId,
      patch: { videoEnabled: true },
    });
    expect(await silent(watcher, 'room:settings_changed')).toBe(true);
    const refused = await watcher.emit('mod:watch', { roomId: own.roomId });
    expect(refused).toMatchObject({
      ok: false,
      error: { code: 'ALREADY_IN_ROOM' },
    });
  });

  it('closing the reports puts the watcher out and shuts the room again', async () => {
    const watcher = await conn(mod);
    expect((await watcher.emit('mod:watch', { roomId: r.roomId })).ok).toBe(
      true,
    );
    const staff = client(t, { accessToken: await architecto.token(subject) });
    const reports = await t.prisma.report.findMany({
      where: { targetType: 'ROOM', targetId: r.roomId, status: 'OPEN' },
    });
    for (const { id } of reports) {
      const res = await staff.post(`/admin/curation/reports/${id}/resolve`, {
        action: 'dismiss',
      });
      expect(res.status).toBe(201);
    }
    await watcher.waitFor('mod:watch_ended', (p) => p.roomId === r.roomId);
    watcher.clear();
    await r.clients[0].emit('room:settings', {
      roomId: r.roomId,
      patch: { videoEnabled: false },
    });
    expect(await silent(watcher, 'room:settings_changed')).toBe(true);
    expect(
      (await watcher.emit('mod:watch', { roomId: r.roomId })).error.code,
    ).toBe('ROOM_NOT_REPORTED');
  });

  it('a window that has run out is shut, until a player reports again', async () => {
    const filed = await report(player);
    await t.prisma.report.update({
      where: { id: filed.body.id },
      data: { watchOpenedAt: new Date(Date.now() - 31 * 60_000) },
    });
    const watch = () =>
      client(t, mod).post(`/admin/moderation/rooms/${r.roomId}/watch`);
    expect((await watch()).status).toBe(403);
    const again = await report(player);
    expect(again.body.duplicate).toBe(false);
    expect((await watch()).status).toBe(200);
  });

  it('the room code stays from a player who is not in the room', async () => {
    const outsider = await signUp(t);
    const res = await client(t, outsider).get(`/rooms/${r.roomId}`);
    expect(res.status).toBe(200);
    expect(res.body.room.code).toBeNull();
    const mine = await client(t, player).get(`/rooms/${r.roomId}`);
    expect(mine.body.room.code).toBe(r.code);
  });
});
