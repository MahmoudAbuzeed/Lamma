import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, client, signUp } from '../kit/actors';
import { connect, GameClient } from '../kit/socket';
import {
  fastPhases,
  fixtureQuiz,
  FixtureQuiz,
  openRoom,
  quiesce,
} from '../kit/live';
import { ROOM_EMPTY_CLOSE_MS } from '../../src/room/room.service';
import { AuthService } from '../../src/auth/auth.service';
import { RoomSweepService } from '../../src/room/room-sweep.service';

export const COVERS = [
  'POST /rooms/{id}/pin',
  'DELETE /rooms/{id}/pin',
  'DELETE /rooms/{id}/pin/mine',
  'PATCH /rooms/{id}',
  'POST /rooms/{id}/call',
];

describe('pinned rooms (e2e)', () => {
  let t: TestApp;
  let quiz: FixtureQuiz;
  let restorePhases: () => void;
  const open: GameClient[] = [];

  const conn = async (a: Actor) => {
    const c = await connect(t, a.accessToken);
    open.push(c);
    return c;
  };
  const users = (n: number) =>
    Promise.all(Array.from({ length: n }, () => signUp(t)));
  /** A room its host pinned while [others] were in it, everyone still inside. */
  const pinned = async (owner: Actor, others: Actor[], title = 'القعدة') => {
    const r = await openRoom(t, owner, others);
    open.push(...r.clients);
    const res = await client(t, owner).post(`/rooms/${r.roomId}/pin`, {
      title,
    });
    expect(res.status).toBe(200);
    return r;
  };
  const enter = async (a: Actor, roomId: string, inviteCode?: string) => {
    const c = await conn(a);
    const ack = await c.emit('room:join', {
      roomId,
      ...(inviteCode && { inviteCode }),
    });
    return { c, ack };
  };
  const rowOf = (id: string) =>
    t.prisma.room.findUniqueOrThrow({ where: { id } });
  const mine = async (a: Actor) =>
    (await client(t, a).get('/rooms/mine')).body as any[];

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    quiz = await fixtureQuiz(t, 'mcq-1');
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t, open);
    restorePhases();
    await t.close();
  });

  it('stays when everyone leaves, on its players home, and they come back without a code', async () => {
    const [owner, friend, stranger] = await users(3);
    const r = await pinned(owner, [friend], 'قعدة الخميس');
    expect(await r.clients[1].waitFor('room:info_changed')).toMatchObject({
      title: 'قعدة الخميس',
      ownerUserId: owner.id,
    });

    await r.clients[0].emit('room:leave', { roomId: r.roomId });
    await r.clients[1].waitFor(
      'room:host_changed',
      (p) => p.hostUserId === friend.id,
    );
    await r.clients[1].emit('room:leave', { roomId: r.roomId });
    expect(await rowOf(r.roomId)).toMatchObject({
      status: 'OPEN',
      hostUserId: owner.id,
      pinnedById: owner.id,
    });
    for (const who of [owner, friend])
      expect(await mine(who)).toEqual([
        expect.objectContaining({
          id: r.roomId,
          title: 'قعدة الخميس',
          ownerUserId: owner.id,
          seated: false,
          members: 0,
          connected: 0,
        }),
      ]);

    const out = await enter(stranger, r.roomId);
    expect(out.ack.error.code).toBe('ROOM_PRIVATE');

    // The friend is first back and runs it; the owner takes it over on arrival.
    const back = await enter(friend, r.roomId);
    expect(back.ack.snapshot.room).toMatchObject({
      hostUserId: friend.id,
      ownerUserId: owner.id,
    });
    const again = await enter(owner, r.roomId);
    expect(again.ack.snapshot.room.hostUserId).toBe(owner.id);
    await back.c.waitFor('room:host_changed', (p) => p.hostUserId === owner.id);
    expect(
      (
        await client(t, owner).post(`/rooms/${r.roomId}/start`, {
          quizId: quiz.id,
          modeId: 'classic',
        })
      ).status,
    ).toBe(201);
  });

  it('the sweep empties a pinned room everyone dropped out of, and never closes it', async () => {
    const [owner, friend] = await users(2);
    const r = await pinned(owner, [friend]);
    r.clients.forEach((c) => c.close());
    const until = Date.now() + 5000;
    let at = 0;
    while (!at && Date.now() < until) {
      at = Number(await t.redis.client.get(`room:${r.roomId}:empty-at`));
      await new Promise((ok) => setTimeout(ok, 50));
    }
    const now = at + ROOM_EMPTY_CLOSE_MS + 1000;
    await t.prisma.room.update({
      where: { id: r.roomId },
      data: { lastActivityAt: new Date(at - 1000) },
    });
    await t.app.get(RoomSweepService).closeEmpty(now);
    expect((await rowOf(r.roomId)).status).toBe('OPEN');
    expect(
      await t.prisma.roomMember.count({
        where: { roomId: r.roomId, leftAt: null },
      }),
    ).toBe(0);
    expect((await enter(friend, r.roomId)).ack.ok).toBe(true);
  });

  it('is renamed and closed by its owner only, and holds three rooms at most', async () => {
    const [owner, friend] = await users(2);
    const r = await pinned(owner, [friend]);
    const api = client(t, owner);
    await r.clients[0].emit('room:leave', { roomId: r.roomId });
    const byFriend = client(t, friend);
    expect(
      (await byFriend.patch(`/rooms/${r.roomId}`, { title: 'x' })).body.code,
    ).toBe('NOT_ROOM_OWNER');
    expect((await byFriend.post(`/rooms/${r.roomId}/close`)).body.code).toBe(
      'NOT_ROOM_OWNER',
    );
    expect((await byFriend.delete(`/rooms/${r.roomId}/pin`)).body.code).toBe(
      'NOT_ROOM_OWNER',
    );
    const named = await api.patch(`/rooms/${r.roomId}`, { title: ' الشلة ' });
    expect(named.body).toEqual({ title: 'الشلة' });
    await r.clients[1].waitFor('room:info_changed', (p) => p.title === 'الشلة');
    expect((await api.patch(`/rooms/${r.roomId}`, {})).status).toBe(400);

    for (const n of [2, 3]) {
      const made = await api.post('/rooms', { title: `R${n}` });
      expect(
        (await api.post(`/rooms/${made.body.room.id}/pin`, {})).status,
      ).toBe(200);
    }
    const fourth = await api.post('/rooms', { title: 'R4' });
    const refused = await api.post(`/rooms/${fourth.body.room.id}/pin`, {});
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: 'PINNED_ROOMS_LIMIT',
      params: { max: 3 },
    });
  });

  it('a player takes it off their home, and unpinning takes it off everyone’s', async () => {
    const [owner, friend, other] = await users(3);
    const r = await pinned(owner, [friend, other]);
    for (const c of r.clients) await c.emit('room:leave', { roomId: r.roomId });
    expect(
      (await client(t, friend).delete(`/rooms/${r.roomId}/pin/mine`)).body,
    ).toEqual({ removed: true });
    expect(await mine(friend)).toEqual([]);
    expect((await enter(friend, r.roomId)).ack.error.code).toBe('ROOM_PRIVATE');
    expect((await enter(friend, r.roomId, r.code)).ack.ok).toBe(true);
    expect(await mine(other)).toHaveLength(1);

    const gone = await client(t, owner).delete(`/rooms/${r.roomId}/pin`);
    expect(gone.body).toEqual({ closed: false });
    expect(await mine(other)).toEqual([]);
    expect(await mine(owner)).toEqual([]);
    expect((await rowOf(r.roomId)).pinnedById).toBeNull();
  });

  it('calls the players who are away, once in ten minutes', async () => {
    const [owner, friend, blocker] = await users(3);
    const r = await pinned(owner, [friend, blocker]);
    await r.clients[1].emit('room:leave', { roomId: r.roomId });
    await r.clients[2].emit('room:leave', { roomId: r.roomId });
    await client(t, blocker).post(`/social/block/${owner.id}`);
    const outside = await client(t, friend).post(`/rooms/${r.roomId}/call`);
    expect(outside.body.code).toBe('JOIN_ROOM_FIRST');

    const res = await client(t, owner).post(`/rooms/${r.roomId}/call`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      notified: 1,
      away: 1,
      nextCallAt: expect.any(Number),
    });
    const heard = await r.clients[1].waitFor(
      'notify',
      (p) => p.kind === 'room_call',
    );
    expect(heard).toMatchObject({
      data: { roomId: r.roomId, roomCode: r.code },
    });
    expect(heard.title).toContain('القعدة');
    expect(
      r.clients[2].events.some(
        (e) => e.event === 'notify' && e.payload.kind === 'room_call',
      ),
    ).toBe(false);
    // The one who blocked the owner has lost the room as well.
    expect(await mine(blocker)).toEqual([]);

    const soon = await client(t, owner).post(`/rooms/${r.roomId}/call`);
    expect(soon.status).toBe(409);
    expect(soon.body).toMatchObject({
      code: 'ROOM_CALL_COOLDOWN',
      params: { minutes: 10, seconds: expect.any(Number) },
    });
  });

  it('outlives the account of a player who was running it', async () => {
    const [owner, friend] = await users(2);
    const r = await pinned(owner, [friend]);
    await r.clients[0].emit('room:leave', { roomId: r.roomId });
    expect((await rowOf(r.roomId)).hostUserId).toBe(friend.id);
    await t.app.get(AuthService).deleteAccount(friend.id);
    expect((await rowOf(r.roomId)).hostUserId).toBe(owner.id);
    expect(await mine(owner)).toHaveLength(1);
  });
});
