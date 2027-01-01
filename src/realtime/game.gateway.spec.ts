import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { GameGateway, settingsPatch } from './game.gateway';
import { coded } from '../i18n';
import { makePrisma, makeRealtime, makeRedis } from '../../test/kit/mocks';

const jwt = new JwtService({ secret: 'gateway-spec-secret' });
const access = (sub: string, extra: Record<string, unknown> = {}) =>
  jwt.sign({ sub, typ: 'access', ...extra });

const USERS: Record<string, Record<string, unknown>> = {
  u1: {
    id: 'u1',
    name: 'Mona',
    locale: 'en',
    isBanned: false,
    isEmailVerified: true,
  },
  guest: {
    id: 'guest',
    name: 'Guest',
    locale: 'ar',
    isBanned: false,
    isGuest: true,
    isEmailVerified: true,
  },
  banned: {
    id: 'banned',
    name: 'B',
    locale: 'en',
    isBanned: true,
    banReason: null,
    isEmailVerified: true,
  },
  bannedWhy: {
    id: 'bannedWhy',
    name: 'B',
    locale: 'en',
    isBanned: true,
    banReason: 'abuse in a room',
    isEmailVerified: true,
  },
  mod: {
    id: 'mod',
    name: 'Mod',
    locale: 'en',
    isBanned: false,
    isEmailVerified: true,
  },
  unverified: {
    id: 'unverified',
    name: 'U',
    locale: 'en',
    isBanned: false,
    isGuest: false,
    isEmailVerified: false,
  },
};

type FakeSocket = ReturnType<typeof makeSocket>;

function makeSocket(
  auth?: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  const roomEmit = jest.fn();
  return {
    handshake: { auth, headers },
    data: {} as Record<string, any>,
    recovered: false,
    join: jest.fn().mockResolvedValue(undefined),
    leave: jest.fn().mockResolvedValue(undefined),
    emit: jest.fn(),
    disconnect: jest.fn(),
    to: jest.fn(() => ({ emit: roomEmit })),
    roomEmit,
  };
}

const UNTIL = new Date('2026-12-22T20:30:00Z');

function setup() {
  const prisma = makePrisma();
  prisma.user.findUnique.mockImplementation(({ where }: any) =>
    Promise.resolve(USERS[where.id] ?? null),
  );
  const realtime = makeRealtime();
  const rooms = {
    byCode: jest.fn().mockResolvedValue({ id: 'room-by-code' }),
    join: jest.fn((userId: string, roomId: string) =>
      Promise.resolve({
        room: { id: roomId, currentMatchId: null },
        players: [{ userId, role: 'PLAYER' }],
        spectators: [],
      }),
    ),
    leave: jest.fn().mockResolvedValue({ left: true }),
    updateSettings: jest.fn().mockResolvedValue({ lang: 'en' }),
    react: jest.fn().mockResolvedValue({ sent: true }),
    kick: jest.fn().mockResolvedValue(undefined),
    promote: jest.fn().mockResolvedValue({ role: 'PLAYER' }),
    currentMatchId: jest.fn().mockResolvedValue(null),
    markConnected: jest.fn().mockResolvedValue(undefined),
    onMemberGoneDuringRematch: jest.fn().mockResolvedValue(null),
    setTeam: jest.fn().mockResolvedValue({ u1: 0 }),
    arrangeTeams: jest.fn().mockResolvedValue({ teams: {}, teamInfo: [] }),
    editTeam: jest.fn().mockResolvedValue({ teams: { u1: 0 }, teamInfo: [] }),
  };
  const aflam = {
    suggest: jest.fn().mockResolvedValue({
      status: 'ok',
      titles: [{ id: 'af001', title: 'اللمبي', kind: 'film', origin: 'arab' }],
      reshufflesLeft: 2,
    }),
    pick: jest.fn().mockResolvedValue({ status: 'picked' }),
    guess: jest.fn().mockResolvedValue({ status: 'wrong' }),
    correct: jest.fn().mockResolvedValue({ status: 'ok' }),
    pass: jest.fn().mockResolvedValue({ status: 'ok' }),
    override: jest.fn().mockResolvedValue({ status: 'ok', scores: [1, 0] }),
  };
  const teamPlay = {
    suggest: jest.fn().mockResolvedValue({ status: 'accepted' }),
  };
  const engine = {
    aflam,
    teamPlay,
    start: jest.fn().mockResolvedValue({ matchId: 'm1' }),
    answer: jest.fn().mockResolvedValue({ status: 'accepted', serverMs: 10 }),
    buzz: jest.fn().mockResolvedValue({ status: 'won' }),
    wager: jest.fn().mockResolvedValue({ ok: true, wager: 50 }),
    snapshot: jest.fn().mockResolvedValue({ matchId: 'm1', phase: 'QUESTION' }),
    mediaReady: jest.fn().mockResolvedValue(undefined),
    addParticipant: jest.fn().mockResolvedValue(undefined),
    onDisconnect: jest.fn().mockResolvedValue(undefined),
    onReconnect: jest.fn().mockResolvedValue(undefined),
    setRole: jest.fn().mockResolvedValue(undefined),
    next: jest.fn().mockResolvedValue({ phase: 'LOCKED' }),
    end: jest.fn().mockResolvedValue({ phase: 'ABORTED' }),
    override: jest.fn().mockResolvedValue({ points: 3, score: 9 }),
    vote: jest.fn().mockResolvedValue({ ok: true }),
    focus: jest.fn().mockResolvedValue({ leftApp: true, forfeited: true }),
    setHost: jest.fn().mockResolvedValue(undefined),
  };
  const redis = makeRedis();
  const showdown = {
    enqueue: jest.fn().mockResolvedValue({ queued: true }),
    cancel: jest.fn().mockResolvedValue({ cancelled: true }),
  };
  const push = {
    notifyMatchStarting: jest.fn().mockResolvedValue(undefined),
  };
  const moderation = {
    isSuperAdmin: jest.fn((id: string) => Promise.resolve(id === 'mod')),
    watch: jest.fn((_by: string, roomId: string) =>
      Promise.resolve({
        room: { room: { id: roomId }, me: { role: 'OBSERVER' } },
        match: null,
        until: UNTIL,
      }),
    ),
    watchCallToken: jest
      .fn()
      .mockResolvedValue({ url: 'ws://lk', token: 't', identity: 'watch-x' }),
  };
  const gw = new GameGateway(
    jwt,
    prisma as any,
    realtime as any,
    rooms as any,
    engine as any,
    showdown as any,
    redis as any,
    push as any,
    moderation as any,
  );
  const serverEmit = jest.fn();
  const peer = { leave: jest.fn() };
  const server = {
    to: jest.fn(() => ({ emit: serverEmit })),
    in: jest.fn(() => ({ fetchSockets: jest.fn().mockResolvedValue([peer]) })),
    emit: jest.fn(),
    disconnectSockets: jest.fn(),
    sockets: new Map([['s1', {}]]),
  };
  gw.server = server as any;
  return {
    gw,
    prisma,
    realtime,
    rooms,
    engine,
    showdown,
    redis,
    server,
    serverEmit,
    peer,
    push,
    moderation,
  };
}

const sockets: FakeSocket[] = [];
async function connect(
  k: ReturnType<typeof setup>,
  userId = 'u1',
  patch: Partial<FakeSocket> = {},
) {
  const s = Object.assign(makeSocket({ token: access(userId) }), patch);
  sockets.push(s);
  await k.gw.handleConnection(s as any);
  return s;
}

afterEach(() => {
  for (const s of sockets.splice(0))
    if (s.data.heartbeat) clearInterval(s.data.heartbeat);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const errCode = (ack: any) => (ack.ok ? null : ack.error.code);

describe('GameGateway handshake', () => {
  async function rejected(
    s: FakeSocket,
    reason: string | RegExp,
    prepare?: (k: ReturnType<typeof setup>) => void,
  ) {
    const k = setup();
    prepare?.(k);
    sockets.push(s);
    await k.gw.handleConnection(s as any);
    expect(s.disconnect).toHaveBeenCalledWith(true);
    expect(s.emit).toHaveBeenCalledTimes(1);
    const [event, body] = s.emit.mock.calls[0];
    expect(event).toBe('error');
    expect(body.code).toBe('UNAUTHORIZED');
    expect(body.reason).toMatch(reason);
    expect(s.data.userId).toBeUndefined();
    expect(k.realtime.setPresence).not.toHaveBeenCalled();
  }

  it('rejects a missing token', () => rejected(makeSocket(), 'missing token'));

  it('rejects an empty auth object', () =>
    rejected(makeSocket({}), 'missing token'));

  it('rejects a token signed with another key', () =>
    rejected(
      makeSocket({
        token: new JwtService({ secret: 'other' }).sign({ sub: 'u1' }),
      }),
      /invalid signature/,
    ));

  it('rejects an expired token', () =>
    rejected(
      makeSocket({
        token: access('u1', { exp: Math.floor(Date.now() / 1000) - 10 }),
      }),
      /expired/,
    ));

  it('rejects a refresh token', () =>
    rejected(
      makeSocket({ token: access('u1', { typ: 'refresh' }) }),
      'refresh token',
    ));

  it('rejects an unknown user', () =>
    rejected(makeSocket({ token: access('ghost') }), 'user unavailable'));

  it.each([
    ['banned', 'ACCOUNT_SUSPENDED', null],
    ['bannedWhy', 'ACCOUNT_SUSPENDED_REASON', 'abuse in a room'],
  ])(
    'tells %s it is banned, even when the ban signed it out',
    async (id, code, banReason) => {
      const k = setup();
      await k.redis.client.set(
        `auth:revoked:${id}`,
        String(Date.now() + 60_000),
      );
      const s = makeSocket({ token: access(id) });
      sockets.push(s);
      await k.gw.handleConnection(s as any);
      expect(s.disconnect).toHaveBeenCalledWith(true);
      expect(s.emit).toHaveBeenCalledTimes(1);
      expect(s.emit).toHaveBeenCalledWith('error', {
        code,
        message: expect.any(String),
        reason: 'banned',
        banReason,
      });
      expect(s.data.userId).toBeUndefined();
      expect(k.realtime.setPresence).not.toHaveBeenCalled();
    },
  );

  it('rejects an access token issued before logout-everywhere', () =>
    rejected(
      makeSocket({ token: access('u1', { iat: 1_000 }) }),
      'session signed out',
      (k) => void k.redis.client.set('auth:revoked:u1', String(2_000_000)),
    ));

  it('accepts a token issued after logout-everywhere', async () => {
    const k = setup();
    await k.redis.client.set('auth:revoked:u1', String(Date.now() - 60_000));
    const s = makeSocket({ token: access('u1') });
    sockets.push(s);
    await k.gw.handleConnection(s as any);
    expect(s.disconnect).not.toHaveBeenCalled();
  });

  it('rejects an email user who has not verified (same rule as the HTTP JwtStrategy)', () =>
    rejected(
      makeSocket({ token: access('unverified') }),
      'email not verified',
    ));

  it('localizes the error from Accept-Language', async () => {
    const k = setup();
    const s = makeSocket(undefined, { 'accept-language': 'ar' });
    await k.gw.handleConnection(s as any);
    const en = makeSocket(undefined, { 'accept-language': 'en' });
    await k.gw.handleConnection(en as any);
    expect(s.emit.mock.calls[0][1].message).not.toBe(
      en.emit.mock.calls[0][1].message,
    );
  });

  it('accepts a verified user with the token in auth and says hello', async () => {
    const k = setup();
    const s = await connect(k, 'u1');
    expect(s.disconnect).not.toHaveBeenCalled();
    expect(s.data).toMatchObject({
      userId: 'u1',
      name: 'Mona',
      locale: 'en',
      rtt: 0,
      bucket: { tokens: 20 },
      answerBucket: { tokens: 5 },
    });
    expect(s.join).toHaveBeenCalledWith('user:u1');
    expect(k.realtime.setPresence).toHaveBeenCalledWith('u1', {
      status: 'online',
    });
    expect(s.emit).toHaveBeenCalledWith('hello', {
      userId: 'u1',
      serverNow: expect.any(Number),
      recovered: false,
    });
    expect(k.prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'u1' },
        select: expect.objectContaining({
          isBanned: true,
          isEmailVerified: true,
        }),
      }),
    );
  });

  it('accepts a guest', async () => {
    const k = setup();
    const s = await connect(k, 'guest');
    expect(s.data.userId).toBe('guest');
    expect(s.data.locale).toBe('ar');
  });

  it('accepts a Bearer token from the Authorization header', async () => {
    const k = setup();
    const s = makeSocket(undefined, {
      authorization: `Bearer ${access('u1')}`,
    });
    sockets.push(s);
    await k.gw.handleConnection(s as any);
    expect(s.data.userId).toBe('u1');
  });

  it('refreshes presence on a heartbeat', async () => {
    jest.useFakeTimers();
    const k = setup();
    await connect(k, 'u1');
    jest.advanceTimersByTime(25_000);
    expect(k.realtime.touchPresence).toHaveBeenCalledWith('u1');
  });

  it('a recovered socket in a room rejoins the running match', async () => {
    const k = setup();
    k.rooms.currentMatchId.mockResolvedValue('m1');
    const s = makeSocket({ token: access('u1') });
    s.recovered = true;
    s.data.roomId = 'room-1';
    sockets.push(s);
    await k.gw.handleConnection(s as any);
    expect(k.rooms.markConnected).toHaveBeenCalledWith('room-1', 'u1', true);
    expect(k.engine.onReconnect).toHaveBeenCalledWith('m1', 'u1');
    expect(s.emit).toHaveBeenCalledWith(
      'hello',
      expect.objectContaining({ recovered: true }),
    );
  });
});

describe('GameGateway disconnect, init and shutdown', () => {
  it('cleans up room presence, the match, showdown and presence', async () => {
    const k = setup();
    k.rooms.currentMatchId.mockResolvedValue('m1');
    const s = await connect(k, 'u1');
    s.data.roomId = 'room-1';
    await k.gw.handleDisconnect(s as any);
    expect(k.rooms.markConnected).toHaveBeenCalledWith('room-1', 'u1', false);
    expect(k.server.to).toHaveBeenCalledWith('room:room-1');
    expect(k.serverEmit).toHaveBeenCalledWith('room:presence', {
      userId: 'u1',
      connected: false,
      serverNow: expect.any(Number),
    });
    expect(k.engine.onDisconnect).toHaveBeenCalledWith('m1', 'u1');
    expect(k.showdown.cancel).toHaveBeenCalledWith('u1');
    expect(k.realtime.clearPresence).toHaveBeenCalledWith('u1');
  });

  it('checks a rematch countdown when no match is running', async () => {
    const k = setup();
    const s = await connect(k, 'u1');
    s.data.roomId = 'room-1';
    await k.gw.handleDisconnect(s as any);
    expect(k.engine.onDisconnect).not.toHaveBeenCalled();
    expect(k.rooms.onMemberGoneDuringRematch).toHaveBeenCalledWith(
      'room-1',
      'u1',
    );
  });

  it('does nothing for a socket that never authenticated', async () => {
    const k = setup();
    await k.gw.handleDisconnect(makeSocket() as any);
    expect(k.showdown.cancel).not.toHaveBeenCalled();
    expect(k.realtime.clearPresence).not.toHaveBeenCalled();
  });

  it('afterInit attaches the server and samples the socket count', () => {
    jest.useFakeTimers();
    const k = setup();
    const rt = k.realtime as any;
    k.gw.afterInit(k.server as any);
    expect(k.realtime.attach).toHaveBeenCalledWith(k.server);
    jest.advanceTimersByTime(10_000);
    expect(rt.lastSocketCount).toBe(1);
  });

  it('tells clients to reconnect elsewhere and disconnects them on shutdown', async () => {
    const k = setup();
    const prev = process.env.SHUTDOWN_GRACE_MS;
    process.env.SHUTDOWN_GRACE_MS = '0';
    try {
      await k.gw.beforeApplicationShutdown();
    } finally {
      process.env.SHUTDOWN_GRACE_MS = prev;
    }
    expect(k.server.emit).toHaveBeenCalledWith('server:restart', {
      inSeconds: 5,
      serverNow: expect.any(Number),
    });
    expect(k.server.disconnectSockets).toHaveBeenCalledWith(true);
  });
});

describe('GameGateway rate limits', () => {
  it('refuses handlers on an unauthenticated socket', async () => {
    const k = setup();
    const s = makeSocket();
    expect(
      errCode(k.gw.mediaState(s as any, { roomId: 'r', mic: true, cam: true })),
    ).toBe('UNAUTHORIZED');
    expect(errCode(await k.gw.answer(s as any, {} as any))).toBe(
      'UNAUTHORIZED',
    );
  });

  it('allows a burst of 20 events, then refills at 20 per second', async () => {
    const now = 1_700_000_000_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    const k = setup();
    const s = await connect(k);
    const body = { roomId: 'r', mic: false, cam: false };
    for (let i = 0; i < 20; i++)
      expect(k.gw.mediaState(s as any, body).ok).toBe(true);
    expect(errCode(k.gw.mediaState(s as any, body))).toBe('RATE_LIMITED');
    clock.mockReturnValue(now + 100);
    expect(k.gw.mediaState(s as any, body).ok).toBe(true);
    expect(k.gw.mediaState(s as any, body).ok).toBe(true);
    expect(errCode(k.gw.mediaState(s as any, body))).toBe('RATE_LIMITED');
    clock.mockReturnValue(now + 60_000);
    for (let i = 0; i < 20; i++)
      expect(k.gw.mediaState(s as any, body).ok).toBe(true);
    expect(errCode(k.gw.mediaState(s as any, body))).toBe('RATE_LIMITED');
  });

  it('answers and buzzes share a tighter bucket of 5 per second', async () => {
    const now = 1_700_000_000_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    const k = setup();
    const s = await connect(k);
    const dto = {
      matchId: 'm1',
      itemIdx: 0,
      seq: 1,
      answerId: 'a',
      payload: { optionId: 'x' },
    };
    for (let i = 0; i < 3; i++)
      expect((await k.gw.answer(s as any, dto)).ok).toBe(true);
    for (let i = 0; i < 2; i++)
      expect(
        (await k.gw.buzz(s as any, { matchId: 'm1', itemIdx: 0 })).ok,
      ).toBe(true);
    expect(errCode(await k.gw.answer(s as any, dto))).toBe('RATE_LIMITED');
    expect(
      errCode(await k.gw.buzz(s as any, { matchId: 'm1', itemIdx: 0 })),
    ).toBe('RATE_LIMITED');
    expect(
      k.gw.mediaState(s as any, { roomId: 'r', mic: false, cam: false }).ok,
    ).toBe(true);
    clock.mockReturnValue(now + 200);
    expect((await k.gw.answer(s as any, dto)).ok).toBe(true);
    expect(k.engine.answer).toHaveBeenCalledTimes(4);
  });
});

describe('GameGateway room:react', () => {
  it('throws at a player or at the room the socket is in', async () => {
    const k = setup();
    const s = await connect(k);
    s.data.roomId = 'room-1';
    expect(
      await k.gw.react(s as any, { kind: 'tomato', toUserId: 'u2' }),
    ).toEqual({ ok: true, sent: true });
    expect(k.rooms.react).toHaveBeenLastCalledWith(
      'u1',
      'room-1',
      'tomato',
      'u2',
    );
    await k.gw.react(s as any, { roomId: 'room-1', kind: 'heart' });
    expect(k.rooms.react).toHaveBeenLastCalledWith(
      'u1',
      'room-1',
      'heart',
      null,
    );
  });

  it('refuses an unknown kind, no room, and throwing at yourself', async () => {
    const k = setup();
    const s = await connect(k);
    for (const body of [
      { roomId: 'r', kind: 'brick' },
      { kind: 'heart' },
      { roomId: 'r', kind: 'heart', toUserId: 'u1' },
      { roomId: 'r', kind: 'heart', toUserId: 7 },
    ])
      expect(errCode(await k.gw.react(s as any, body as any))).toBe(
        'BAD_REQUEST',
      );
    expect(k.rooms.react).not.toHaveBeenCalled();
  });

  it('allows six at once, then two a second', async () => {
    const now = 1_700_000_000_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    const k = setup();
    const s = await connect(k);
    const body = { roomId: 'r', kind: 'laugh' };
    for (let i = 0; i < 6; i++)
      expect((await k.gw.react(s as any, body)).ok).toBe(true);
    expect(errCode(await k.gw.react(s as any, body))).toBe('RATE_LIMITED');
    clock.mockReturnValue(now + 500);
    expect((await k.gw.react(s as any, body)).ok).toBe(true);
    expect(errCode(await k.gw.react(s as any, body))).toBe('RATE_LIMITED');
  });
});

describe('GameGateway room:ping', () => {
  it.each([
    [120, 120],
    [-50, 0],
    [400, 400],
    [9000, 400],
  ])('clamps rtt %d to %d and uses it for answers', async (rtt, stored) => {
    const k = setup();
    const s = await connect(k);
    const ack = k.gw.ping(s as any, { t: 42, rtt });
    expect(ack).toEqual({ ok: true, t: 42, serverNow: expect.any(Number) });
    expect(s.data.rtt).toBe(stored);
    await k.gw.answer(s as any, {
      matchId: 'm1',
      itemIdx: 0,
      seq: 1,
      answerId: 'a',
      payload: { optionId: 'x' },
    });
    expect(k.engine.answer.mock.calls[0][3]).toBe(stored);
  });

  it('match:ping answers like room:ping', async () => {
    const k = setup();
    const s = await connect(k);
    expect(k.gw.matchPing(s as any, { t: 7, rtt: 90 })).toEqual({
      ok: true,
      t: 7,
      serverNow: expect.any(Number),
    });
    expect(s.data.rtt).toBe(90);
  });

  it('ignores a non-numeric rtt and a missing body', async () => {
    const k = setup();
    const s = await connect(k);
    s.data.rtt = 80;
    expect(k.gw.ping(s as any, { rtt: '300' as any })).toMatchObject({
      ok: true,
      t: null,
    });
    expect(k.gw.ping(s as any, undefined as any)).toMatchObject({
      ok: true,
      t: null,
    });
    expect(s.data.rtt).toBe(80);
  });
});

describe('GameGateway room handlers', () => {
  it('room:join needs a roomId or code', async () => {
    const k = setup();
    const s = await connect(k);
    for (const body of [{}, undefined]) {
      const ack: any = await k.gw.join(s as any, body as any);
      expect(errCode(ack)).toBe('BAD_REQUEST');
      expect(ack.error.details).toEqual(['roomId or code required']);
    }
    expect(k.rooms.join).not.toHaveBeenCalled();
  });

  it('room:join by id joins the socket room and announces the player', async () => {
    const k = setup();
    const s = await connect(k);
    const ack: any = await k.gw.join(s as any, { roomId: 'room-1' });
    expect(ack).toMatchObject({
      ok: true,
      match: null,
      snapshot: { room: { id: 'room-1' } },
    });
    expect(k.rooms.join).toHaveBeenCalledWith('u1', 'room-1', undefined);
    expect(s.join).toHaveBeenCalledWith('room:room-1');
    expect(s.data.roomId).toBe('room-1');
    expect(s.to).toHaveBeenCalledWith('room:room-1');
    expect(s.roomEmit).toHaveBeenCalledWith('room:player_joined', {
      player: { userId: 'u1', role: 'PLAYER' },
      serverNow: expect.any(Number),
    });
    expect(k.realtime.setPresence).toHaveBeenLastCalledWith('u1', {
      status: 'in_room',
      roomId: 'room-1',
    });
  });

  it('room:join by code resolves the room and passes the code as the invite', async () => {
    const k = setup();
    const s = await connect(k);
    await k.gw.join(s as any, { code: 'ABC123' });
    expect(k.rooms.byCode).toHaveBeenCalledWith('ABC123');
    expect(k.rooms.join).toHaveBeenCalledWith('u1', 'room-by-code', 'ABC123');
  });

  it('room:join into a running match adds the participant and returns a snapshot', async () => {
    const k = setup();
    k.rooms.join.mockResolvedValue({
      room: { id: 'room-1', currentMatchId: 'm1' },
      players: [],
      spectators: [{ userId: 'u1', role: 'SPECTATOR' }],
    } as any);
    const s = await connect(k);
    const ack: any = await k.gw.join(s as any, {
      roomId: 'room-1',
      inviteCode: 'INV',
    });
    expect(k.rooms.join).toHaveBeenCalledWith('u1', 'room-1', 'INV');
    expect(k.engine.addParticipant).toHaveBeenCalledWith('m1', 'u1', false);
    expect(k.engine.snapshot).toHaveBeenCalledWith('m1', 'u1');
    expect(ack.match).toEqual({ matchId: 'm1', phase: 'QUESTION' });
  });

  it('room:join into another room leaves the previous one first', async () => {
    const k = setup();
    const s = await connect(k);
    await k.gw.join(s as any, { roomId: 'room-1' });
    await k.gw.join(s as any, { roomId: 'room-2' });
    expect(k.rooms.leave).toHaveBeenCalledWith('u1', 'room-1');
    expect(s.leave).toHaveBeenCalledWith('room:room-1');
    expect(s.data.roomId).toBe('room-2');
  });

  it('room:join maps service errors to a coded ack', async () => {
    const k = setup();
    k.rooms.join.mockRejectedValue(
      new NotFoundException(coded('ROOM_NOT_FOUND')),
    );
    const s = await connect(k);
    expect(errCode(await k.gw.join(s as any, { roomId: 'nope' }))).toBe(
      'ROOM_NOT_FOUND',
    );
    k.rooms.join.mockRejectedValue(new Error('db down'));
    expect(errCode(await k.gw.join(s as any, { roomId: 'nope' }))).toBe(
      'ERROR',
    );
  });

  it('room:leave without a room is a no-op ack', async () => {
    const k = setup();
    const s = await connect(k);
    expect(await k.gw.leave(s as any, undefined as any)).toEqual({ ok: true });
    expect(k.rooms.leave).not.toHaveBeenCalled();
  });

  it('room:leave releases the match seat and tells the room', async () => {
    const k = setup();
    k.rooms.currentMatchId.mockResolvedValue('m1');
    const s = await connect(k);
    s.data.roomId = 'room-1';
    expect(await k.gw.leave(s as any, {} as any)).toEqual({ ok: true });
    expect(k.engine.onDisconnect).toHaveBeenCalledWith('m1', 'u1');
    expect(k.rooms.leave).toHaveBeenCalledWith('u1', 'room-1');
    expect(s.leave).toHaveBeenCalledWith('room:room-1');
    expect(s.data.roomId).toBeUndefined();
    expect(k.serverEmit).toHaveBeenCalledWith('room:player_left', {
      userId: 'u1',
      serverNow: expect.any(Number),
    });
    expect(k.realtime.setPresence).toHaveBeenLastCalledWith('u1', {
      status: 'online',
    });
  });

  it('mod:watch is for super admins only', async () => {
    const k = setup();
    const s = await connect(k);
    expect(errCode(await k.gw.watch(s as any, { roomId: 'r9' }))).toBe(
      'SUPER_ADMIN_REQUIRED',
    );
    expect(errCode(await k.gw.watch(s as any, {} as any))).toBe('BAD_REQUEST');
    expect(s.join).not.toHaveBeenCalledWith('room:r9');
    expect(k.moderation.watch).not.toHaveBeenCalled();
  });

  it('mod:watch hears the room unseen: no member, no presence, no event', async () => {
    const k = setup();
    const s = await connect(k, 'mod');
    k.realtime.setPresence.mockClear();
    const ack: any = await k.gw.watch(s as any, { roomId: 'r9' });
    expect(ack).toEqual({
      ok: true,
      snapshot: { room: { id: 'r9' }, me: { role: 'OBSERVER' } },
      match: null,
      until: UNTIL,
      livekit: { url: 'ws://lk', token: 't', identity: 'watch-x' },
    });
    expect(k.moderation.watch).toHaveBeenCalledWith('mod', 'r9', 'socket');
    expect(s.join).toHaveBeenCalledWith(['room:r9', 'watch:r9']);
    expect(s.data.watching).toBe('r9');
    expect(s.data.roomId).toBeUndefined();
    expect(k.rooms.join).not.toHaveBeenCalled();
    expect(k.rooms.markConnected).not.toHaveBeenCalled();
    expect(k.serverEmit).not.toHaveBeenCalled();
    expect(s.roomEmit).not.toHaveBeenCalled();
    expect(k.realtime.setPresence).not.toHaveBeenCalled();
  });

  it('mod:watch moves between rooms and refuses the room it plays in', async () => {
    const k = setup();
    const s = await connect(k, 'mod');
    await k.gw.watch(s as any, { roomId: 'r1' });
    await k.gw.watch(s as any, { roomId: 'r2' });
    expect(s.leave).toHaveBeenCalledWith('room:r1');
    expect(s.data.watching).toBe('r2');
    s.data.roomId = 'r3';
    expect(errCode(await k.gw.watch(s as any, { roomId: 'r3' }))).toBe(
      'ALREADY_IN_ROOM',
    );
  });

  it('a watcher leaves without a word to the room', async () => {
    const k = setup();
    const s = await connect(k, 'mod');
    await k.gw.watch(s as any, { roomId: 'r9' });
    expect(await k.gw.leave(s as any, { roomId: 'r9' })).toEqual({ ok: true });
    expect(s.leave).toHaveBeenCalledWith('room:r9');
    expect(s.data.watching).toBeUndefined();
    expect(k.rooms.leave).not.toHaveBeenCalled();
    expect(k.engine.onDisconnect).not.toHaveBeenCalled();
    expect(k.serverEmit).not.toHaveBeenCalled();
    expect(await k.gw.unwatch(s as any, {})).toEqual({ ok: true });
  });

  it('joining a room for real ends the watch', async () => {
    const k = setup();
    const s = await connect(k, 'mod');
    await k.gw.watch(s as any, { roomId: 'r9' });
    await k.gw.join(s as any, { roomId: 'r10' });
    expect(s.leave).toHaveBeenCalledWith('room:r9');
    expect(s.data.watching).toBeUndefined();
    expect(s.data.roomId).toBe('r10');
  });

  it("a watcher's media_ready never opens a question", async () => {
    const k = setup();
    const s = await connect(k, 'mod');
    await k.gw.watch(s as any, { roomId: 'r9' });
    expect(
      await k.gw.mediaReady(s as any, { matchId: 'm1', itemIdx: 0 }),
    ).toEqual({ ok: true });
    expect(k.engine.mediaReady).not.toHaveBeenCalled();
  });

  it('room:settings passes the patch (or {}) to the service', async () => {
    const k = setup();
    const s = await connect(k);
    expect(
      await k.gw.settings(s as any, {
        roomId: 'room-1',
        patch: { lang: 'en' },
      }),
    ).toEqual({ ok: true, settings: { lang: 'en' } });
    await k.gw.settings(s as any, { roomId: 'room-1' });
    expect(k.rooms.updateSettings).toHaveBeenLastCalledWith('u1', 'room-1', {});
    expect(errCode(await k.gw.settings(s as any, undefined as any))).toBe(
      'BAD_REQUEST',
    );
  });

  it('room:settings reads a flat body and falls back to the joined room', async () => {
    const k = setup();
    const s = await connect(k);
    await k.gw.settings(s as any, {
      roomId: 'room-1',
      modeId: 'buzzer',
      autoRematch: true,
    });
    expect(k.rooms.updateSettings).toHaveBeenLastCalledWith('u1', 'room-1', {
      nextModeId: 'buzzer',
      autoRematch: true,
    });
    s.data.roomId = 'room-2';
    await k.gw.settings(s as any, { autoRematch: false });
    expect(k.rooms.updateSettings).toHaveBeenLastCalledWith('u1', 'room-2', {
      autoRematch: false,
    });
  });

  it('settingsPatch maps modeId and quizId inside a patch too', () => {
    expect(
      settingsPatch({ roomId: 'r', patch: { modeId: 'm', quizId: 'q' } }),
    ).toEqual({ nextModeId: 'm', nextQuizId: 'q' });
    expect(settingsPatch({ patch: { nextModeId: 'm', lang: 'en' } })).toEqual({
      nextModeId: 'm',
      lang: 'en',
    });
    expect(settingsPatch({ roomId: 'r', modeId: null })).toEqual({
      nextModeId: null,
    });
  });

  it('room:kick removes every socket of the kicked user from the room', async () => {
    const k = setup();
    const s = await connect(k);
    expect(
      await k.gw.kick(s as any, { roomId: 'room-1', userId: 'u2' }),
    ).toEqual({
      ok: true,
    });
    expect(k.rooms.kick).toHaveBeenCalledWith('u1', 'room-1', 'u2');
    expect(k.server.in).toHaveBeenCalledWith('user:u2');
    expect(k.peer.leave).toHaveBeenCalledWith('room:room-1');
  });

  it('room:promote updates the room and the running match', async () => {
    const k = setup();
    k.rooms.currentMatchId.mockResolvedValue('m1');
    const s = await connect(k);
    expect(
      await k.gw.promote(s as any, {
        roomId: 'room-1',
        userId: 'u2',
        role: 'PLAYER',
      }),
    ).toEqual({ ok: true, role: 'PLAYER' });
    expect(k.rooms.promote).toHaveBeenCalledWith(
      'u1',
      'room-1',
      'u2',
      'PLAYER',
    );
    expect(k.engine.setRole).toHaveBeenCalledWith('m1', 'u2', 'PLAYER');
  });

  it('room:start starts the match as the caller', async () => {
    const k = setup();
    const s = await connect(k);
    expect(
      await k.gw.start(s as any, {
        roomId: 'room-1',
        quizId: 'q1',
        modeId: 'classic',
        kind: 'LIVE5',
      }),
    ).toEqual({ ok: true, matchId: 'm1' });
    expect(k.engine.start).toHaveBeenCalledWith('u1', 'room-1', {
      quizId: 'q1',
      modeId: 'classic',
      kind: 'LIVE5',
    });
  });

  it('room:start passes the level choice through to the engine', async () => {
    const k = setup();
    const s = await connect(k);
    await k.gw.start(s as any, {
      roomId: 'room-1',
      quizId: 'q1',
      modeId: 'classic',
      difficulty: 'RANDOM',
    });
    expect(k.engine.start).toHaveBeenCalledWith('u1', 'room-1', {
      quizId: 'q1',
      modeId: 'classic',
      difficulty: 'RANDOM',
    });
  });

  it('room:start passes the start options through to the engine', async () => {
    const k = setup();
    const s = await connect(k);
    await k.gw.start(s as any, {
      roomId: 'room-1',
      quizId: 'q1',
      modeId: 'party',
      itemCount: 10,
      itemSeconds: 45,
      partyFlow: 'table',
      hostPlays: true,
    });
    expect(k.engine.start).toHaveBeenCalledWith('u1', 'room-1', {
      quizId: 'q1',
      modeId: 'party',
      itemCount: 10,
      itemSeconds: 45,
      partyFlow: 'table',
      hostPlays: true,
    });
  });

  it('room:start starts Aflam without a quiz and passes its options through', async () => {
    const k = setup();
    const s = await connect(k);
    await k.gw.start(s as any, {
      roomId: 'room-1',
      modeId: 'aflam',
      targetScore: 7,
      actSeconds: 90,
    });
    expect(k.engine.start).toHaveBeenCalledWith('u1', 'room-1', {
      modeId: 'aflam',
      targetScore: 7,
      actSeconds: 90,
    });
  });

  it('room:team takes a side for the caller, or for another member when the host says', async () => {
    const k = setup();
    const s = await connect(k);
    for (const body of [undefined, {}, { roomId: 'room-1' }, { team: 0 }])
      expect(errCode(await k.gw.team(s as any, body as any))).toBe(
        'BAD_REQUEST',
      );
    expect(await k.gw.team(s as any, { roomId: 'room-1', team: 1 })).toEqual({
      ok: true,
      teams: { u1: 0 },
    });
    expect(k.rooms.setTeam).toHaveBeenLastCalledWith(
      'u1',
      'room-1',
      1,
      undefined,
    );
    await k.gw.team(s as any, { roomId: 'room-1', team: null, userId: 'u2' });
    expect(k.rooms.setTeam).toHaveBeenLastCalledWith(
      'u1',
      'room-1',
      null,
      'u2',
    );
    k.rooms.setTeam.mockRejectedValue(
      new ForbiddenException(coded('NOT_HOST')),
    );
    expect(
      errCode(
        await k.gw.team(s as any, { roomId: 'room-1', team: 0, userId: 'u2' }),
      ),
    ).toBe('NOT_HOST');
  });

  it('room:teams lets the host shuffle or clear the sides', async () => {
    const k = setup();
    const s = await connect(k);
    for (const body of [undefined, {}, { roomId: 'room-1' }, { action: 'x' }])
      expect(errCode(await k.gw.teams(s as any, body as any))).toBe(
        'BAD_REQUEST',
      );
    expect(
      await k.gw.teams(s as any, { roomId: 'room-1', action: 'shuffle' }),
    ).toEqual({ ok: true, teams: {}, teamInfo: [] });
    expect(k.rooms.arrangeTeams).toHaveBeenCalledWith(
      'u1',
      'room-1',
      'shuffle',
    );
    k.rooms.arrangeTeams.mockRejectedValue(
      new ForbiddenException(coded('NOT_HOST')),
    );
    expect(
      errCode(
        await k.gw.teams(s as any, { roomId: 'room-1', action: 'clear' }),
      ),
    ).toBe('NOT_HOST');
  });

  it('room:team_edit names a side or hands its armband over', async () => {
    const k = setup();
    const s = await connect(k);
    for (const body of [
      undefined,
      { roomId: 'room-1', team: 0 },
      { roomId: 'room-1', name: 'x' },
      { team: 0, name: 'x' },
      { roomId: 'room-1', team: 0, name: 7 },
    ])
      expect(errCode(await k.gw.teamEdit(s as any, body as any))).toBe(
        'BAD_REQUEST',
      );
    expect(k.rooms.editTeam).not.toHaveBeenCalled();
    expect(
      await k.gw.teamEdit(s as any, {
        roomId: 'room-1',
        team: 0,
        name: 'النسور',
      }),
    ).toEqual({ ok: true, teams: { u1: 0 }, teamInfo: [] });
    expect(k.rooms.editTeam).toHaveBeenLastCalledWith('u1', 'room-1', 0, {
      name: 'النسور',
    });
    // A null name asks for the default again.
    await k.gw.teamEdit(s as any, {
      roomId: 'room-1',
      team: 1,
      name: null,
      captainId: 'u2',
    });
    expect(k.rooms.editTeam).toHaveBeenLastCalledWith('u1', 'room-1', 1, {
      name: null,
      captainId: 'u2',
    });
    await k.gw.teamEdit(s as any, {
      roomId: 'room-1',
      team: 1,
      captainId: 'u3',
    });
    expect(k.rooms.editTeam).toHaveBeenLastCalledWith('u1', 'room-1', 1, {
      captainId: 'u3',
    });
    k.rooms.editTeam.mockRejectedValue(
      new ForbiddenException(coded('NOT_CAPTAIN')),
    );
    expect(
      errCode(
        await k.gw.teamEdit(s as any, { roomId: 'room-1', team: 0, name: 'x' }),
      ),
    ).toBe('NOT_CAPTAIN');
  });

  it('room:leave hands a running match to the new room host at once', async () => {
    const k = setup();
    k.rooms.currentMatchId.mockResolvedValue('m1');
    k.rooms.leave.mockResolvedValue({ left: true, newHostUserId: 'u2' });
    const s = await connect(k);
    s.data.roomId = 'room-1';
    expect(await k.gw.leave(s as any, {} as any)).toEqual({ ok: true });
    expect(k.engine.setHost).toHaveBeenCalledWith('m1', 'u2');
  });

  it('room:leave leaves the match host alone when the room keeps its host or no match runs', async () => {
    const k = setup();
    k.rooms.currentMatchId.mockResolvedValue('m1');
    const s = await connect(k);
    s.data.roomId = 'room-1';
    await k.gw.leave(s as any, {} as any);
    expect(k.engine.setHost).not.toHaveBeenCalled();
    const idle = setup();
    idle.rooms.leave.mockResolvedValue({ left: true, newHostUserId: 'u2' });
    const s2 = await connect(idle);
    s2.data.roomId = 'room-1';
    await idle.gw.leave(s2 as any, {} as any);
    expect(idle.engine.setHost).not.toHaveBeenCalled();
  });

  it('media:state relays only inside the caller’s room and coerces flags', async () => {
    const k = setup();
    const s = await connect(k);
    s.data.roomId = 'room-1';
    k.gw.mediaState(s as any, { roomId: 'room-2', mic: true, cam: true });
    expect(s.roomEmit).not.toHaveBeenCalled();
    k.gw.mediaState(s as any, {
      roomId: 'room-1',
      mic: 1 as any,
      cam: undefined as any,
    });
    expect(s.roomEmit).toHaveBeenCalledWith('media:state', {
      userId: 'u1',
      mic: true,
      cam: false,
      serverNow: expect.any(Number),
    });
  });
});

describe('GameGateway match and showdown handlers', () => {
  const good = {
    matchId: 'm1',
    itemIdx: 0,
    seq: 3,
    answerId: 'ans',
    payload: { optionId: 'x' },
  };

  it.each([
    ['no body', undefined],
    ['no matchId', { ...good, matchId: '' }],
    ['a string itemIdx', { ...good, itemIdx: '0' }],
    ['no seq', { ...good, seq: undefined }],
    ['a numeric answerId', { ...good, answerId: 7 }],
    ['no payload', { ...good, payload: null }],
  ])('match:answer rejects %s', async (_l, body) => {
    const k = setup();
    const s = await connect(k);
    const ack: any = await k.gw.answer(s as any, body as any);
    expect(errCode(ack)).toBe('BAD_REQUEST');
    expect(ack.error.details).toEqual([
      'matchId, itemIdx, seq, answerId, payload required',
    ]);
    expect(k.engine.answer).not.toHaveBeenCalled();
  });

  it.each([
    ['no body', undefined],
    ['no matchId', { ...good, matchId: '' }],
    ['a string itemIdx', { ...good, itemIdx: '0' }],
    ['no seq', { ...good, seq: undefined }],
    ['no payload', { ...good, payload: undefined }],
    ['a payload that is no object', { ...good, payload: 'x' }],
    [
      'a payload beyond any answer',
      { ...good, payload: { text: 'x'.repeat(2100) } },
    ],
  ])('match:suggest rejects %s', async (_l, body) => {
    const k = setup();
    const s = await connect(k);
    const ack: any = await k.gw.suggest(s as any, body as any);
    expect(errCode(ack)).toBe('BAD_REQUEST');
    expect(k.engine.teamPlay.suggest).not.toHaveBeenCalled();
  });

  it('match:suggest forwards a proposal or its withdrawal, in the answers’ bucket', async () => {
    const now = 1_700_000_000_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    const k = setup();
    const s = await connect(k);
    expect(await k.gw.suggest(s as any, good)).toEqual({
      ok: true,
      status: 'accepted',
    });
    expect(k.engine.teamPlay.suggest).toHaveBeenLastCalledWith(
      'm1',
      'u1',
      { itemIdx: 0, seq: 3, payload: { optionId: 'x' } },
      0,
    );
    await k.gw.suggest(s as any, { ...good, payload: null });
    expect(k.engine.teamPlay.suggest.mock.calls[1][2].payload).toBe(null);
    for (let i = 0; i < 3; i++) await k.gw.suggest(s as any, good);
    expect(errCode(await k.gw.suggest(s as any, good))).toBe('RATE_LIMITED');
    clock.mockReturnValue(now + 1000);
    k.engine.teamPlay.suggest.mockRejectedValue(
      new NotFoundException(coded('MATCH_NOT_FOUND')),
    );
    expect(errCode(await k.gw.suggest(s as any, good))).toBe('MATCH_NOT_FOUND');
  });

  it('match:answer forwards the answer, truncating the answerId to 64 chars', async () => {
    const k = setup();
    const s = await connect(k);
    const ack = await k.gw.answer(s as any, {
      ...good,
      answerId: 'x'.repeat(100),
    });
    expect(ack).toEqual({ ok: true, status: 'accepted', serverMs: 10 });
    expect(k.engine.answer).toHaveBeenCalledWith(
      'm1',
      'u1',
      {
        itemIdx: 0,
        seq: 3,
        answerId: 'x'.repeat(64),
        payload: { optionId: 'x' },
      },
      0,
    );
  });

  it('match:answer carries a party value sent with the answer and returns what the engine adds', async () => {
    const k = setup();
    const s = await connect(k);
    k.engine.answer.mockResolvedValue({
      status: 'accepted',
      serverMs: 10,
      wager: 4,
      remaining: [1, 2, 3],
      peers: [{ userId: 'u2', payload: { text: 'x' }, wager: 2 }],
    });
    expect(await k.gw.answer(s as any, { ...good, wager: 4 })).toEqual({
      ok: true,
      status: 'accepted',
      serverMs: 10,
      wager: 4,
      remaining: [1, 2, 3],
      peers: [{ userId: 'u2', payload: { text: 'x' }, wager: 2 }],
    });
    expect(k.engine.answer.mock.calls[0][2]).toEqual({
      itemIdx: 0,
      seq: 3,
      answerId: good.answerId,
      payload: { optionId: 'x' },
      wager: 4,
    });
    await k.gw.answer(s as any, { ...good, wager: null } as any);
    expect(k.engine.answer.mock.calls[1][2]).not.toHaveProperty('wager');
  });

  it('match:answer maps engine errors', async () => {
    const k = setup();
    k.engine.answer.mockRejectedValue(
      new NotFoundException(coded('MATCH_NOT_FOUND')),
    );
    const s = await connect(k);
    expect(errCode(await k.gw.answer(s as any, good))).toBe('MATCH_NOT_FOUND');
  });

  it('match:buzz returns the engine status', async () => {
    const k = setup();
    const s = await connect(k);
    expect(await k.gw.buzz(s as any, { matchId: 'm1', itemIdx: 2 })).toEqual({
      ok: true,
      status: 'won',
    });
    expect(k.engine.buzz).toHaveBeenCalledWith('m1', 'u1', 2);
    expect(errCode(await k.gw.buzz(s as any, undefined as any))).toBe('ERROR');
  });

  it('match:wager coerces points and reports accepted/wager', async () => {
    const k = setup();
    const s = await connect(k);
    expect(
      await k.gw.wager(s as any, {
        matchId: 'm1',
        itemIdx: 1,
        points: '120' as any,
      }),
    ).toEqual({ ok: true, accepted: true, wager: 50 });
    expect(k.engine.wager).toHaveBeenCalledWith('m1', 'u1', 1, 120);
    k.engine.wager.mockResolvedValue({ ok: false });
    expect(
      await k.gw.wager(s as any, { matchId: 'm1', itemIdx: 1, points: 5 }),
    ).toEqual({
      ok: true,
      accepted: false,
      wager: null,
    });
  });

  it('match:wager passes the party pick list through', async () => {
    const k = setup();
    const s = await connect(k);
    k.engine.wager.mockResolvedValue({ ok: true, wager: 3, remaining: [1, 2] });
    expect(
      await k.gw.wager(s as any, { matchId: 'm1', itemIdx: 0, points: 3 }),
    ).toEqual({ ok: true, accepted: true, wager: 3, remaining: [1, 2] });
  });

  it('match:next needs a matchId, forwards to the engine and maps its errors', async () => {
    const k = setup();
    const s = await connect(k);
    expect(errCode(await k.gw.next(s as any, {} as any))).toBe('BAD_REQUEST');
    expect(await k.gw.next(s as any, { matchId: 'm1' })).toEqual({
      ok: true,
      phase: 'LOCKED',
    });
    expect(k.engine.next).toHaveBeenCalledWith('m1', 'u1');
    await k.gw.next(s as any, { matchId: 'm1', phaseSeq: 7 });
    expect(k.engine.next).toHaveBeenLastCalledWith('m1', 'u1', 7);
    await k.gw.next(s as any, { matchId: 'm1', phaseSeq: '7' } as any);
    expect(k.engine.next).toHaveBeenLastCalledWith('m1', 'u1');
    k.engine.next.mockRejectedValue(new ForbiddenException(coded('NOT_HOST')));
    expect(errCode(await k.gw.next(s as any, { matchId: 'm1' }))).toBe(
      'NOT_HOST',
    );
  });

  it('match:end needs a matchId, forwards to the engine and maps its errors', async () => {
    const k = setup();
    const s = await connect(k);
    expect(errCode(await k.gw.end(s as any, {} as any))).toBe('BAD_REQUEST');
    expect(await k.gw.end(s as any, { matchId: 'm1' })).toEqual({
      ok: true,
      phase: 'ABORTED',
    });
    expect(k.engine.end).toHaveBeenCalledWith('m1', 'u1');
    k.engine.end.mockRejectedValue(new ForbiddenException(coded('NOT_HOST')));
    expect(errCode(await k.gw.end(s as any, { matchId: 'm1' }))).toBe(
      'NOT_HOST',
    );
  });

  it('match:override validates the body, forwards and maps errors', async () => {
    const k = setup();
    const s = await connect(k);
    for (const body of [
      {},
      { matchId: 'm1', itemIdx: '0', userId: 'u2', isCorrect: true },
      { matchId: 'm1', itemIdx: 0, userId: 7, isCorrect: true },
      { matchId: 'm1', itemIdx: 0, userId: 'u2', isCorrect: 'yes' },
    ])
      expect(errCode(await k.gw.override(s as any, body as any))).toBe(
        'BAD_REQUEST',
      );
    expect(
      await k.gw.override(s as any, {
        matchId: 'm1',
        itemIdx: 0,
        userId: 'u2',
        isCorrect: true,
      }),
    ).toEqual({ ok: true, points: 3, score: 9 });
    expect(k.engine.override).toHaveBeenCalledWith('m1', 'u1', {
      itemIdx: 0,
      userId: 'u2',
      isCorrect: true,
    });
    k.engine.override.mockRejectedValue(
      new NotFoundException(coded('MATCH_NOT_FOUND')),
    );
    expect(
      errCode(
        await k.gw.override(s as any, {
          matchId: 'm1',
          itemIdx: 0,
          userId: 'u2',
          isCorrect: false,
        }),
      ),
    ).toBe('MATCH_NOT_FOUND');
  });

  it('match:focus needs the match and a boolean, and passes the time away as a number', async () => {
    const k = setup();
    const s = await connect(k);
    for (const body of [
      undefined,
      { focused: false },
      { matchId: 'm1' },
      { matchId: 'm1', focused: 'no' },
    ]) {
      const ack: any = await k.gw.focus(s as any, body as any);
      expect(errCode(ack)).toBe('BAD_REQUEST');
      expect(ack.error.details).toEqual([
        'matchId and focused (boolean) required',
      ]);
    }
    expect(k.engine.focus).not.toHaveBeenCalled();
    expect(
      await k.gw.focus(s as any, { matchId: 'm1', focused: false }),
    ).toEqual({ ok: true, leftApp: true, forfeited: true });
    expect(k.engine.focus).toHaveBeenLastCalledWith('m1', 'u1', {
      focused: false,
      awayMs: 0,
    });
    await k.gw.focus(s as any, {
      matchId: 'm1',
      focused: true,
      awayMs: '4200' as any,
    });
    expect(k.engine.focus).toHaveBeenLastCalledWith('m1', 'u1', {
      focused: true,
      awayMs: 4200,
    });
  });

  it('match:vote accepts only the three difficulties and reports acceptance', async () => {
    const k = setup();
    const s = await connect(k);
    expect(
      errCode(
        await k.gw.vote(s as any, { matchId: 'm1', difficulty: 'EXPERT' }),
      ),
    ).toBe('BAD_REQUEST');
    expect(errCode(await k.gw.vote(s as any, {} as any))).toBe('BAD_REQUEST');
    expect(
      await k.gw.vote(s as any, { matchId: 'm1', difficulty: 'HARD' }),
    ).toEqual({ ok: true, accepted: true });
    expect(k.engine.vote).toHaveBeenCalledWith('m1', 'u1', 'HARD');
    k.engine.vote.mockResolvedValue({ ok: false });
    expect(
      await k.gw.vote(s as any, { matchId: 'm1', difficulty: 'EASY' }),
    ).toEqual({ ok: true, accepted: false });
  });

  it('match:resync returns a snapshot for the caller', async () => {
    const k = setup();
    const s = await connect(k);
    expect(await k.gw.resync(s as any, { matchId: 'm1', lastSeq: 4 })).toEqual({
      ok: true,
      snapshot: { matchId: 'm1', phase: 'QUESTION' },
    });
    expect(k.engine.snapshot).toHaveBeenCalledWith('m1', 'u1');
    k.engine.snapshot.mockRejectedValue(
      new NotFoundException(coded('MATCH_NOT_FOUND')),
    );
    expect(errCode(await k.gw.resync(s as any, { matchId: 'nope' }))).toBe(
      'MATCH_NOT_FOUND',
    );
  });

  it('match:sync answers like match:resync', async () => {
    const k = setup();
    const s = await connect(k);
    expect(await k.gw.sync(s as any, { matchId: 'm1', lastSeq: 4 })).toEqual({
      ok: true,
      snapshot: { matchId: 'm1', phase: 'QUESTION' },
    });
    expect(k.engine.snapshot).toHaveBeenCalledWith('m1', 'u1');
  });

  it('match:media_ready forwards to the engine', async () => {
    const k = setup();
    const s = await connect(k);
    expect(
      await k.gw.mediaReady(s as any, { matchId: 'm1', itemIdx: 0 }),
    ).toEqual({
      ok: true,
    });
    expect(k.engine.mediaReady).toHaveBeenCalledWith('m1', 'u1', 0);
  });

  it('showdown:queue defaults the language to the socket locale', async () => {
    const k = setup();
    const s = await connect(k);
    expect(await k.gw.showdownQueue(s as any, undefined as any)).toEqual({
      ok: true,
      queued: true,
    });
    expect(k.showdown.enqueue).toHaveBeenCalledWith('u1', {
      quizId: undefined,
      lang: 'en',
    });
    await k.gw.showdownQueue(s as any, { quizId: 'q1', lang: 'ar' });
    expect(k.showdown.enqueue).toHaveBeenLastCalledWith('u1', {
      quizId: 'q1',
      lang: 'ar',
    });
  });

  it('showdown:queue maps a disabled feature to its code', async () => {
    const k = setup();
    k.showdown.enqueue.mockRejectedValue(
      new ForbiddenException(coded('SHOWDOWN_OFF')),
    );
    const s = await connect(k);
    expect(errCode(await k.gw.showdownQueue(s as any, {}))).toBe(
      'SHOWDOWN_OFF',
    );
  });

  it('showdown:cancel reports whether anything was cancelled', async () => {
    const k = setup();
    const s = await connect(k);
    expect(await k.gw.showdownCancel(s as any)).toEqual({
      ok: true,
      cancelled: true,
    });
    expect(k.showdown.cancel).toHaveBeenCalledWith('u1');
  });
});

describe('GameGateway Aflam handlers', () => {
  const turn = { matchId: 'm1', turnIdx: 2 };
  const handlers = [
    'aflamSuggest',
    'aflamPick',
    'aflamGuess',
    'aflamCorrect',
    'aflamPass',
    'aflamOverride',
  ] as const;

  it.each(handlers)('%s needs a match and a whole turn number', async (h) => {
    const k = setup();
    const s = await connect(k);
    // Five bodies: a guess draws on the answer bucket, which holds five.
    for (const body of [
      undefined,
      { matchId: 'm1' },
      { matchId: 'm1', turnIdx: '2' },
      { matchId: 'm1', turnIdx: 1.5 },
      { matchId: 7, turnIdx: 2 },
    ]) {
      const ack: any = await (k.gw[h] as any)(s, body);
      expect(errCode(ack)).toBe('BAD_REQUEST');
      expect(ack.error.details).toEqual(['matchId, turnIdx required']);
    }
    for (const fn of Object.values(k.engine.aflam))
      expect(fn).not.toHaveBeenCalled();
  });

  it('match:aflam_suggest returns the new titles', async () => {
    const k = setup();
    const s = await connect(k);
    expect(await k.gw.aflamSuggest(s as any, turn)).toMatchObject({
      ok: true,
      status: 'ok',
      reshufflesLeft: 2,
    });
    expect(k.engine.aflam.suggest).toHaveBeenCalledWith('m1', 'u1', 2);
  });

  it('match:aflam_pick takes a listed title or a typed one, never both', async () => {
    const k = setup();
    const s = await connect(k);
    const none: any = await k.gw.aflamPick(s as any, turn);
    expect(errCode(none)).toBe('BAD_REQUEST');
    expect(none.error.details).toEqual(['titleId or title required']);
    expect(
      await k.gw.aflamPick(s as any, {
        ...turn,
        titleId: 'af001',
        title: 'ignored',
      }),
    ).toEqual({ ok: true, status: 'picked' });
    expect(k.engine.aflam.pick).toHaveBeenLastCalledWith('m1', 'u1', {
      turnIdx: 2,
      titleId: 'af001',
    });
    await k.gw.aflamPick(s as any, {
      ...turn,
      title: 'فيلم',
      kind: 'play',
      origin: 'arab',
    });
    expect(k.engine.aflam.pick).toHaveBeenLastCalledWith('m1', 'u1', {
      turnIdx: 2,
      title: 'فيلم',
      kind: 'play',
      origin: 'arab',
    });
  });

  it('match:aflam_guess needs text and shares the answer bucket', async () => {
    const k = setup();
    const s = await connect(k);
    expect(errCode(await k.gw.aflamGuess(s as any, turn as any))).toBe(
      'BAD_REQUEST',
    );
    expect(
      await k.gw.aflamGuess(s as any, { ...turn, text: 'اللمبي' }),
    ).toEqual({ ok: true, status: 'wrong' });
    expect(k.engine.aflam.guess).toHaveBeenCalledWith('m1', 'u1', {
      turnIdx: 2,
      text: 'اللمبي',
    });
    const acks = [];
    for (let i = 0; i < 6; i++)
      acks.push(await k.gw.aflamGuess(s as any, { ...turn, text: 'x' }));
    expect(acks.map(errCode)).toContain('RATE_LIMITED');
  });

  it('match:aflam_correct passes the named guesser only when it is a string', async () => {
    const k = setup();
    const s = await connect(k);
    expect(
      await k.gw.aflamCorrect(s as any, { ...turn, userId: 'u2' }),
    ).toEqual({ ok: true, status: 'ok' });
    expect(k.engine.aflam.correct).toHaveBeenLastCalledWith('m1', 'u1', {
      turnIdx: 2,
      userId: 'u2',
    });
    await k.gw.aflamCorrect(s as any, { ...turn, userId: 9 } as any);
    expect(k.engine.aflam.correct).toHaveBeenLastCalledWith('m1', 'u1', {
      turnIdx: 2,
    });
  });

  it('match:aflam_pass and match:aflam_override forward to the engine', async () => {
    const k = setup();
    const s = await connect(k);
    expect(await k.gw.aflamPass(s as any, turn)).toEqual({
      ok: true,
      status: 'ok',
    });
    expect(k.engine.aflam.pass).toHaveBeenCalledWith('m1', 'u1', {
      turnIdx: 2,
    });
    expect(
      await k.gw.aflamOverride(s as any, { ...turn, guessed: false }),
    ).toEqual({ ok: true, status: 'ok', scores: [1, 0] });
    expect(k.engine.aflam.override).toHaveBeenCalledWith('m1', 'u1', {
      turnIdx: 2,
      guessed: false,
    });
  });

  it.each(handlers)('%s maps an engine error to a coded ack', async (h) => {
    const k = setup();
    const s = await connect(k);
    for (const fn of Object.values(k.engine.aflam))
      fn.mockRejectedValue(new NotFoundException(coded('MATCH_NOT_FOUND')));
    const ack = await (k.gw[h] as any)(s, {
      ...turn,
      titleId: 'af001',
      text: 'x',
      guessed: true,
    });
    expect(errCode(ack)).toBe('MATCH_NOT_FOUND');
  });
});
