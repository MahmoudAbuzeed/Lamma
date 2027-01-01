import { randomUUID } from 'crypto';
import { io } from 'socket.io-client';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, client, signUp } from '../kit/actors';
import { connect, connectRejected, GameClient } from '../kit/socket';
import {
  closeAll,
  engineConst,
  fastPhases,
  fixtureQuiz,
  FixtureQuiz,
  openRoom,
  OpenRoom,
  playMatch,
  sleep,
  quiesce,
} from '../kit/live';
import { t as translate } from '../../src/i18n';
import { ROOM_EMPTY_CLOSE_MS } from '../../src/room/room.service';
import { RoomSweepService } from '../../src/room/room-sweep.service';

/** Socket-only suite: the REST routes it touches are declared by their own files. */
export const COVERS: string[] = [];

describe('socket rooms (e2e)', () => {
  let t: TestApp;
  let mcq2: FixtureQuiz;
  let restorePhases: () => void;
  const open: GameClient[] = [];

  /** Connects and remembers the client so afterAll can close it. */
  const conn = async (a: Actor) => {
    const c = await connect(t, a.accessToken);
    open.push(c);
    return c;
  };
  const room = async (
    host: Actor,
    others: Actor[],
    body: Record<string, unknown> = {},
  ) => {
    const r = await openRoom(t, host, others, body);
    open.push(...r.clients);
    return r;
  };
  const users = (n: number) =>
    Promise.all(Array.from({ length: n }, () => signUp(t)));
  const noEvent = async (c: GameClient, event: string, ms = 400) => {
    await sleep(ms);
    return !c.events.some((e) => e.event === event);
  };

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    mcq2 = await fixtureQuiz(t, 'mcq-2');
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t, open);
    restorePhases();
    await t.close();
  });

  describe('handshake', () => {
    it('hello carries the user and server clock (auth.token or Authorization header)', async () => {
      const [a] = await users(1);
      const c = await conn(a);
      expect(c.hello).toEqual({
        userId: a.id,
        serverNow: expect.any(Number),
        recovered: false,
      });
      const h = await connect(t, a.accessToken, { useHeader: true });
      open.push(h);
      expect(h.hello.userId).toBe(a.id);
    });

    it('refuses a missing, malformed or refresh token and a banned user', async () => {
      const [a, banned] = await users(2);
      const cases: Array<[string | undefined, string]> = [
        [undefined, 'missing token'],
        ['not.a.jwt', 'invalid token'],
        [a.refreshToken, 'refresh token'],
      ];
      for (const [token, reason] of cases) {
        const res = await connectRejected(t, token);
        expect(res.event).toBe('error');
        expect(res.payload).toMatchObject({ code: 'UNAUTHORIZED', reason });
        expect(res.payload.message).toBe(
          translate('ar-EG', 'errors.UNAUTHORIZED'),
        );
      }
      await t.prisma.user.update({
        where: { id: banned.id },
        data: { isBanned: true },
      });
      const res = await connectRejected(t, banned.accessToken);
      expect(res.payload).toMatchObject({
        code: 'ACCOUNT_SUSPENDED',
        reason: 'banned',
        banReason: null,
      });
      expect(res.payload.message).toBe(
        translate('ar-EG', 'errors.ACCOUNT_SUSPENDED'),
      );
    });

    it('localizes the refusal from Accept-Language', async () => {
      const payload = await new Promise<any>((resolve, reject) => {
        const s = io(`${t.baseUrl}/game`, {
          transports: ['websocket'],
          reconnection: false,
          forceNew: true,
          extraHeaders: { 'accept-language': 'en' },
        });
        const timer = setTimeout(() => reject(new Error('no error')), 5000);
        s.on('error', (p: unknown) => {
          clearTimeout(timer);
          s.close();
          resolve(p);
        });
      });
      expect(payload.message).toBe(translate('en', 'errors.UNAUTHORIZED'));
    });
  });

  describe('room:join', () => {
    let host: Actor, guestA: Actor, guestB: Actor;
    let r: OpenRoom;
    beforeAll(async () => {
      [host, guestA, guestB] = await users(3);
      r = await room(host, []);
    });

    it('needs a room id or a code', async () => {
      const c = await conn(guestA);
      const ack = await c.emit('room:join', {});
      expect(ack).toMatchObject({
        ok: false,
        error: {
          code: 'BAD_REQUEST',
          details: ['roomId or code required'],
        },
      });
      expect(ack.error.message).toEqual(expect.any(String));
    });

    it('404 for an unknown room id or code', async () => {
      const c = await conn(guestA);
      expect(
        (await c.emit('room:join', { roomId: randomUUID() })).error.code,
      ).toBe('ROOM_NOT_FOUND');
      expect((await c.emit('room:join', { code: 'ZZZZZZ' })).error.code).toBe(
        'ROOM_NOT_FOUND',
      );
    });

    it('a private room needs its code or an invite', async () => {
      const c = await conn(guestA);
      expect((await c.emit('room:join', { roomId: r.roomId })).error.code).toBe(
        'ROOM_PRIVATE',
      );
      expect(
        (await c.emit('room:join', { roomId: r.roomId, inviteCode: 'NOPE' }))
          .error.code,
      ).toBe('ROOM_PRIVATE');
      const ack = await c.emit('room:join', { code: r.code.toLowerCase() });
      expect(ack.ok).toBe(true);
      expect(ack.match).toBeNull();
      expect(ack.snapshot.room.id).toBe(r.roomId);
      expect(ack.snapshot.me).toEqual({ role: 'PLAYER' });
      const seen = await r.clients[0].waitFor(
        'room:player_joined',
        (p) => p.player.userId === guestA.id,
      );
      expect(seen.player).toMatchObject({ role: 'PLAYER', connected: true });
      expect(typeof seen.serverNow).toBe('number');

      // Members rejoin without a code, and joining again is idempotent.
      const again = await conn(guestA);
      const rejoin = await again.emit('room:join', { roomId: r.roomId });
      expect(rejoin.ok).toBe(true);
      expect(
        rejoin.snapshot.players.filter((p: any) => p.userId === guestA.id),
      ).toHaveLength(1);
    });

    it('an invite code from POST /rooms/{id}/invites works once', async () => {
      const inv = await client(t, host).post(`/rooms/${r.roomId}/invites`, {});
      const c = await conn(guestB);
      const ack = await c.emit('room:join', {
        roomId: r.roomId,
        inviteCode: inv.body.code,
      });
      expect(ack.ok).toBe(true);
      const row = await t.prisma.invite.findUniqueOrThrow({
        where: { code: inv.body.code },
      });
      expect(row.uses).toBe(1);
      expect(row.consumedAt).not.toBeNull();
    });

    it('a full room seats newcomers as spectators, then refuses them', async () => {
      const [h, p, s1, s2] = await users(4);
      const full = await room(h, [p], {
        settings: { maxPlayers: 2, maxSpectators: 1 },
      });
      const c1 = await conn(s1);
      const j1 = await c1.emit('room:join', {
        roomId: full.roomId,
        inviteCode: full.code,
      });
      expect(j1.snapshot.me.role).toBe('SPECTATOR');
      expect(j1.snapshot.spectators.map((x: any) => x.userId)).toEqual([s1.id]);
      const c2 = await conn(s2);
      const j2 = await c2.emit('room:join', {
        roomId: full.roomId,
        inviteCode: full.code,
      });
      expect(j2).toMatchObject({ ok: false, error: { code: 'ROOM_FULL' } });
    });

    it('a block keeps two players out of the same room, either way', async () => {
      const [h, p, blockedByHost, blocker] = await users(4);
      const r2 = await room(h, [p]);
      await client(t, h).post(`/social/block/${blockedByHost.id}`);
      await client(t, blocker).post(`/social/block/${p.id}`);
      for (const a of [blockedByHost, blocker]) {
        const c = await conn(a);
        const ack = await c.emit('room:join', {
          roomId: r2.roomId,
          inviteCode: r2.code,
        });
        expect(ack).toMatchObject({
          ok: false,
          error: { code: 'ROOM_UNAVAILABLE' },
        });
      }

      // Unblocked, the door opens again.
      await client(t, h).delete(`/social/block/${blockedByHost.id}`);
      const c = await conn(blockedByHost);
      const ack = await c.emit('room:join', {
        roomId: r2.roomId,
        inviteCode: r2.code,
      });
      expect(ack.ok).toBe(true);
    });

    it('joining another room leaves the first one', async () => {
      const [h1, h2, p] = await users(3);
      const a = await room(h1, [p]);
      const b = (await client(t, h2).post('/rooms', {})).body.room;
      const pc = a.clients[1];
      const ack = await pc.emit('room:join', {
        roomId: b.id,
        inviteCode: b.code,
      });
      expect(ack.ok).toBe(true);
      const left = await a.clients[0].waitFor(
        'room:player_left',
        (e) => e.userId === p.id,
      );
      expect(left.kicked).toBeUndefined();
      const state = await client(t, h1).get(`/rooms/${a.roomId}`);
      expect(state.body.players.map((x: any) => x.userId)).toEqual([h1.id]);
    });

    it('late joiners mid-match play when allowed, spectate when not', async () => {
      const [h, p, late1, late2] = await users(4);
      const r2 = await room(h, [p]);
      const st = await r2.clients[0].emit('room:start', {
        roomId: r2.roomId,
        quizId: mcq2.id,
        modeId: 'classic',
      });
      const matchId = st.matchId as string;
      const c1 = await conn(late1);
      const j1 = await c1.emit('room:join', {
        roomId: r2.roomId,
        inviteCode: r2.code,
      });
      expect(j1.snapshot.me.role).toBe('PLAYER');
      expect(j1.match).toMatchObject({ matchId, hostUserId: h.id });
      const joined = await r2.clients[0].waitFor(
        'match:player_joined',
        (e) => e.userId === late1.id,
      );
      expect(joined).toMatchObject({ matchId, role: 'PLAYER' });

      const patch = await r2.clients[0].emit('room:settings', {
        roomId: r2.roomId,
        patch: { allowLateJoin: false },
      });
      expect(patch.settings.allowLateJoin).toBe(false);
      const c2 = await conn(late2);
      const j2 = await c2.emit('room:join', {
        roomId: r2.roomId,
        inviteCode: r2.code,
      });
      expect(j2.snapshot.me.role).toBe('SPECTATOR');
      const spec = await r2.clients[0].waitFor(
        'match:player_joined',
        (e) => e.userId === late2.id,
      );
      expect(spec.role).toBe('SPECTATOR');
      expect(
        j2.match.players.find((x: any) => x.userId === late2.id).role,
      ).toBe('SPECTATOR');
      closeAll(c1, c2, ...r2.clients);
    });
  });

  describe('room:leave and host migration', () => {
    it('others hear room:player_left; leaving nowhere is fine', async () => {
      const [h, p] = await users(2);
      const r = await room(h, [p]);
      expect(
        await r.clients[1].emit('room:leave', { roomId: r.roomId }),
      ).toEqual({ ok: true });
      const ev = await r.clients[0].waitFor(
        'room:player_left',
        (e) => e.userId === p.id,
      );
      expect(typeof ev.serverNow).toBe('number');
      expect(await r.clients[1].emit('room:leave', {})).toEqual({ ok: true });
      const member = await t.prisma.roomMember.findFirstOrThrow({
        where: { roomId: r.roomId, userId: p.id },
      });
      expect(member.leftAt).not.toBeNull();
    });

    it('the earliest connected player inherits the room when the host leaves', async () => {
      const [h, p1, p2] = await users(3);
      const r = await room(h, [p1, p2]);
      await r.clients[0].emit('room:leave', { roomId: r.roomId });
      const changed = await r.clients[2].waitFor('room:host_changed');
      expect(changed.hostUserId).toBe(p1.id);
      const state = await client(t, p1).get(`/rooms/${r.roomId}`);
      expect(state.body.room.hostUserId).toBe(p1.id);
      expect(state.body.me).toEqual({ role: 'HOST' });
      const ack = await r.clients[1].emit('room:settings', {
        roomId: r.roomId,
        patch: { maxPlayers: 4 },
      });
      expect(ack.ok).toBe(true);
    });

    it('the room closes when the last member leaves', async () => {
      const [h] = await users(1);
      const r = await room(h, []);
      await r.clients[0].emit('room:leave', { roomId: r.roomId });
      const row = await t.prisma.room.findUniqueOrThrow({
        where: { id: r.roomId },
      });
      expect(row.status).toBe('CLOSED');
    });

    it('a host who drops mid-match is replaced after the host check', async () => {
      const restore = engineConst('HOST_CHECK_MS', 500);
      try {
        const [h, p] = await users(2);
        const r = await room(h, [p]);
        const st = await r.clients[0].emit('room:start', {
          roomId: r.roomId,
          quizId: mcq2.id,
          modeId: 'classic',
        });
        await r.clients[1].waitFor(
          'match:phase',
          (e) => e.matchId === st.matchId && e.phase === 'QUESTION',
        );
        r.clients[0].close();
        const presence = await r.clients[1].waitFor(
          'room:presence',
          (e) => e.userId === h.id,
        );
        expect(presence.connected).toBe(false);
        const changed = await r.clients[1].waitFor('room:host_changed');
        expect(changed.hostUserId).toBe(p.id);
        const snap = await r.clients[1].emit('match:resync', {
          matchId: st.matchId,
        });
        expect(snap.snapshot.hostUserId).toBe(p.id);
      } finally {
        restore();
      }
    });
  });

  describe('a room everyone went away from', () => {
    /** The job, run as if the clock read `at`: no test waits half an hour. */
    const sweep = (at: number) => t.app.get(RoomSweepService).closeEmpty(at);
    const rowOf = (roomId: string) =>
      t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    /** When the server saw the last socket go, once it has (and later than `after`). */
    const emptied = async (roomId: string, after = 0) => {
      for (let i = 0; i < 80; i++) {
        const at = Number(await t.redis.client.get(`room:${roomId}:empty-at`));
        if (at > after) return at;
        await sleep(50);
      }
      throw new Error(`room ${roomId} never emptied`);
    };

    it('stays open while a member is connected, however long', async () => {
      const [h] = await users(1);
      const r = await room(h, []);
      await sweep(Date.now() + 3 * ROOM_EMPTY_CLOSE_MS);
      expect((await rowOf(r.roomId)).status).toBe('OPEN');
    });

    it('closes once everyone has been gone for the wait, and not before', async () => {
      const [h, p] = await users(2);
      const r = await room(h, [p]);
      closeAll(...r.clients);
      const at = await emptied(r.roomId);
      // Nobody left: a dropped socket keeps its seat.
      expect(
        await t.prisma.roomMember.count({
          where: { roomId: r.roomId, leftAt: null },
        }),
      ).toBe(2);
      await sweep(at + ROOM_EMPTY_CLOSE_MS - 1000);
      expect((await rowOf(r.roomId)).status).toBe('OPEN');
      await sweep(at + ROOM_EMPTY_CLOSE_MS + 1000);
      const row = await rowOf(r.roomId);
      expect(row.status).toBe('CLOSED');
      expect(row.closedAt).not.toBeNull();
      expect(await t.redis.client.exists(`room:${r.roomId}:empty-at`)).toBe(0);
      const mine = await client(t, h).get('/rooms/mine');
      expect(mine.body.map((m: any) => m.id)).not.toContain(r.roomId);
      const back = await conn(h);
      expect(
        (await back.emit('room:join', { roomId: r.roomId })).error.code,
      ).toBe('ROOM_NOT_FOUND');
    });

    it('a member who comes back keeps the room, and going again starts the wait anew', async () => {
      const [h] = await users(1);
      const r = await room(h, []);
      r.clients[0].close();
      const first = await emptied(r.roomId);
      const back = await conn(h);
      expect((await back.emit('room:join', { roomId: r.roomId })).ok).toBe(
        true,
      );
      await sweep(first + ROOM_EMPTY_CLOSE_MS + 1000);
      expect((await rowOf(r.roomId)).status).toBe('OPEN');
      back.close();
      const second = await emptied(r.roomId, first);
      await sweep(second + ROOM_EMPTY_CLOSE_MS - 1000);
      expect((await rowOf(r.roomId)).status).toBe('OPEN');
      await sweep(second + ROOM_EMPTY_CLOSE_MS + 1000);
      expect((await rowOf(r.roomId)).status).toBe('CLOSED');
    });

    it('a room with no record of when it emptied waits a full turn first', async () => {
      const [h] = await users(1);
      const made = await client(t, h).post('/rooms', {
        title: 'Never joined',
        lang: 'ar-EG',
      });
      const roomId: string = made.body.room.id;
      const seen = Date.now() + ROOM_EMPTY_CLOSE_MS + 1000;
      await sweep(seen);
      expect((await rowOf(roomId)).status).toBe('OPEN');
      expect(Number(await t.redis.client.get(`room:${roomId}:empty-at`))).toBe(
        seen,
      );
      await sweep(seen + ROOM_EMPTY_CLOSE_MS - 1000);
      expect((await rowOf(roomId)).status).toBe('OPEN');
      await sweep(seen + ROOM_EMPTY_CLOSE_MS + 1000);
      expect((await rowOf(roomId)).status).toBe('CLOSED');
    });

    it('is left open while a member socket is in it, whatever Redis says', async () => {
      const [h] = await users(1);
      const r = await room(h, []);
      // Redis lost who is connected and holds an old record; the socket is still here.
      await t.redis.client.del(`room:${r.roomId}:connected`);
      await t.redis.client.set(`room:${r.roomId}:empty-at`, 1);
      await sweep(Date.now() + ROOM_EMPTY_CLOSE_MS + 1000);
      expect((await rowOf(r.roomId)).status).toBe('OPEN');
      r.clients[0].close();
      const at = await emptied(r.roomId, 1);
      await sweep(at + ROOM_EMPTY_CLOSE_MS + 1000);
      expect((await rowOf(r.roomId)).status).toBe('CLOSED');
    });
  });

  describe('auto-rematch countdown', () => {
    /** Plays one classic match with every client answering, up to the countdown. */
    const toCountdown = async (r: OpenRoom) => {
      const st = await r.clients[0].emit('room:start', {
        roomId: r.roomId,
        quizId: mcq2.id,
        modeId: 'classic',
      });
      expect(st.ok).toBe(true);
      await Promise.all(r.clients.map((c) => playMatch(t, c, st.matchId)));
      const scheduled = await r.clients[1].waitFor(
        'room:rematch_scheduled',
        (e) => e.afterMatchId === st.matchId,
      );
      return { matchId: st.matchId as string, scheduled };
    };
    const rematchRoom = (h: Actor, others: Actor[]) =>
      room(h, others, { settings: { autoRematch: true } });

    it('the room state carries it and turning it off cancels at once', async () => {
      const [h, p] = await users(2);
      const r = await rematchRoom(h, [p]);
      const { matchId, scheduled } = await toCountdown(r);
      const rejoin = await r.clients[1].emit('room:join', { roomId: r.roomId });
      expect(rejoin.snapshot.scheduledRematch).toEqual({
        afterMatchId: matchId,
        quizId: mcq2.id,
        modeId: scheduled.modeId,
        difficulty: 'MEDIUM',
        startsAt: scheduled.startsAt,
      });
      const ack = await r.clients[0].emit('room:settings', {
        roomId: r.roomId,
        autoRematch: false,
      });
      expect(ack.ok).toBe(true);
      const cancelled = await r.clients[1].waitFor(
        'room:rematch_cancelled',
        undefined,
        1000,
      );
      expect(cancelled.reason).toBe('disabled');
      const state = await client(t, p).get(`/rooms/${r.roomId}`);
      expect(state.body.scheduledRematch).toBeNull();
      await sleep(scheduled.startsAt - Date.now() + 500);
      expect(
        r.clients[1].events.filter((e) => e.event === 'match:started'),
      ).toHaveLength(1);
    });

    it('a host who drops hands over and the rematch still starts', async () => {
      const [h, p1, p2] = await users(3);
      const r = await rematchRoom(h, [p1, p2]);
      const { matchId } = await toCountdown(r);
      r.clients[0].close();
      const changed = await r.clients[1].waitFor(
        'room:host_changed',
        undefined,
        2000,
      );
      expect(changed.hostUserId).toBe(p1.id);
      expect(
        r.clients[1].events.some((e) => e.event === 'room:rematch_cancelled'),
      ).toBe(false);
      const next = await r.clients[2].waitFor(
        'match:started',
        (e) => e.matchId !== matchId,
        15_000,
      );
      expect(next.hostUserId).toBe(p1.id);
    });

    it('stops as not_enough_players when the last opponent leaves', async () => {
      const [h, p] = await users(2);
      const r = await rematchRoom(h, [p]);
      await toCountdown(r);
      await r.clients[1].emit('room:leave', { roomId: r.roomId });
      const cancelled = await r.clients[0].waitFor(
        'room:rematch_cancelled',
        undefined,
        1000,
      );
      expect(cancelled.reason).toBe('not_enough_players');
    });
  });

  describe('room:react', () => {
    it('everyone in the room sees who threw what at whom, until the host turns it off', async () => {
      const [h, p, out] = await users(3);
      const r = await room(h, [p]);
      const outsider = await conn(out);
      const ack = await r.clients[1].emit('room:react', {
        roomId: r.roomId,
        kind: 'tomato',
        toUserId: h.id,
      });
      expect(ack).toEqual({ ok: true, sent: true });
      for (const c of r.clients)
        expect(await c.waitFor('room:reaction')).toEqual({
          userId: p.id,
          toUserId: h.id,
          kind: 'tomato',
          serverNow: expect.any(Number),
        });
      const foreign = await outsider.emit('room:react', {
        roomId: r.roomId,
        kind: 'heart',
      });
      expect(foreign.error.code).toBe('ROOM_UNAVAILABLE');

      const off = await r.clients[0].emit('room:settings', {
        roomId: r.roomId,
        patch: { reactions: false },
      });
      expect(off.settings.reactions).toBe(false);
      r.clients[0].clear();
      const refused = await r.clients[1].emit('room:react', {
        roomId: r.roomId,
        kind: 'zaghrouta',
      });
      expect(refused.error.code).toBe('REACTIONS_OFF');
      expect(await noEvent(r.clients[0], 'room:reaction')).toBe(true);
    });
  });

  describe('room:settings', () => {
    it('host patches settings and the room hears room:settings_changed', async () => {
      const [h, p] = await users(2);
      const r = await room(h, [p]);
      const ack = await r.clients[0].emit('room:settings', {
        roomId: r.roomId,
        patch: { maxPlayers: 4, lang: 'en', autoRematch: true },
      });
      expect(ack.ok).toBe(true);
      expect(ack.settings).toMatchObject({
        maxPlayers: 4,
        lang: 'en',
        autoRematch: true,
      });
      const ev = await r.clients[1].waitFor('room:settings_changed');
      expect(ev.settings).toEqual(ack.settings);
      const row = await t.prisma.room.findUniqueOrThrow({
        where: { id: r.roomId },
      });
      expect(row.lang).toBe('en');
    });

    it('host previews the next quiz and mode; null clears the preview', async () => {
      const [h, p] = await users(2);
      const r = await room(h, [p]);
      const ack = await r.clients[0].emit('room:settings', {
        roomId: r.roomId,
        patch: { nextQuizId: mcq2.id, nextModeId: 'party' },
      });
      expect(ack.ok).toBe(true);
      expect(ack.settings).toMatchObject({
        nextQuizId: mcq2.id,
        nextModeId: 'party',
      });
      const ev = await r.clients[1].waitFor(
        'room:settings_changed',
        (e) => e.settings.nextModeId === 'party',
      );
      expect(ev.settings.nextQuizId).toBe(mcq2.id);
      const cleared = await r.clients[0].emit('room:settings', {
        roomId: r.roomId,
        patch: { nextQuizId: null },
      });
      expect(cleared.ok).toBe(true);
      expect(cleared.settings).toMatchObject({
        nextQuizId: null,
        nextModeId: 'party',
      });
      const tooLong = await r.clients[0].emit('room:settings', {
        roomId: r.roomId,
        patch: { nextQuizId: 'x'.repeat(65) },
      });
      expect(tooLong.ok).toBe(false);
      expect(tooLong.error.code).toBe('INVALID_ROOM_SETTINGS');
    });

    it('host previews the level; the start carries it into the match', async () => {
      const [h, p] = await users(2);
      const r = await room(h, [p]);
      const ack = await r.clients[0].emit('room:settings', {
        roomId: r.roomId,
        patch: { nextDifficulty: 'RANDOM' },
      });
      expect(ack.ok).toBe(true);
      expect(ack.settings.nextDifficulty).toBe('RANDOM');
      const ev = await r.clients[1].waitFor(
        'room:settings_changed',
        (e) => e.settings.nextDifficulty === 'RANDOM',
      );
      expect(ev.settings.nextDifficulty).toBe('RANDOM');
      const bad = await r.clients[0].emit('room:settings', {
        roomId: r.roomId,
        patch: { nextDifficulty: 'EXPERT' },
      });
      expect(bad.ok).toBe(false);
      expect(bad.error.code).toBe('INVALID_ROOM_SETTINGS');

      const badStart = await r.clients[0].emit('room:start', {
        roomId: r.roomId,
        quizId: mcq2.id,
        modeId: 'sudden-death',
        difficulty: 'EXPERT',
      });
      expect(badStart.ok).toBe(false);
      expect(badStart.error.code).toBe('BAD_REQUEST');

      const st = await r.clients[0].emit('room:start', {
        roomId: r.roomId,
        quizId: mcq2.id,
        modeId: 'sudden-death',
        difficulty: 'HARD',
      });
      expect(st.ok).toBe(true);
      const started = await r.clients[1].waitFor('match:started');
      expect(started.difficulty).toBe('HARD');
      expect(started.rules.timer).toEqual({ kind: 'perItem', seconds: 7 });
      expect(started.rules.scoring.basePoints).toBe(1300);
      expect(started.itemTimeMs).toBe(7000);
      const snap = await r.clients[1].emit('match:resync', {
        matchId: st.matchId,
      });
      expect(snap.snapshot.difficulty).toBe('HARD');
      expect(snap.snapshot.rules.timer.seconds).toBe(7);
      const row = await t.prisma.match.findUniqueOrThrow({
        where: { id: st.matchId },
      });
      expect(row.difficulty).toBe('HARD');
    });

    it('refuses non-hosts, bad settings and unknown rooms', async () => {
      const [h, p] = await users(2);
      const r = await room(h, [p]);
      const emit = (c: GameClient, body: object) =>
        c.emit('room:settings', body);
      expect(
        (
          await emit(r.clients[1], {
            roomId: r.roomId,
            patch: { maxPlayers: 3 },
          })
        ).error.code,
      ).toBe('NOT_HOST');
      const bad = await emit(r.clients[0], {
        roomId: r.roomId,
        patch: { maxPlayers: 1, colour: 'red' },
      });
      expect(bad.error.code).toBe('INVALID_ROOM_SETTINGS');
      expect(bad.error.errors.length).toBeGreaterThanOrEqual(2);
      expect(
        (
          await emit(r.clients[0], {
            roomId: r.roomId,
            patch: { maxPlayers: 12 },
          })
        ).error,
      ).toMatchObject({ code: 'ROOM_SIZE_PLAN', params: { max: 8 } });
      expect(
        (
          await emit(r.clients[0], {
            roomId: r.roomId,
            patch: { maxPlayers: null },
          })
        ).error,
      ).toMatchObject({ code: 'ROOM_SIZE_PLAN', params: { max: 8 } });
      expect(
        (await emit(r.clients[0], { roomId: randomUUID(), patch: {} })).error
          .code,
      ).toBe('ROOM_NOT_FOUND');
      const empty = await emit(r.clients[0], { roomId: r.roomId });
      expect(empty.ok).toBe(true);
      expect(empty.settings.maxPlayers).toBe(8);
    });
  });

  describe('room:kick', () => {
    it('host kicks a member, who is told and stops hearing the room', async () => {
      const [h, p, q] = await users(3);
      const r = await room(h, [p, q]);
      const [hc, pc, qc] = r.clients;
      expect(
        await hc.emit('room:kick', { roomId: r.roomId, userId: p.id }),
      ).toEqual({ ok: true });
      const kicked = await pc.waitFor('room:kicked');
      expect(kicked.roomId).toBe(r.roomId);
      const left = await qc.waitFor(
        'room:player_left',
        (e) => e.userId === p.id,
      );
      expect(left.kicked).toBe(true);
      pc.clear();
      await hc.emit('room:settings', {
        roomId: r.roomId,
        patch: { maxPlayers: 5 },
      });
      await qc.waitFor('room:settings_changed');
      expect(await noEvent(pc, 'room:settings_changed')).toBe(true);
      const back = await pc.emit('room:join', { roomId: r.roomId });
      expect(back.error.code).toBe('ROOM_PRIVATE');
    });

    it('refuses non-hosts and self-kicks', async () => {
      const [h, p] = await users(2);
      const r = await room(h, [p]);
      expect(
        (
          await r.clients[1].emit('room:kick', {
            roomId: r.roomId,
            userId: h.id,
          })
        ).error.code,
      ).toBe('NOT_HOST');
      expect(
        (
          await r.clients[0].emit('room:kick', {
            roomId: r.roomId,
            userId: h.id,
          })
        ).error.code,
      ).toBe('CANNOT_KICK_SELF');
    });
  });

  describe('room:promote', () => {
    it('moves members between players and spectators within the room size', async () => {
      const [h, p, s] = await users(3);
      const r = await room(h, [p, s], { settings: { maxPlayers: 2 } });
      const [hc, , sc] = r.clients;
      const full = await hc.emit('room:promote', {
        roomId: r.roomId,
        userId: s.id,
        role: 'PLAYER',
      });
      expect(full.error.code).toBe('ROOM_FULL');
      expect(
        await hc.emit('room:promote', {
          roomId: r.roomId,
          userId: p.id,
          role: 'SPECTATOR',
        }),
      ).toEqual({ ok: true, role: 'SPECTATOR' });
      expect(
        await hc.emit('room:promote', {
          roomId: r.roomId,
          userId: s.id,
          role: 'PLAYER',
        }),
      ).toEqual({ ok: true, role: 'PLAYER' });
      const ev = await sc.waitFor(
        'room:role_changed',
        (e) => e.userId === s.id,
      );
      expect(ev.role).toBe('PLAYER');
      const state = await client(t, h).get(`/rooms/${r.roomId}`);
      expect(state.body.spectators.map((x: any) => x.userId)).toEqual([p.id]);
      expect(
        (
          await sc.emit('room:promote', {
            roomId: r.roomId,
            userId: s.id,
            role: 'SPECTATOR',
          })
        ).error.code,
      ).toBe('NOT_HOST');
    });
  });

  describe('room:start', () => {
    it('acks the match id, or the coded error', async () => {
      const [h, p] = await users(2);
      const r = await room(h, [p]);
      const [hc, pc] = r.clients;
      const start = (c: GameClient, body: object) =>
        c.emit('room:start', { roomId: r.roomId, ...body });
      expect(
        (await start(pc, { quizId: mcq2.id, modeId: 'classic' })).error.code,
      ).toBe('NOT_HOST');
      expect(
        (await start(hc, { quizId: randomUUID(), modeId: 'classic' })).error
          .code,
      ).toBe('QUIZ_NOT_FOUND');
      expect(
        (await start(hc, { quizId: mcq2.id, modeId: 'trivia-bingo' })).error
          .code,
      ).toBe('MODE_NOT_APPLICABLE');
      const ok = await start(hc, { quizId: mcq2.id, modeId: 'classic' });
      expect(ok).toEqual({ ok: true, matchId: expect.any(String) });
      const pending = await pc.waitFor('match:pending');
      expect(pending).toMatchObject({ matchId: ok.matchId, roomId: r.roomId });
      expect(
        (await start(hc, { quizId: mcq2.id, modeId: 'classic' })).error.code,
      ).toBe('MATCH_RUNNING');
      closeAll(hc, pc);
    });
  });

  describe('room:ping and media:state', () => {
    it('ping echoes t with the server clock and is never rate-limited', async () => {
      const [a] = await users(1);
      const c = await conn(a);
      const ack = await c.emit('room:ping', { t: 1234, rtt: 80 });
      expect(ack).toEqual({ ok: true, t: 1234, serverNow: expect.any(Number) });
      expect(await c.emit('room:ping')).toMatchObject({ ok: true, t: null });
      const many = await Promise.all(
        Array.from({ length: 40 }, (_, i) => c.emit('room:ping', { t: i })),
      );
      expect(many.every((m) => m.ok)).toBe(true);
    });

    it('media:state reaches the others in the room only', async () => {
      const [h, p, outsider] = await users(3);
      const r = await room(h, [p]);
      const oc = await conn(outsider);
      const ack = await r.clients[0].emit('media:state', {
        roomId: r.roomId,
        mic: 1,
        cam: 0,
      });
      expect(ack).toEqual({ ok: true });
      const ev = await r.clients[1].waitFor('media:state');
      expect(ev).toEqual({
        userId: h.id,
        mic: true,
        cam: false,
        serverNow: expect.any(Number),
      });
      expect(await noEvent(r.clients[0], 'media:state', 100)).toBe(true);
      expect(
        await oc.emit('media:state', {
          roomId: r.roomId,
          mic: true,
          cam: true,
        }),
      ).toEqual({ ok: true });
      expect(await noEvent(r.clients[1], 'media:state', 300)).toBe(false);
      expect(
        r.clients[1].events.filter((e) => e.event === 'media:state'),
      ).toHaveLength(1);
    });

    it('rate-limits a flood from one socket', async () => {
      const [a] = await users(1);
      const c = await conn(a);
      const acks = await Promise.all(
        Array.from({ length: 30 }, () =>
          c.emit('media:state', { roomId: 'x', mic: true, cam: true }),
        ),
      );
      const limited = acks.filter((x) => x.error?.code === 'RATE_LIMITED');
      expect(limited.length).toBeGreaterThan(0);
      expect(acks.filter((x) => x.ok).length).toBeGreaterThanOrEqual(19);
    });
  });

  describe('social over the socket', () => {
    it('friend request, acceptance event, presence, invite link and room-opened notify', async () => {
      const [a, b, c] = await users(3);
      const ac = await conn(a);
      const bc = await conn(b);
      const cc = await conn(c);
      const req = await client(t, a).post('/social/requests', {
        userId: b.id,
      });
      expect(['PENDING', 'ACCEPTED']).toContain(req.body.status);
      const pending = await client(t, b).get('/social/requests');
      const inc = pending.body.incoming.find((x: any) => x.from.id === a.id);
      const acc = await client(t, b).post(`/social/requests/${inc.id}/accept`);
      expect(acc.body.status).toBe('ACCEPTED');
      await ac.waitFor('social:friend_accepted');

      const friends = await client(t, a).get('/social/friends');
      const f = friends.body.find((x: any) => x.id === b.id);
      expect(f.presence.status).not.toBe('offline');

      const link = await client(t, a).post('/social/invite-link');
      const viaLink = await client(t, c).post(
        `/social/invite-link/${link.body.code}/accept`,
      );
      expect(viaLink.body).toMatchObject({
        status: 'ACCEPTED',
        friend: { id: a.id },
      });

      const presence = await client(t, a).get(
        `/social/presence?ids=${b.id},${c.id}`,
      );
      expect(presence.body[b.id].status).toBe('online');
      bc.close();
      await sleep(300);
      const after = await client(t, a).get(`/social/presence?ids=${b.id}`);
      expect(after.body[b.id].status).toBe('offline');

      const dev = await client(t, a).post('/push/devices', {
        token: `fake-token-${a.id}`,
        platform: 'ANDROID',
        lang: 'ar-EG',
      });
      expect(dev.body.token).toBe(`fake-token-${a.id}`);
      expect(
        (await client(t, a).delete(`/push/devices/fake-token-${a.id}`)).status,
      ).toBeLessThan(300);

      const opened = await client(t, a).post('/rooms', { title: 'Come play' });
      const notify = await cc.waitFor(
        'notify',
        (e) => e.kind === 'room_opened_by_friend',
      );
      expect(notify.data).toEqual({
        roomId: opened.body.room.id,
        roomCode: opened.body.room.code,
      });

      const joined = await ac.emit('room:join', {
        roomId: opened.body.room.id,
      });
      expect(joined.ok).toBe(true);
      const inRoom = await client(t, c).get(`/social/presence?ids=${a.id}`);
      expect(inRoom.body[a.id]).toMatchObject({
        status: 'in_room',
        roomId: opened.body.room.id,
      });
    });
  });
});
