import { randomUUID } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { connect, GameClient } from '../kit/socket';
import { JsonSchemaService } from '../../src/common/schema/json-schema.service';
import {
  closeAll,
  fastPhases,
  fixtureQuiz,
  FixtureQuiz,
  openRoom,
  quiesce,
} from '../kit/live';

export const COVERS = [
  'POST /rooms',
  'GET /rooms/mine',
  'GET /rooms/public',
  'GET /rooms/code/{code}',
  'GET /rooms/{id}',
  'POST /rooms/{id}/invites',
  'GET /invites/{code}',
  'POST /rooms/{id}/start',
  'POST /rooms/{id}/close',
  'GET /matches/{id}',
];

describe('rooms (e2e)', () => {
  let t: TestApp;
  let host: Actor;
  let other: Actor;
  let admin: Actor;
  let mcq1: FixtureQuiz;
  let restorePhases: () => void;
  const sockets: GameClient[] = [];

  const create = (who: Actor, body: object = {}) =>
    client(t, who).post('/rooms', { title: 'Room', lang: 'ar-EG', ...body });

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    [host, other, admin] = await Promise.all([
      signUp(t),
      signUp(t),
      asAdmin(t),
    ]);
    mcq1 = await fixtureQuiz(t, 'mcq-1');
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t, sockets);
    restorePhases();
    await t.close();
  });

  describe('POST /rooms', () => {
    it('creates a private room with the caller as host', async () => {
      const res = await create(host, {
        title: 'Friday night',
        settings: { maxPlayers: 6, autoRematch: true },
      });
      expect(res.status).toBe(201);
      const { room, players, spectators, me } = res.body;
      expect(room).toMatchObject({
        title: 'Friday night',
        lang: 'ar-EG',
        visibility: 'PRIVATE',
        status: 'OPEN',
        hostUserId: host.id,
        livekitRoom: null,
        currentMatchId: null,
      });
      expect(room.code).toMatch(/^\d{6}$/);
      expect(room.settings).toEqual({
        maxPlayers: 6,
        maxSpectators: 50,
        videoEnabled: true,
        allowLateJoin: true,
        lang: 'ar-EG',
        autoRematch: true,
        listed: true,
        reactions: true,
      });
      expect(
        t.app.get(JsonSchemaService).validate('room-settings', room.settings),
      ).toEqual([]);
      expect(players).toEqual([
        expect.objectContaining({
          userId: host.id,
          role: 'HOST',
          connected: false,
        }),
      ]);
      expect(spectators).toEqual([]);
      expect(me).toEqual({ role: 'HOST' });
    });

    it('makes a room that plays Aflam next, with no quiz', async () => {
      const res = await create(host, {
        settings: { nextModeId: 'aflam', nextTargetScore: 7 },
      });
      expect(res.status).toBe(201);
      expect(res.body.room.settings).toMatchObject({
        nextModeId: 'aflam',
        nextTargetScore: 7,
      });
      expect(res.body.room.settings.nextQuizId).toBeUndefined();
    });

    it('keeps the lobby preview keys in settings', async () => {
      const res = await create(host, {
        settings: { nextQuizId: mcq1.id, nextModeId: 'party' },
      });
      expect(res.status).toBe(201);
      expect(res.body.room.settings).toMatchObject({
        nextQuizId: mcq1.id,
        nextModeId: 'party',
      });
      expect(
        t.app
          .get(JsonSchemaService)
          .validate('room-settings', res.body.room.settings),
      ).toEqual([]);
    });

    it('takes the language from settings.lang over lang', async () => {
      const res = await create(host, { lang: 'ar', settings: { lang: 'en' } });
      expect(res.body.room.lang).toBe('en');
      expect(res.body.room.settings.lang).toBe('en');
    });

    it('public rooms are audio-only', async () => {
      const res = await create(host, {
        visibility: 'PUBLIC',
        settings: { videoEnabled: true },
      });
      expect(res.status).toBe(201);
      expect(res.body.room.visibility).toBe('PUBLIC');
      expect(res.body.room.settings.videoEnabled).toBe(false);
    });

    it('401 without a token', async () => {
      expect((await client(t).post('/rooms', {})).status).toBe(401);
    });

    it('400 VALIDATION for an unknown field', async () => {
      const res = await create(host, { colour: 'red' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it('400 VALIDATION for a bad visibility or language', async () => {
      expect((await create(host, { visibility: 'SECRET' })).body.code).toBe(
        'VALIDATION',
      );
      expect((await create(host, { lang: 'fr' })).body.code).toBe('VALIDATION');
    });

    it('keeps the level preview and validates it', async () => {
      const res = await create(host, {
        settings: { nextDifficulty: 'RANDOM' },
      });
      expect(res.status).toBe(201);
      expect(res.body.room.settings.nextDifficulty).toBe('RANDOM');
      expect(
        t.app
          .get(JsonSchemaService)
          .validate('room-settings', res.body.room.settings),
      ).toEqual([]);
      const bad = await create(host, {
        settings: { nextDifficulty: 'EXPERT' },
      });
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('INVALID_ROOM_SETTINGS');
    });

    it('400 INVALID_ROOM_SETTINGS for settings outside the schema', async () => {
      for (const settings of [
        { maxPlayers: 1 },
        { maxPlayers: 99 },
        { unknownKey: true },
        { hostVoice: 'not-a-voice' },
      ]) {
        const res = await create(host, { settings });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_ROOM_SETTINGS');
        expect(res.body.errors.length).toBeGreaterThan(0);
      }
    });

    it('400 ROOM_SIZE_PLAN above the free plan limit', async () => {
      const res = await create(host, { settings: { maxPlayers: 12 } });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('ROOM_SIZE_PLAN');
      expect(res.body.params).toEqual({ max: 8 });
    });

    describe('flags', () => {
      it('rooms off → 403 ROOMS_OFF', async () => {
        const restore = await setFlags(t, admin, { rooms: false });
        try {
          const res = await create(host);
          expect(res.status).toBe(403);
          expect(res.body.code).toBe('ROOMS_OFF');
        } finally {
          await restore();
        }
      });

      it('public_rooms off → 403 PUBLIC_ROOMS_OFF, private still works', async () => {
        const restore = await setFlags(t, admin, { public_rooms: false });
        try {
          const res = await create(host, { visibility: 'PUBLIC' });
          expect(res.status).toBe(403);
          expect(res.body.code).toBe('PUBLIC_ROOMS_OFF');
          expect((await create(host)).status).toBe(201);
        } finally {
          await restore();
        }
      });

      it('video_rooms off → rooms are created audio-only', async () => {
        const restore = await setFlags(t, admin, { video_rooms: false });
        try {
          const res = await create(host, { settings: { videoEnabled: true } });
          expect(res.status).toBe(201);
          expect(res.body.room.settings.videoEnabled).toBe(false);
        } finally {
          await restore();
        }
      });
    });
  });

  describe('GET /rooms/mine', () => {
    it('lists open rooms I am in with my role, newest activity first', async () => {
      const me = await signUp(t);
      const a = (await create(me, { title: 'A' })).body.room;
      const b = (await create(me, { title: 'B' })).body.room;
      const closed = (await create(me, { title: 'C' })).body.room;
      await client(t, me).post(`/rooms/${closed.id}/close`);
      const res = await client(t, me).get('/rooms/mine');
      expect(res.status).toBe(200);
      expect(res.body.map((r: any) => r.id).sort()).toEqual(
        [a.id, b.id].sort(),
      );
      expect(res.body[0]).toMatchObject({
        code: expect.any(String),
        status: 'OPEN',
        visibility: 'PRIVATE',
        hostUserId: me.id,
        members: 1,
        myRole: 'HOST',
      });
      expect(res.body[0]._count).toBeDefined();
    });

    it('401 without a token', async () => {
      expect((await client(t).get('/rooms/mine')).status).toBe(401);
    });
  });

  describe('GET /rooms/public', () => {
    it('lists public rooms anonymously, filtered by lang, with a cursor', async () => {
      const pub = (
        await create(host, {
          visibility: 'PUBLIC',
          title: 'Open lobby',
          settings: { lang: 'en' },
        })
      ).body.room;
      const priv = (await create(host, { settings: { lang: 'en' } })).body.room;
      const res = await client(t).get('/rooms/public?lang=en');
      expect(res.status).toBe(200);
      expect(res.body.items[0]).toMatchObject({
        id: pub.id,
        title: 'Open lobby',
        lang: 'en',
        status: 'OPEN',
        members: 1,
        host: expect.objectContaining({ id: host.id }),
      });
      expect(
        t.app
          .get(JsonSchemaService)
          .validate('room-settings', res.body.items[0].settings),
      ).toEqual([]);
      const ids = res.body.items.map((r: any) => r.id);
      expect(ids).not.toContain(priv.id);
      expect(res.body.items.every((r: any) => r.lang === 'en')).toBe(true);
      expect(res.body).toHaveProperty('nextCursor');

      const arabic = await client(t).get('/rooms/public?lang=ar-EG');
      expect(arabic.body.items.map((r: any) => r.id)).not.toContain(pub.id);

      const after = await client(t).get(
        `/rooms/public?lang=en&cursor=${pub.id}`,
      );
      expect(after.status).toBe(200);
      expect(after.body.items.map((r: any) => r.id)).not.toContain(pub.id);

      await client(t, host).post(`/rooms/${pub.id}/close`);
      const gone = await client(t).get('/rooms/public?lang=en');
      expect(gone.body.items.map((r: any) => r.id)).not.toContain(pub.id);
    });
  });

  describe('GET /rooms/code/{code}', () => {
    it('resolves a code (any case) to the room state without auth', async () => {
      const room = (await create(host, { title: 'Deep link' })).body.room;
      const res = await client(t).get(`/rooms/code/${room.code.toLowerCase()}`);
      expect(res.status).toBe(200);
      expect(res.body.room).toMatchObject({ id: room.id, title: 'Deep link' });
      expect(res.body.players).toHaveLength(1);
      expect(res.body.me).toBeUndefined();
    });

    it('404 ROOM_NOT_FOUND for an unknown or closed room', async () => {
      const unknown = await client(t).get('/rooms/code/ZZZZZZ');
      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe('ROOM_NOT_FOUND');
      const room = (await create(host)).body.room;
      await client(t, host).post(`/rooms/${room.id}/close`);
      const closed = await client(t).get(`/rooms/code/${room.code}`);
      expect(closed.status).toBe(404);
      expect(closed.body.code).toBe('ROOM_NOT_FOUND');
    });

    it('still finds a room made before codes were digits', async () => {
      const room = (await create(host, { title: 'Old code' })).body.room;
      // A letter code as rooms had them, new on every run (the database outlives one).
      const old = `X${randomUUID().replace(/-/g, '').slice(0, 5).toUpperCase()}`;
      await t.prisma.room.update({
        where: { id: room.id },
        data: { code: old },
      });
      const res = await client(t).get(`/rooms/code/${old.toLowerCase()}`);
      expect(res.status).toBe(200);
      expect(res.body.room).toMatchObject({ id: room.id, code: old });
    });
  });

  describe('GET /rooms/{id}', () => {
    it('returns the state with my role; a non-member sees it without one', async () => {
      const room = (await create(host)).body.room;
      const mine = await client(t, host).get(`/rooms/${room.id}`);
      expect(mine.status).toBe(200);
      expect(mine.body.room.id).toBe(room.id);
      expect(mine.body.me).toEqual({ role: 'HOST' });
      const theirs = await client(t, other).get(`/rooms/${room.id}`);
      expect(theirs.status).toBe(200);
      expect(theirs.body.me).toBeUndefined();
    });

    it('reflects socket membership and connection', async () => {
      const r = await openRoom(t, host, [other]);
      sockets.push(...r.clients);
      const res = await client(t, host).get(`/rooms/${r.roomId}`);
      expect(
        res.body.players.map((p: any) => [p.userId, p.role, p.connected]),
      ).toEqual([
        [host.id, 'HOST', true],
        [other.id, 'PLAYER', true],
      ]);
      closeAll(...r.clients);
    });

    it('401 without a token, 404 for an unknown id', async () => {
      const room = (await create(host)).body.room;
      expect((await client(t).get(`/rooms/${room.id}`)).status).toBe(401);
      const res = await client(t, host).get(`/rooms/${randomUUID()}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('ROOM_NOT_FOUND');
    });
  });

  describe('POST /rooms/{id}/invites and GET /invites/{code}', () => {
    it('creates a WhatsApp-ready invite that resolves and lets a stranger in', async () => {
      const room = (await create(host, { title: 'Invite me' })).body.room;
      const res = await client(t, host).post(`/rooms/${room.id}/invites`, {});
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        code: expect.stringMatching(/^[A-Z0-9]{8}$/),
        delivery: null,
      });
      expect(res.body.link).toContain(`/r/${room.code}?i=${res.body.code}`);
      expect(res.body.whatsapp.startsWith('https://wa.me/?text=')).toBe(true);
      expect(decodeURIComponent(res.body.whatsapp)).toContain('Invite me');
      expect(new Date(res.body.expiresAt).getTime()).toBeGreaterThan(
        Date.now() + 23 * 3600 * 1000,
      );

      const resolved = await client(t).get(
        `/invites/${res.body.code.toLowerCase()}`,
      );
      expect(resolved.status).toBe(200);
      expect(resolved.body).toMatchObject({
        kind: 'ROOM',
        room: { id: room.id, code: room.code, title: 'Invite me' },
        fromUser: { id: host.id },
      });
      expect(resolved.body.room.host.id).toBe(host.id);

      const stranger = await signUp(t);
      const s = await connect(t, stranger.accessToken);
      sockets.push(s);
      const denied = await s.emit('room:join', { roomId: room.id });
      expect(denied.error.code).toBe('ROOM_PRIVATE');
      const joined = await s.emit('room:join', {
        roomId: room.id,
        inviteCode: res.body.code,
      });
      expect(joined.ok).toBe(true);
      expect(joined.snapshot.me.role).toBe('PLAYER');
      s.close();
    });

    it('delivers a targeted invite over the socket when online, push when not', async () => {
      const [h, online, offline] = await Promise.all([
        signUp(t),
        signUp(t),
        signUp(t),
      ]);
      const r = await openRoom(t, h, [], { settings: { maxPlayers: 2 } });
      const target = await connect(t, online.accessToken);
      sockets.push(...r.clients, target);
      const off = await client(t, h).post(`/rooms/${r.roomId}/invites`, {
        toUserId: offline.id,
      });
      expect(off.status).toBe(201);
      expect(['skipped', 'push']).toContain(off.body.delivery);
      const on = await client(t, h).post(`/rooms/${r.roomId}/invites`, {
        toUserId: online.id,
      });
      expect(on.body.delivery).toBe('socket');
      const ev = await target.waitFor(
        'social:invite',
        (p) => p.invite?.code === on.body.code,
      );
      expect(ev.invite).toMatchObject({
        roomId: r.roomId,
        roomCode: r.code,
        fromUser: { id: h.id },
      });
      closeAll(target, ...r.clients);
    });

    it('403 JOIN_ROOM_FIRST for a non-member, 401 without a token', async () => {
      const room = (await create(host)).body.room;
      const res = await client(t, other).post(`/rooms/${room.id}/invites`, {});
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('JOIN_ROOM_FIRST');
      expect(
        (await client(t).post(`/rooms/${room.id}/invites`, {})).status,
      ).toBe(401);
    });

    it('400 VALIDATION for an unknown field or a non-string toUserId', async () => {
      const room = (await create(host)).body.room;
      for (const bad of [{ nope: 1 }, { toUserId: 42 }, { toUserId: [] }]) {
        const res = await client(t, host).post(
          `/rooms/${room.id}/invites`,
          bad,
        );
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION');
      }
      expect(await t.prisma.invite.count({ where: { roomId: room.id } })).toBe(
        0,
      );
    });

    it('GET /invites/{code}: 404 INVITE_EXPIRED for unknown or expired codes', async () => {
      const unknown = await client(t).get('/invites/NOPE1234');
      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe('INVITE_EXPIRED');
      const room = (await create(host)).body.room;
      const inv = await client(t, host).post(`/rooms/${room.id}/invites`, {});
      await t.prisma.invite.update({
        where: { code: inv.body.code },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const expired = await client(t).get(`/invites/${inv.body.code}`);
      expect(expired.status).toBe(404);
      expect(expired.body.code).toBe('INVITE_EXPIRED');
    });
  });

  describe('POST /rooms/{id}/start and GET /matches/{id}', () => {
    it('400 NO_PLAYERS while nobody is connected', async () => {
      const room = (await create(host)).body.room;
      const res = await client(t, host).post(`/rooms/${room.id}/start`, {
        quizId: mcq1.id,
        modeId: 'classic',
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('NO_PLAYERS');
    });

    it('starts a match over REST; the snapshot follows it', async () => {
      const [h, p] = await Promise.all([signUp(t), signUp(t)]);
      const r = await openRoom(t, h, [p]);
      sockets.push(...r.clients);
      const res = await client(t, h).post(`/rooms/${r.roomId}/start`, {
        quizId: mcq1.id,
        modeId: 'classic',
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ matchId: expect.any(String) });
      const matchId = res.body.matchId;
      const started = await r.clients[1].waitFor(
        'match:started',
        (e) => e.matchId === matchId,
      );
      expect(started.quiz.id).toBe(mcq1.id);

      const again = await client(t, h).post(`/rooms/${r.roomId}/start`, {
        quizId: mcq1.id,
        modeId: 'classic',
      });
      expect(again.status).toBe(400);
      expect(again.body.code).toBe('MATCH_RUNNING');

      const state = await client(t, h).get(`/rooms/${r.roomId}`);
      expect(state.body.room).toMatchObject({
        status: 'IN_MATCH',
        currentMatchId: matchId,
      });

      const snap = await client(t, p).get(`/matches/${matchId}`);
      expect(snap.status).toBe(200);
      expect(snap.body).toMatchObject({
        matchId,
        kind: 'ROOM',
        quizId: mcq1.id,
        hostUserId: h.id,
        itemCount: 5,
        myAnswer: null,
        teams: null,
        bingo: null,
      });
      expect([
        'STARTING',
        'ROUND_INTRO',
        'QUESTION',
        'LOCKED',
        'REVEAL',
      ]).toContain(snap.body.phase);
      expect(snap.body.players).toHaveLength(2);
      expect(snap.body.standings).toHaveLength(2);
      expect(typeof snap.body.serverNow).toBe('number');
      // Any signed-in user may watch a match snapshot; it carries no answers.
      const outsider = await client(t, other).get(`/matches/${matchId}`);
      expect(outsider.status).toBe(200);
      expect(outsider.body.myAnswer).toBeNull();

      const closed = await client(t, h).post(`/rooms/${r.roomId}/close`);
      expect(closed.status).toBe(201);
      closeAll(...r.clients);
    });

    it('LIVE5 runs five multiple-choice items on the live-5 mode', async () => {
      const [h, p] = await Promise.all([signUp(t), signUp(t)]);
      const r = await openRoom(t, h, [p]);
      sockets.push(...r.clients);
      const res = await client(t, h).post(`/rooms/${r.roomId}/start`, {
        quizId: mcq1.id,
        modeId: 'classic',
        kind: 'LIVE5',
      });
      expect(res.status).toBe(201);
      const snap = await client(t, h).get(`/matches/${res.body.matchId}`);
      expect(snap.body).toMatchObject({ kind: 'LIVE5', itemCount: 5 });
      expect(snap.body.itemTimeMs).toBe(10_000);
      const mode = await t.prisma.mode.findUniqueOrThrow({
        where: { slug: 'live-5' },
      });
      expect(snap.body.modeId).toBe(mode.id);
      await client(t, h).post(`/rooms/${r.roomId}/close`);
      closeAll(...r.clients);
    });

    it('validates the body and the host', async () => {
      const [h, p] = await Promise.all([signUp(t), signUp(t)]);
      const r = await openRoom(t, h, [p]);
      sockets.push(...r.clients);
      const start = (who: Actor, body: object) =>
        client(t, who).post(`/rooms/${r.roomId}/start`, body);
      const ok = { quizId: mcq1.id, modeId: 'classic' };

      const unknownField = await start(h, { ...ok, turbo: true });
      expect(unknownField.status).toBe(400);
      expect(unknownField.body.code).toBe('VALIDATION');
      // Only Aflam starts without a quiz; the engine says so once it knows the mode.
      const missing = await start(h, { modeId: 'classic' });
      expect(missing.status).toBe(400);
      expect(missing.body.code).toBe('BAD_REQUEST');
      expect(missing.body.details).toEqual(['quizId is required']);
      const badKind = await start(h, { ...ok, kind: 'SHOWDOWN' });
      expect(badKind.body.code).toBe('VALIDATION');

      const notHost = await start(p, ok);
      expect(notHost.status).toBe(403);
      expect(notHost.body.code).toBe('NOT_HOST');
      expect(
        (await client(t).post(`/rooms/${r.roomId}/start`, ok)).status,
      ).toBe(401);

      const noQuiz = await start(h, { ...ok, quizId: randomUUID() });
      expect(noQuiz.status).toBe(404);
      expect(noQuiz.body.code).toBe('QUIZ_NOT_FOUND');
      const noMode = await start(h, { ...ok, modeId: 'no-such-mode' });
      expect(noMode.status).toBe(404);
      expect(noMode.body.code).toBe('MODE_NOT_FOUND');
      const wrongMode = await start(h, { ...ok, modeId: 'trivia-bingo' });
      expect(wrongMode.status).toBe(400);
      expect(wrongMode.body.code).toBe('MODE_NOT_APPLICABLE');

      const unknownRoom = await client(t, h).post(
        `/rooms/${randomUUID()}/start`,
        ok,
      );
      expect(unknownRoom.status).toBe(404);
      expect(unknownRoom.body.code).toBe('ROOM_NOT_FOUND');

      const restore = await setFlags(t, admin, { rooms: false });
      try {
        const off = await start(h, ok);
        expect(off.status).toBe(403);
        expect(off.body.code).toBe('ROOMS_OFF');
      } finally {
        await restore();
      }
      closeAll(...r.clients);
    });

    it('GET /matches/{id}: 401 without a token, 404 MATCH_NOT_FOUND', async () => {
      expect((await client(t).get(`/matches/${randomUUID()}`)).status).toBe(
        401,
      );
      const res = await client(t, host).get(`/matches/${randomUUID()}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('MATCH_NOT_FOUND');
    });
  });

  describe('POST /rooms/{id}/close', () => {
    it('host closes the room; members hear room:closed', async () => {
      const [h, p] = await Promise.all([signUp(t), signUp(t)]);
      const r = await openRoom(t, h, [p]);
      sockets.push(...r.clients);
      const notHost = await client(t, p).post(`/rooms/${r.roomId}/close`);
      expect(notHost.status).toBe(403);
      expect(notHost.body.code).toBe('NOT_HOST');
      expect((await client(t).post(`/rooms/${r.roomId}/close`)).status).toBe(
        401,
      );

      const res = await client(t, h).post(`/rooms/${r.roomId}/close`);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ closed: true });
      const ev = await r.clients[1].waitFor('room:closed');
      expect(ev.roomId).toBe(r.roomId);
      const row = await t.prisma.room.findUniqueOrThrow({
        where: { id: r.roomId },
      });
      expect(row.status).toBe('CLOSED');
      expect(row.closedAt).not.toBeNull();

      const twice = await client(t, h).post(`/rooms/${r.roomId}/close`);
      expect(twice.status).toBe(404);
      expect(twice.body.code).toBe('ROOM_NOT_FOUND');
      const rejoin = await r.clients[1].emit('room:join', {
        roomId: r.roomId,
      });
      expect(rejoin.error.code).toBe('ROOM_NOT_FOUND');
      closeAll(...r.clients);
    });

    it('404 for an unknown room', async () => {
      const res = await client(t, host).post(`/rooms/${randomUUID()}/close`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('ROOM_NOT_FOUND');
    });
  });
});
