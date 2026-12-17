import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { connect, GameClient } from '../kit/socket';
import { openRoom, OpenRoom, quiesce } from '../kit/live';

export const COVERS = [
  'GET /rooms/lobby',
  'POST /rooms/{id}/requests',
  'DELETE /rooms/{id}/requests/mine',
  'GET /rooms/{id}/requests',
  'POST /rooms/{id}/requests/{requestId}/approve',
  'POST /rooms/{id}/requests/{requestId}/reject',
];

describe('rooms on home and join requests (e2e)', () => {
  let t: TestApp;
  let restoreFlags: () => Promise<void>;
  let host: Actor;
  let listed: OpenRoom;
  let unlisted: OpenRoom;
  let open: OpenRoom;
  const sockets: GameClient[] = [];

  const conn = async (a: Actor) => {
    const c = await connect(t, a.accessToken);
    sockets.push(c);
    return c;
  };
  const lobbyRow = async (viewer: Actor, roomId: string) => {
    const res = await client(t, viewer).get('/rooms/lobby');
    expect(res.status).toBe(200);
    return res.body.items.find((x: any) => x.id === roomId);
  };
  const ask = (who: Actor, roomId = listed.roomId) =>
    client(t, who).post(`/rooms/${roomId}/requests`);

  beforeAll(async () => {
    t = await createTestApp();
    await resetThrottles(t);
    restoreFlags = await setFlags(t, await asAdmin(t), { room_lobby: true });
    host = await signUp(t, { name: 'Host' });
    const otherHost = await signUp(t);
    listed = await openRoom(t, host, [], {
      title: 'Listed private',
      visibility: 'PRIVATE',
    });
    unlisted = await openRoom(t, otherHost, [], {
      title: 'Unlisted private',
      visibility: 'PRIVATE',
      settings: { listed: false },
    });
    open = await openRoom(t, otherHost, [], {
      title: 'Public',
      visibility: 'PUBLIC',
    });
    sockets.push(...listed.clients, ...unlisted.clients, ...open.clients);
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t, sockets);
    await restoreFlags();
    await t.close();
  });

  it('lists public rooms and listed private ones, never a private code', async () => {
    const viewer = await signUp(t);
    const res = await client(t, viewer).get('/rooms/lobby');
    expect(res.status).toBe(200);
    const ids = res.body.items.map((x: any) => x.id);
    expect(ids).toEqual(expect.arrayContaining([listed.roomId, open.roomId]));
    expect(ids).not.toContain(unlisted.roomId);
    const priv = res.body.items.find((x: any) => x.id === listed.roomId);
    expect(priv).toMatchObject({
      title: 'Listed private',
      visibility: 'PRIVATE',
      code: null,
      access: 'REQUEST',
      members: 1,
      host: { id: host.id, name: 'Host' },
      settings: expect.objectContaining({ listed: true }),
    });
    expect(res.body.items.find((x: any) => x.id === open.roomId)).toMatchObject(
      { code: open.code, access: 'OPEN' },
    );
    expect((await lobbyRow(host, listed.roomId)).access).toBe('MEMBER');
    expect(JSON.stringify(res.body)).not.toContain(listed.code);

    const state = await client(t, viewer).get(`/rooms/${listed.roomId}`);
    expect(state.body.room.code).toBeNull();
    expect(state.body.joinRequests).toEqual([]);
  });

  it('request, approve, join without a code', async () => {
    const player = await signUp(t, { name: 'Asker' });
    const playerSocket = await conn(player);
    const [hostSocket] = listed.clients;

    const res = await ask(player);
    expect(res.status).toBe(201);
    expect(res.body.request).toMatchObject({ status: 'PENDING' });
    const requestId = res.body.request.id;
    const told = await hostSocket.waitFor(
      'room:join_request',
      (p) => p.request.id === requestId,
    );
    expect(told).toMatchObject({
      roomId: listed.roomId,
      request: { user: { id: player.id, name: 'Asker' } },
      pending: 1,
    });
    expect((await ask(player)).body.request.id).toBe(requestId);
    expect((await lobbyRow(player, listed.roomId)).access).toBe('PENDING');

    const list = await client(t, host).get(`/rooms/${listed.roomId}/requests`);
    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([
      expect.objectContaining({
        id: requestId,
        user: expect.objectContaining({ id: player.id }),
      }),
    ]);
    const asHost = await client(t, host).get(`/rooms/${listed.roomId}`);
    expect(asHost.body.joinRequests.map((x: any) => x.id)).toEqual([requestId]);
    const notHost = await client(t, player).get(
      `/rooms/${listed.roomId}/requests`,
    );
    expect(notHost.status).toBe(403);
    expect(notHost.body.code).toBe('NOT_HOST');

    const before = await playerSocket.emit('room:join', {
      roomId: listed.roomId,
    });
    expect(before).toMatchObject({
      ok: false,
      error: { code: 'ROOM_PRIVATE' },
    });

    const approve = await client(t, host).post(
      `/rooms/${listed.roomId}/requests/${requestId}/approve`,
    );
    expect(approve.status).toBe(200);
    expect(approve.body).toMatchObject({
      request: { id: requestId, status: 'APPROVED' },
      pending: 0,
    });
    expect(
      await playerSocket.waitFor('room:join_request_decided'),
    ).toMatchObject({ roomId: listed.roomId, requestId, status: 'APPROVED' });
    expect((await lobbyRow(player, listed.roomId)).access).toBe('APPROVED');
    const twice = await client(t, host).post(
      `/rooms/${listed.roomId}/requests/${requestId}/reject`,
    );
    expect(twice.status).toBe(404);
    expect(twice.body.code).toBe('JOIN_REQUEST_NOT_FOUND');

    const joined = await playerSocket.emit('room:join', {
      roomId: listed.roomId,
    });
    expect(joined.ok).toBe(true);
    expect(joined.snapshot.room.code).toBe(listed.code);
    expect((await lobbyRow(player, listed.roomId)).access).toBe('MEMBER');
    const again = await ask(player);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ALREADY_IN_ROOM');

    // A kick turns the approval into a refusal.
    const kicked = await hostSocket.emit('room:kick', {
      roomId: listed.roomId,
      userId: player.id,
    });
    expect(kicked.ok).toBe(true);
    const back = await playerSocket.emit('room:join', {
      roomId: listed.roomId,
    });
    expect(back).toMatchObject({ ok: false, error: { code: 'ROOM_PRIVATE' } });
    expect((await lobbyRow(player, listed.roomId)).access).toBe('REJECTED');
  });

  it('a no waits ten minutes before a new request', async () => {
    const player = await signUp(t);
    const playerSocket = await conn(player);
    const requestId = (await ask(player)).body.request.id;
    const no = await client(t, host).post(
      `/rooms/${listed.roomId}/requests/${requestId}/reject`,
    );
    expect(no.status).toBe(200);
    expect(no.body.request.status).toBe('REJECTED');
    expect(
      await playerSocket.waitFor('room:join_request_decided'),
    ).toMatchObject({ status: 'REJECTED' });
    expect((await lobbyRow(player, listed.roomId)).access).toBe('REJECTED');
    const soon = await ask(player);
    expect(soon.status).toBe(403);
    expect(soon.body).toMatchObject({
      code: 'JOIN_REQUEST_COOLDOWN',
      params: { minutes: 10 },
    });
    await t.prisma.roomJoinRequest.update({
      where: { id: requestId },
      data: { decidedAt: new Date(Date.now() - 11 * 60_000) },
    });
    expect((await lobbyRow(player, listed.roomId)).access).toBe('REQUEST');
    const later = await ask(player);
    expect(later.status).toBe(201);
    expect(later.body.request).toMatchObject({
      id: requestId,
      status: 'PENDING',
    });
    await client(t, player).delete(`/rooms/${listed.roomId}/requests/mine`);
  });

  it('a player takes a request back, and the host is told', async () => {
    const player = await signUp(t);
    const [hostSocket] = listed.clients;
    const requestId = (await ask(player)).body.request.id;
    const res = await client(t, player).delete(
      `/rooms/${listed.roomId}/requests/mine`,
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ cancelled: true });
    expect(
      await hostSocket.waitFor(
        'room:join_request_cancelled',
        (p) => p.requestId === requestId,
      ),
    ).toMatchObject({ roomId: listed.roomId, pending: 0 });
    const twice = await client(t, player).delete(
      `/rooms/${listed.roomId}/requests/mine`,
    );
    expect(twice.body).toEqual({ cancelled: false });
  });

  it.each([
    ['a public room', () => open.roomId, 409, 'JOIN_REQUEST_NOT_NEEDED'],
    ['an unlisted room', () => unlisted.roomId, 403, 'ROOM_NOT_LISTED'],
  ])('refuses a request to %s', async (_l, roomId, status, code) => {
    const res = await ask(await signUp(t), roomId());
    expect(res.status).toBe(status);
    expect(res.body.code).toBe(code);
  });

  it('a host who hides the room takes it off home', async () => {
    const own = await openRoom(t, host, [], { visibility: 'PRIVATE' });
    sockets.push(...own.clients);
    const viewer = await signUp(t);
    expect(await lobbyRow(viewer, own.roomId)).toBeDefined();
    const ack = await own.clients[0].emit('room:settings', {
      roomId: own.roomId,
      patch: { listed: false },
    });
    expect(ack.settings.listed).toBe(false);
    expect(await lobbyRow(viewer, own.roomId)).toBeUndefined();
    expect((await ask(viewer, own.roomId)).body.code).toBe('ROOM_NOT_LISTED');
  });

  it('closing a room expires its requests', async () => {
    const own = await openRoom(t, host, [], { visibility: 'PRIVATE' });
    sockets.push(...own.clients);
    const player = await signUp(t);
    const requestId = (await ask(player, own.roomId)).body.request.id;
    expect(
      (await client(t, host).post(`/rooms/${own.roomId}/close`)).status,
    ).toBe(201);
    const row = await t.prisma.roomJoinRequest.findUniqueOrThrow({
      where: { id: requestId },
    });
    expect(row.status).toBe('EXPIRED');
    expect(await lobbyRow(player, own.roomId)).toBeUndefined();
  });

  it('is off with the flag', async () => {
    const admin = await asAdmin(t);
    const restore = await setFlags(t, admin, { room_lobby: false });
    try {
      const viewer = await signUp(t);
      const res = await client(t, viewer).get('/rooms/lobby');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ROOM_LOBBY_OFF');
      expect((await ask(viewer)).body.code).toBe('ROOM_LOBBY_OFF');
    } finally {
      await restore();
    }
  });
});
