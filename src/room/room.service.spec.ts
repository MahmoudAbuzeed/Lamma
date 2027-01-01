import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  RoomService,
  DEFAULT_ROOM_PLAYER_CEILING,
  DEFAULT_ROOM_SETTINGS,
  JOIN_REQUEST_COOLDOWN_MS,
  lobbyAccess,
  PINNED_ROOM_KEEPERS,
  PINNED_ROOMS_PER_OWNER,
  roomTitle,
} from './room.service';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import {
  makeConfig,
  makeFlags,
  makePrisma,
  makeRealtime,
  makeRedis,
  PrismaMock,
} from '../../test/kit/mocks';

const HOST = 'host-1';
const ROOM = 'room-1';

function member(
  userId: string,
  role: 'HOST' | 'PLAYER' | 'SPECTATOR',
  joinedAt = new Date('2026-01-01T00:00:00Z'),
) {
  return {
    userId,
    role,
    joinedAt,
    user: {
      id: userId,
      name: `name-${userId}`,
      username: null,
      avatarUrl: null,
      country: null,
      xp: 0,
    },
  };
}

function roomRow(over: Record<string, unknown> = {}) {
  return {
    id: ROOM,
    code: 'ABC234',
    title: 'Room',
    lang: 'ar-EG',
    visibility: 'PRIVATE',
    status: 'LOBBY',
    hostUserId: HOST,
    settings: {},
    createdAt: new Date('2026-01-01T00:00:00Z'),
    livekitRoom: null,
    members: [member(HOST, 'HOST')],
    ...over,
  };
}

function invite(over: Record<string, unknown> = {}) {
  return {
    id: 'inv-1',
    kind: 'ROOM',
    code: 'INVCODE1',
    roomId: ROOM,
    fromUserId: HOST,
    toUserId: null,
    expiresAt: new Date(Date.now() + 3600_000),
    consumedAt: null,
    uses: 0,
    maxUses: 50,
    ...over,
  };
}

describe('roomTitle', () => {
  it('is one trimmed line, and nothing for an empty name', () => {
    expect(roomTitle('  ليلة\n الجمعة ')).toBe('ليلة الجمعة');
    expect(roomTitle('   ')).toBeNull();
    expect(roomTitle(undefined)).toBeNull();
  });

  it('goes through the content policy', () => {
    expect(() => roomTitle('إسرائيل')).toThrow(BadRequestException);
  });
});

describe('RoomService', () => {
  let prisma: PrismaMock;
  let redis: ReturnType<typeof makeRedis>;
  let flags: ReturnType<typeof makeFlags>;
  let realtime: ReturnType<typeof makeRealtime>;
  let entitlements: { limitsFor: jest.Mock };
  let push: { send: jest.Mock };
  let calls: {
    remove: jest.Mock;
    close: jest.Mock;
    setPublish: jest.Mock;
    silence: jest.Mock;
  };
  let svc: RoomService;

  beforeEach(() => {
    prisma = makePrisma();
    redis = makeRedis();
    flags = makeFlags();
    realtime = makeRealtime();
    entitlements = {
      limitsFor: jest.fn().mockResolvedValue({ maxPlayers: 8 }),
    };
    push = { send: jest.fn().mockResolvedValue('push') };
    calls = {
      remove: jest.fn().mockResolvedValue(undefined),
      close: jest.fn().mockResolvedValue(undefined),
      setPublish: jest.fn().mockResolvedValue(undefined),
      silence: jest.fn().mockResolvedValue(undefined),
    };
    svc = new RoomService(
      prisma as never,
      redis as never,
      flags as never,
      new JsonSchemaService(),
      realtime as never,
      entitlements as never,
      push as never,
      calls as never,
      { dressOf: jest.fn().mockResolvedValue(null) } as never,
      makeConfig({ APP_LINK_BASE: 'https://lamma.test/' }) as never,
    );
  });

  describe('settingsOf', () => {
    it('fills defaults and normalises the language', () => {
      expect(svc.settingsOf({ settings: null })).toEqual(DEFAULT_ROOM_SETTINGS);
      expect(
        svc.settingsOf({ settings: { maxPlayers: 4, lang: 'xx' } }),
      ).toEqual({ ...DEFAULT_ROOM_SETTINGS, maxPlayers: 4, lang: 'ar-EG' });
      expect(svc.settingsOf({ settings: { lang: 'en' } }).lang).toBe('en');
    });
  });

  describe('create', () => {
    beforeEach(() => {
      prisma.room.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: ROOM, ...data }),
      );
      prisma.room.findUnique.mockResolvedValue(roomRow());
    });

    it('is refused when rooms are off', async () => {
      flags.set('rooms', false);
      await expect(svc.create(HOST, {})).rejects.toMatchObject({
        response: { code: 'ROOMS_OFF' },
      });
    });

    it('refuses public rooms when public_rooms is off', async () => {
      flags.set('public_rooms', false);
      await expect(
        svc.create(HOST, { visibility: 'PUBLIC' } as never),
      ).rejects.toMatchObject({ response: { code: 'PUBLIC_ROOMS_OFF' } });
    });

    it('rejects settings the schema refuses', async () => {
      const err = await svc
        .create(HOST, { settings: { maxPlayers: 99 } })
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.response.code).toBe('INVALID_ROOM_SETTINGS');
      expect(err.response.errors.join(' ')).toContain('/maxPlayers');
    });

    it('rejects a host voice from another language', async () => {
      const err = await svc
        .create(HOST, {
          settings: { hostVoice: 'en-US-GuyNeural', lang: 'ar-EG' },
        })
        .catch((e) => e);
      expect(err.response.code).toBe('INVALID_ROOM_SETTINGS');
      expect(err.response.errors.join(' ')).toContain('/hostVoice');
    });

    it('accepts a host voice in the room language', async () => {
      await svc.create(HOST, {
        settings: { hostVoice: 'en-US-GuyNeural', lang: 'en' },
      });
      const data = prisma.room.create.mock.calls[0][0].data;
      expect(data.settings.hostVoice).toBe('en-US-GuyNeural');
      expect(data.lang).toBe('en');
    });

    it('keeps the level preview, RANDOM and null included, and rejects other values', async () => {
      await svc.create(HOST, { settings: { nextDifficulty: 'RANDOM' } });
      expect(
        prisma.room.create.mock.calls[0][0].data.settings.nextDifficulty,
      ).toBe('RANDOM');
      await svc.create(HOST, { settings: { nextDifficulty: null } });
      expect(
        prisma.room.create.mock.calls[1][0].data.settings.nextDifficulty,
      ).toBeNull();
      const err = await svc
        .create(HOST, { settings: { nextDifficulty: 'EXPERT' as never } })
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.response.code).toBe('INVALID_ROOM_SETTINGS');
      expect(err.response.errors.join(' ')).toContain('/nextDifficulty');
    });

    it('keeps the start options of the next match, nulls included, and rejects values out of range', async () => {
      await svc.create(HOST, {
        settings: {
          nextItemCount: 10,
          nextItemSeconds: 45,
          nextPartyFlow: 'table',
          nextHostPlays: true,
          nextAnswerWay: 'typing',
        },
      });
      expect(prisma.room.create.mock.calls[0][0].data.settings).toMatchObject({
        nextItemCount: 10,
        nextItemSeconds: 45,
        nextPartyFlow: 'table',
        nextHostPlays: true,
        nextAnswerWay: 'typing',
      });
      await svc.create(HOST, {
        settings: {
          nextItemCount: null,
          nextItemSeconds: null,
          nextPartyFlow: null,
          nextHostPlays: null,
          nextAnswerWay: null,
        },
      });
      expect(prisma.room.create.mock.calls[1][0].data.settings).toMatchObject({
        nextItemCount: null,
        nextItemSeconds: null,
        nextPartyFlow: null,
        nextHostPlays: null,
        nextAnswerWay: null,
      });
      for (const [key, value] of [
        ['nextItemCount', 0],
        ['nextItemCount', 2.5],
        ['nextItemSeconds', 4],
        ['nextItemSeconds', 121],
        ['nextPartyFlow', 'loud'],
        ['nextHostPlays', 'yes'],
        ['nextAnswerWay', 'voice'],
      ] as const) {
        const err = await svc
          .create(HOST, { settings: { [key]: value } })
          .catch((e) => e);
        expect(err).toBeInstanceOf(BadRequestException);
        expect(err.response.code).toBe('INVALID_ROOM_SETTINGS');
        expect(err.response.errors.join(' ')).toContain(`/${key}`);
      }
    });

    it('caps the room size at the plan limit', async () => {
      entitlements.limitsFor.mockResolvedValue({ maxPlayers: 4 });
      await expect(
        svc.create(HOST, { settings: { maxPlayers: 6 } }),
      ).rejects.toMatchObject({
        response: { code: 'ROOM_SIZE_PLAN', params: { max: 4 } },
      });
    });

    it('refuses a room with no player limit on a plan that has one', async () => {
      await expect(
        svc.create(HOST, { settings: { maxPlayers: null } }),
      ).rejects.toMatchObject({
        response: { code: 'ROOM_SIZE_PLAN', params: { max: 8 } },
      });
    });

    it('lets a plan with no limit pick any size, and keeps a room with no limit audio-only', async () => {
      entitlements.limitsFor.mockResolvedValue({ maxPlayers: null });
      await svc.create(HOST, {
        settings: { maxPlayers: 12, videoEnabled: true },
      });
      expect(prisma.room.create.mock.calls[0][0].data.settings).toMatchObject({
        maxPlayers: 12,
        videoEnabled: true,
      });
      await svc.create(HOST, {
        settings: { maxPlayers: null, videoEnabled: true },
      });
      const stored = prisma.room.create.mock.calls[1][0].data.settings;
      expect(stored.maxPlayers).toBeNull();
      expect(stored.videoEnabled).toBe(false);
    });

    it('makes the creator host of a private room with default settings', async () => {
      const state = await svc.create(HOST, { title: 'T' });
      const data = prisma.room.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        hostUserId: HOST,
        title: 'T',
        visibility: 'PRIVATE',
        members: { create: { userId: HOST, role: 'HOST' } },
      });
      expect(data.code).toMatch(/^\d{6}$/);
      expect(data.settings).toEqual(DEFAULT_ROOM_SETTINGS);
      expect(state.room.id).toBe(ROOM);
    });

    it('takes the language from dto.lang when settings omit it', async () => {
      await svc.create(HOST, { lang: 'en' });
      expect(prisma.room.create.mock.calls[0][0].data.lang).toBe('en');
    });

    it('forces video off for public rooms and when video_rooms is off', async () => {
      await svc.create(HOST, {
        visibility: 'PUBLIC',
        settings: { videoEnabled: true },
      } as never);
      expect(
        prisma.room.create.mock.calls[0][0].data.settings.videoEnabled,
      ).toBe(false);
      await flags.update('video_rooms', false);
      await svc.create(HOST, { settings: { videoEnabled: true } });
      expect(
        prisma.room.create.mock.calls[1][0].data.settings.videoEnabled,
      ).toBe(false);
    });

    it('retries on a code collision', async () => {
      prisma.room.create
        .mockRejectedValueOnce({ code: 'P2002' })
        .mockImplementationOnce(({ data }: any) =>
          Promise.resolve({ id: ROOM, ...data }),
        );
      await svc.create(HOST, {});
      expect(prisma.room.create).toHaveBeenCalledTimes(2);
    });

    it('gives up after ten collisions', async () => {
      prisma.room.create.mockRejectedValue({ code: 'P2002' });
      await expect(svc.create(HOST, {})).rejects.toMatchObject({
        response: { code: 'ROOM_CODE_UNAVAILABLE' },
      });
      expect(prisma.room.create).toHaveBeenCalledTimes(10);
    });

    it('rethrows other database errors', async () => {
      prisma.room.create.mockRejectedValue(new Error('db down'));
      await expect(svc.create(HOST, {})).rejects.toThrow('db down');
    });
  });

  describe('byCode', () => {
    it('looks the code up in upper case', async () => {
      prisma.room.findUnique.mockResolvedValue({ id: ROOM, status: 'LOBBY' });
      await expect(svc.byCode('abc234')).resolves.toEqual({
        id: ROOM,
        status: 'LOBBY',
      });
      expect(prisma.room.findUnique.mock.calls[0][0].where).toEqual({
        code: 'ABC234',
      });
    });

    it.each([null, { id: ROOM, status: 'CLOSED' }])(
      'is 404 for %j',
      async (row) => {
        prisma.room.findUnique.mockResolvedValue(row);
        await expect(svc.byCode('x')).rejects.toBeInstanceOf(NotFoundException);
      },
    );
  });

  describe('Aflam settings', () => {
    beforeEach(() => {
      prisma.room.create.mockResolvedValue(roomRow());
      prisma.room.findUnique.mockResolvedValue(roomRow());
    });

    it('keeps the target and the stage time of the next match, nulls included, and rejects values out of range', async () => {
      await svc.create(HOST, {
        settings: { nextTargetScore: 7, nextActSeconds: 90 },
      });
      expect(prisma.room.create.mock.calls[0][0].data.settings).toMatchObject({
        nextTargetScore: 7,
        nextActSeconds: 90,
      });
      await svc.create(HOST, {
        settings: { nextTargetScore: null, nextActSeconds: null },
      });
      expect(prisma.room.create.mock.calls[1][0].data.settings).toMatchObject({
        nextTargetScore: null,
        nextActSeconds: null,
      });
      for (const [key, value] of [
        ['nextTargetScore', 2],
        ['nextTargetScore', 31],
        ['nextTargetScore', 4.5],
        ['nextActSeconds', 29],
        ['nextActSeconds', 301],
      ] as const) {
        const err = await svc
          .create(HOST, { settings: { [key]: value } })
          .catch((e) => e);
        expect(err).toBeInstanceOf(BadRequestException);
        expect(err.response.code).toBe('INVALID_ROOM_SETTINGS');
        expect(err.response.errors.join(' ')).toContain(`/${key}`);
      }
    });
  });

  describe('Aflam sides', () => {
    const lobby = (over: Record<string, unknown> = {}) =>
      prisma.room.findUnique.mockResolvedValue({
        hostUserId: HOST,
        status: 'LOBBY',
        ...over,
      });
    const players = (...ids: string[]) =>
      prisma.roomMember.findMany.mockResolvedValue(
        ids.map((userId) => ({ userId })),
      );
    const asMember = (role: string | null) =>
      prisma.roomMember.findFirst.mockResolvedValue(role ? { role } : null);

    it('a player takes a side, changes it and leaves it; the room is told each time', async () => {
      lobby();
      asMember('PLAYER');
      players(HOST, 'p2');
      await expect(svc.setTeam('p2', ROOM, 1)).resolves.toEqual({ p2: 1 });
      await expect(svc.setTeam('p2', ROOM, 0)).resolves.toEqual({ p2: 0 });
      expect(await svc.teamsOf(ROOM)).toEqual({ p2: 0 });
      await expect(svc.setTeam('p2', ROOM, null)).resolves.toEqual({});
      const told = realtime.events('room:teams_changed');
      expect(told.map((e: any) => e.payload.teams)).toEqual([
        { p2: 1 },
        { p2: 0 },
        {},
      ]);
      expect(told[0].to).toBe(`room:${ROOM}`);
      expect(redis.client.expire).toHaveBeenCalledWith(
        `room:${ROOM}:teams`,
        24 * 3600,
      );
    });

    it('only the host places someone else', async () => {
      lobby();
      asMember('PLAYER');
      players(HOST, 'p2', 'p3');
      await expect(svc.setTeam('p2', ROOM, 0, 'p3')).rejects.toMatchObject({
        response: { code: 'NOT_HOST' },
      });
      await expect(svc.setTeam(HOST, ROOM, 1, 'p3')).resolves.toEqual({
        p3: 1,
      });
    });

    it('refuses a side that is not one, a closed room, a running match, a stranger and a spectator', async () => {
      lobby();
      asMember('PLAYER');
      await expect(svc.setTeam(HOST, ROOM, 2 as never)).rejects.toMatchObject({
        response: { code: 'BAD_REQUEST' },
      });
      asMember(null);
      await expect(svc.setTeam('x', ROOM, 0)).rejects.toMatchObject({
        response: { code: 'JOIN_ROOM_FIRST' },
      });
      asMember('SPECTATOR');
      await expect(svc.setTeam('s1', ROOM, 0)).rejects.toMatchObject({
        response: { code: 'BAD_REQUEST' },
      });
      asMember('PLAYER');
      await redis.client.set(`room:${ROOM}:match`, 'm-1');
      await expect(svc.setTeam(HOST, ROOM, 0)).rejects.toMatchObject({
        response: { code: 'MATCH_RUNNING' },
      });
      lobby({ status: 'CLOSED' });
      await expect(svc.setTeam(HOST, ROOM, 0)).rejects.toMatchObject({
        response: { code: 'ROOM_NOT_FOUND' },
      });
      prisma.room.findUnique.mockResolvedValue(null);
      await expect(svc.setTeam(HOST, ROOM, 0)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(realtime.events('room:teams_changed')).toHaveLength(0);
    });

    it('tells the room the sides of its players only, and ignores a stored value that is no side', async () => {
      lobby();
      asMember('PLAYER');
      players(HOST, 'p2');
      await redis.client.hset(`room:${ROOM}:teams`, { gone: '1', odd: '7' });
      await expect(svc.setTeam(HOST, ROOM, 0)).resolves.toEqual({
        [HOST]: 0,
      });
      expect(await svc.teamsOf(ROOM)).toEqual({ [HOST]: 0, gone: 1 });
    });

    it('the room state carries the sides of its players', async () => {
      prisma.room.findUnique.mockResolvedValue(
        roomRow({
          members: [
            member(HOST, 'HOST'),
            member('p2', 'PLAYER'),
            member('s1', 'SPECTATOR'),
          ],
        }),
      );
      await svc.saveTeams(ROOM, { [HOST]: 0, p2: 1, s1: 1, left: 0 });
      await svc.saveTeams(ROOM, {});
      expect((await svc.state(ROOM)).teams).toEqual({ [HOST]: 0, p2: 1 });
    });

    it('a member who leaves, is kicked or becomes a spectator has no side any more', async () => {
      await svc.saveTeams(ROOM, { a: 0, b: 1, c: 0, d: 1 });
      players('d');
      prisma.room.findUnique.mockResolvedValue({
        hostUserId: HOST,
        status: 'LOBBY',
        settings: {},
        visibility: 'PRIVATE',
      });
      await svc.leave('a', ROOM);
      await svc.kick(HOST, ROOM, 'b');
      await svc.promote(HOST, ROOM, 'c', 'SPECTATOR');
      prisma.roomMember.count.mockResolvedValue(1);
      await svc.promote(HOST, ROOM, 'd', 'PLAYER');
      expect(await svc.teamsOf(ROOM)).toEqual({ d: 1 });
      // Each seat that emptied is told to the room, with who leads each side now.
      const told = realtime.events('room:teams_changed');
      expect(told).toHaveLength(3);
      expect(told.at(-1).payload).toMatchObject({
        teams: { d: 1 },
        teamInfo: [
          { team: 0, name: null, color: 'red', captainId: null },
          { team: 1, name: null, color: 'blue', captainId: 'd' },
        ],
      });
    });

    it('a member with no side leaves without a word about the sides', async () => {
      prisma.room.findUnique.mockResolvedValue({
        hostUserId: HOST,
        status: 'LOBBY',
        settings: {},
        visibility: 'PRIVATE',
      });
      await svc.leave('a', ROOM);
      expect(realtime.events('room:teams_changed')).toHaveLength(0);
    });
  });

  describe('Teams: names, captains, shuffle', () => {
    const lobby = (over: Record<string, unknown> = {}) =>
      prisma.room.findUnique.mockResolvedValue({
        hostUserId: HOST,
        status: 'LOBBY',
        ...over,
      });
    const players = (...ids: string[]) =>
      prisma.roomMember.findMany.mockResolvedValue(
        ids.map((userId) => ({ userId })),
      );
    const seated = async () => {
      lobby();
      players(HOST, 'p2', 'p3', 'p4');
      await svc.saveTeams(ROOM, { [HOST]: 0, p2: 0, p3: 1, p4: 1 });
    };
    const code = async (p: Promise<unknown>) =>
      ((await p.catch((e) => e)) as any).response?.code;

    it('the first member of a side is its captain until the side chooses another', async () => {
      await seated();
      const res = await svc.editTeam('p3', ROOM, 1, { captainId: 'p4' });
      expect(res.teamInfo).toEqual([
        { team: 0, name: null, color: 'red', captainId: HOST },
        { team: 1, name: null, color: 'blue', captainId: 'p4' },
      ]);
      expect(
        realtime.events('room:teams_changed').at(-1).payload,
      ).toMatchObject({ teams: res.teams, teamInfo: res.teamInfo });
      // The armband is p4's now: p3 may not hand it on, p4 may, the host always.
      expect(await code(svc.editTeam('p3', ROOM, 1, { captainId: 'p3' }))).toBe(
        'NOT_CAPTAIN',
      );
      await svc.editTeam('p4', ROOM, 1, { captainId: 'p3' });
      const byHost = await svc.editTeam(HOST, ROOM, 1, { captainId: 'p4' });
      expect(byHost.teamInfo[1].captainId).toBe('p4');
      expect(redis.client.expire).toHaveBeenCalledWith(
        `room:${ROOM}:team-info`,
        24 * 3600,
      );
    });

    it('a captain must be a player of that side', async () => {
      await seated();
      for (const captainId of ['p3', 'stranger']) {
        const err = await svc
          .editTeam(HOST, ROOM, 0, { captainId })
          .catch((e) => e);
        expect(err).toBeInstanceOf(BadRequestException);
        expect(err.response.details).toEqual([
          'captainId must be a player of that team',
        ]);
      }
    });

    it('a chosen captain who changes sides or leaves gives way to the first member', async () => {
      await seated();
      await svc.editTeam(HOST, ROOM, 0, { captainId: 'p2' });
      prisma.roomMember.findFirst.mockResolvedValue({ role: 'PLAYER' });
      const teams = await svc.setTeam('p2', ROOM, 1);
      expect(teams).toEqual({ [HOST]: 0, p2: 1, p3: 1, p4: 1 });
      expect(
        realtime.events('room:teams_changed').at(-1).payload.teamInfo,
      ).toEqual([
        { team: 0, name: null, color: 'red', captainId: HOST },
        { team: 1, name: null, color: 'blue', captainId: 'p2' },
      ]);
    });

    it('a side is named by its captain or the host; an empty name is the default again', async () => {
      await seated();
      const named = await svc.editTeam(HOST, ROOM, 0, {
        name: '  النسور   الذهبية ',
      });
      expect(named.teamInfo[0].name).toBe('النسور الذهبية');
      await svc.editTeam('p3', ROOM, 1, { name: 'Night Owls' });
      expect((await svc.storedTeamInfo(ROOM)).names).toEqual([
        'النسور الذهبية',
        'Night Owls',
      ]);
      expect(await code(svc.editTeam('p2', ROOM, 0, { name: 'x' }))).toBe(
        'NOT_CAPTAIN',
      );
      expect(await code(svc.editTeam('p4', ROOM, 1, { name: 'x' }))).toBe(
        'NOT_CAPTAIN',
      );
      for (const name of ['', '   ', null]) {
        await svc.editTeam(HOST, ROOM, 0, { name: 'again' });
        const cleared = await svc.editTeam(HOST, ROOM, 0, { name });
        expect(cleared.teamInfo[0].name).toBe(null);
      }
    });

    it('a name that is too long or against the content rules is refused and not stored', async () => {
      await seated();
      const long = await svc
        .editTeam(HOST, ROOM, 0, { name: 'x'.repeat(25) })
        .catch((e) => e);
      expect(long).toBeInstanceOf(BadRequestException);
      expect(long.response.details).toEqual([
        'name must be at most 24 characters',
      ]);
      const refused = await svc
        .editTeam(HOST, ROOM, 0, { name: 'إسرائيل' })
        .catch((e) => e);
      expect(refused).toBeInstanceOf(BadRequestException);
      expect(refused.response.code).toBe('CONTENT_POLICY');
      // The same rows the studio sends, pointing at the field.
      expect(refused.response.errors).toEqual([
        expect.objectContaining({
          path: 'name',
          rule: expect.any(String),
          code: expect.any(String),
          message: expect.any(String),
        }),
      ]);
      expect((await svc.storedTeamInfo(ROOM)).names).toEqual([null, null]);
      expect(realtime.events('room:teams_changed')).toHaveLength(0);
    });

    it('nothing about the sides changes in a closed room, in no room, or while a match runs', async () => {
      await seated();
      for (const call of [
        () => svc.editTeam(HOST, ROOM, 0, { name: 'x' }),
        () => svc.arrangeTeams(HOST, ROOM, 'shuffle'),
      ]) {
        lobby({ status: 'CLOSED' });
        expect(await code(call())).toBe('ROOM_NOT_FOUND');
        prisma.room.findUnique.mockResolvedValue(null);
        expect(await code(call())).toBe('ROOM_NOT_FOUND');
        lobby();
        await svc.setCurrentMatch(ROOM, 'm1');
        expect(await code(call())).toBe('MATCH_RUNNING');
        await svc.setCurrentMatch(ROOM, null);
      }
      expect(
        await code(svc.editTeam(HOST, ROOM, 2 as any, { name: 'x' })),
      ).toBe('BAD_REQUEST');
    });

    it('the host deals everyone a side at random, level or one apart', async () => {
      lobby();
      players(HOST, 'p2', 'p3', 'p4', 'p5');
      await svc.saveTeams(ROOM, { [HOST]: 0, gone: 1 });
      const res = await svc.arrangeTeams(HOST, ROOM, 'shuffle');
      expect(Object.keys(res.teams).sort()).toEqual(
        [HOST, 'p2', 'p3', 'p4', 'p5'].sort(),
      );
      const zero = Object.values(res.teams).filter((t) => t === 0).length;
      expect([2, 3]).toContain(zero);
      // The sides of members who left are not kept.
      expect(await svc.teamsOf(ROOM)).toEqual(res.teams);
      expect(res.teamInfo.map((t) => t.captainId).every(Boolean)).toBe(true);
      expect(
        realtime.events('room:teams_changed').at(-1).payload.teams,
      ).toEqual(res.teams);
    });

    it('the host takes everyone off their side', async () => {
      await seated();
      const res = await svc.arrangeTeams(HOST, ROOM, 'clear');
      expect(res.teams).toEqual({});
      expect(res.teamInfo.map((t) => t.captainId)).toEqual([null, null]);
      expect(await svc.teamsOf(ROOM)).toEqual({});
    });

    it('only the host arranges the sides, and only in those two ways', async () => {
      await seated();
      expect(await code(svc.arrangeTeams('p2', ROOM, 'shuffle'))).toBe(
        'NOT_HOST',
      );
      expect(await code(svc.arrangeTeams(HOST, ROOM, 'sort' as any))).toBe(
        'BAD_REQUEST',
      );
      expect(realtime.events('room:teams_changed')).toHaveLength(0);
    });

    it('the room state carries both sides’ names and captains', async () => {
      prisma.room.findUnique.mockResolvedValue(
        roomRow({
          members: [
            member(HOST, 'HOST'),
            member('p2', 'PLAYER'),
            member('s1', 'SPECTATOR'),
          ],
        }),
      );
      await svc.saveTeams(ROOM, { [HOST]: 0, p2: 1, s1: 1 });
      await redis.client.hset(`room:${ROOM}:team-info`, {
        'name:1': 'الصقور',
        'captain:1': 's1',
      });
      expect((await svc.state(ROOM)).teamInfo).toEqual([
        { team: 0, name: null, color: 'red', captainId: HOST },
        // A spectator leads nobody: the first player of the side does.
        { team: 1, name: 'الصقور', color: 'blue', captainId: 'p2' },
      ]);
    });
  });

  describe('Aflam: the actor is silent', () => {
    const asMember = (role: string | null, settings: object = {}) =>
      prisma.roomMember.findFirst.mockResolvedValue(
        role ? { role, room: { settings } } : null,
      );

    it('takes the microphone for a while and knows who has none', async () => {
      expect(await svc.silencedIn(ROOM)).toBe(null);
      await svc.silence(ROOM, 'u1', 163.2);
      expect(await svc.silencedIn(ROOM)).toBe('u1');
      expect(redis.client.set).toHaveBeenCalledWith(
        `room:${ROOM}:silenced`,
        'u1',
        'EX',
        164,
      );
      expect(calls.silence).toHaveBeenCalledWith(ROOM, 'u1');
      await svc.silence(ROOM, 'u1', 0);
      expect(redis.client.set).toHaveBeenLastCalledWith(
        `room:${ROOM}:silenced`,
        'u1',
        'EX',
        1,
      );
    });

    it('gives it back as the role and the room allow', async () => {
      await svc.silence(ROOM, 'u1', 60);
      asMember('PLAYER', { videoEnabled: true });
      await svc.unsilence(ROOM, 'u1');
      expect(await svc.silencedIn(ROOM)).toBe(null);
      asMember('SPECTATOR', { videoEnabled: true });
      await svc.unsilence(ROOM, 'u1');
      flags.set('video_rooms', false);
      asMember('PLAYER', { videoEnabled: true });
      await svc.unsilence(ROOM, 'u1');
      expect(calls.setPublish.mock.calls).toEqual([
        [ROOM, 'u1', { canPublish: true, video: true }],
        [ROOM, 'u1', { canPublish: false, video: true }],
        [ROOM, 'u1', { canPublish: true, video: false }],
      ]);
    });

    it('leaves another actor silent, and does nothing for a member who left', async () => {
      await svc.silence(ROOM, 'u2', 60);
      asMember(null);
      await svc.unsilence(ROOM, 'u1');
      expect(await svc.silencedIn(ROOM)).toBe('u2');
      expect(calls.setPublish).not.toHaveBeenCalled();
    });
  });

  describe('state', () => {
    it('splits players and spectators and marks connected members', async () => {
      prisma.room.findUnique.mockResolvedValue(
        roomRow({
          members: [
            member(HOST, 'HOST'),
            member('p2', 'PLAYER'),
            member('s1', 'SPECTATOR'),
          ],
        }),
      );
      await redis.client.sadd(`room:${ROOM}:connected`, 'p2');
      await redis.client.set(`room:${ROOM}:match`, 'm-1');
      const s = await svc.state(ROOM, 'p2');
      expect(s.players.map((p) => [p.userId, p.connected])).toEqual([
        [HOST, false],
        ['p2', true],
      ]);
      expect(s.spectators.map((p) => p.userId)).toEqual(['s1']);
      expect(s.me).toEqual({ role: 'PLAYER' });
      expect(s.room.currentMatchId).toBe('m-1');
      expect(s.room.settings).toEqual(DEFAULT_ROOM_SETTINGS);
      expect(s.scheduledRematch).toBeNull();
    });

    it('omits me for a non-member', async () => {
      prisma.room.findUnique.mockResolvedValue(roomRow());
      expect((await svc.state(ROOM, 'stranger')).me).toBeUndefined();
      expect((await svc.state(ROOM)).me).toBeUndefined();
    });

    it('keeps a private room code from anyone not in it', async () => {
      prisma.room.findUnique.mockResolvedValue(roomRow());
      expect((await svc.state(ROOM, 'stranger')).room.code).toBeNull();
      expect((await svc.state(ROOM, HOST)).room.code).toBe('ABC234');
      // The server's own reads (no viewer) keep it.
      expect((await svc.state(ROOM)).room.code).toBe('ABC234');
      prisma.room.findUnique.mockResolvedValue(
        roomRow({ visibility: 'PUBLIC' }),
      );
      expect((await svc.state(ROOM, 'stranger')).room.code).toBe('ABC234');
    });

    it('shows the waiting requests to the host only', async () => {
      prisma.room.findUnique.mockResolvedValue(
        roomRow({ members: [member(HOST, 'HOST'), member('p2', 'PLAYER')] }),
      );
      const waiting = [
        { id: 'jr1', createdAt: new Date(), user: { id: 'u5', name: 'U5' } },
      ];
      prisma.roomJoinRequest.findMany.mockResolvedValue(waiting);
      expect((await svc.state(ROOM, HOST)).joinRequests).toEqual(waiting);
      expect((await svc.state(ROOM, 'p2')).joinRequests).toEqual([]);
      expect(prisma.roomJoinRequest.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.roomJoinRequest.findMany.mock.calls[0][0].where).toEqual({
        roomId: ROOM,
        status: 'PENDING',
      });
    });

    it('is 404 for an unknown room', async () => {
      prisma.room.findUnique.mockResolvedValue(null);
      await expect(svc.state(ROOM)).rejects.toMatchObject({
        response: { code: 'ROOM_NOT_FOUND' },
      });
    });
  });

  describe('join', () => {
    const joinRoom = (over: Record<string, unknown> = {}) => {
      const row = roomRow(over);
      prisma.room.findUnique.mockResolvedValue(row);
      return row;
    };

    it.each([null, 'CLOSED'])('is 404 when the room is %s', async (s) => {
      prisma.room.findUnique.mockResolvedValue(
        s ? roomRow({ status: s }) : null,
      );
      await expect(svc.join('u1', ROOM)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('is idempotent for an existing member', async () => {
      joinRoom({ members: [member(HOST, 'HOST'), member('u1', 'PLAYER')] });
      await svc.join('u1', ROOM);
      expect(prisma.roomMember.upsert).not.toHaveBeenCalled();
      expect(await redis.client.sismember(`room:${ROOM}:connected`, 'u1')).toBe(
        1,
      );
    });

    it('refuses a newcomer when a block stands with someone in the room', async () => {
      joinRoom({ visibility: 'PUBLIC' });
      prisma.friendship.findFirst.mockResolvedValue({ id: 'f1' });
      await expect(svc.join('u1', ROOM)).rejects.toMatchObject({
        response: { code: 'ROOM_UNAVAILABLE' },
      });
      // Either side's block counts, and only active members are asked about.
      const where = prisma.friendship.findFirst.mock.calls[0][0].where;
      expect(where.status).toBe('BLOCKED');
      expect(where.OR).toEqual([
        { requesterId: 'u1', addresseeId: { in: [HOST] } },
        { addresseeId: 'u1', requesterId: { in: [HOST] } },
      ]);
      expect(prisma.roomMember.upsert).not.toHaveBeenCalled();
    });

    it('admits a newcomer with no block in the room', async () => {
      joinRoom({ visibility: 'PUBLIC' });
      prisma.friendship.findFirst.mockResolvedValue(null);
      await svc.join('u1', ROOM);
      expect(prisma.roomMember.upsert).toHaveBeenCalled();
    });

    it('never turns away a member already in the room', async () => {
      joinRoom({ members: [member(HOST, 'HOST'), member('u1', 'PLAYER')] });
      prisma.friendship.findFirst.mockResolvedValue({ id: 'f1' });
      await svc.join('u1', ROOM);
      expect(prisma.friendship.findFirst).not.toHaveBeenCalled();
    });

    it('refuses a private room without a code', async () => {
      joinRoom();
      await expect(svc.join('u1', ROOM)).rejects.toMatchObject({
        response: { code: 'ROOM_PRIVATE' },
      });
    });

    it.each(['PENDING', 'REJECTED', 'CANCELLED', 'EXPIRED'])(
      'a %s request does not open a private room',
      async (status) => {
        joinRoom();
        prisma.roomJoinRequest.findUnique.mockResolvedValue({ status });
        await expect(svc.join('u1', ROOM)).rejects.toMatchObject({
          response: { code: 'ROOM_PRIVATE' },
        });
      },
    );

    it('an approved request opens a private room without the code', async () => {
      joinRoom();
      prisma.roomJoinRequest.findUnique.mockResolvedValue({
        status: 'APPROVED',
      });
      await svc.join('u1', ROOM);
      expect(prisma.roomMember.upsert).toHaveBeenCalled();
      expect(prisma.roomJoinRequest.findUnique.mock.calls[0][0].where).toEqual({
        roomId_userId: { roomId: ROOM, userId: 'u1' },
      });
    });

    it('admits with the room code in any case', async () => {
      joinRoom();
      await svc.join('u1', ROOM, 'abc234');
      expect(prisma.roomMember.upsert.mock.calls[0][0].create).toEqual({
        roomId: ROOM,
        userId: 'u1',
        role: 'PLAYER',
      });
      expect(prisma.invite.findUnique).not.toHaveBeenCalled();
    });

    it('admits anyone to a public room', async () => {
      joinRoom({ visibility: 'PUBLIC' });
      await svc.join('u1', ROOM);
      expect(prisma.roomMember.upsert).toHaveBeenCalled();
      expect(prisma.room.update).toHaveBeenCalled();
    });

    describe('with an invite code', () => {
      // Evaluates the UPDATE's WHERE against the stored row, as Postgres would.
      const stored = (row: ReturnType<typeof invite> | null) => {
        prisma.invite.findUnique.mockResolvedValue(row);
        prisma.invite.updateMany.mockImplementation(({ where }: any) =>
          Promise.resolve({
            count:
              row &&
              row.id === where.id &&
              row.expiresAt > where.expiresAt.gt &&
              row.uses < where.uses.lt
                ? 1
                : 0,
          }),
        );
      };

      beforeEach(() => joinRoom());

      it('consumes a valid invite with one conditional update', async () => {
        stored(invite());
        await svc.join('u1', ROOM, 'invcode1');
        expect(prisma.invite.findUnique.mock.calls[0][0].where).toEqual({
          code: 'INVCODE1',
        });
        const call = prisma.invite.updateMany.mock.calls[0][0];
        expect(call.where).toMatchObject({
          id: 'inv-1',
          uses: { lt: 50 },
          expiresAt: { gt: expect.any(Date) },
        });
        expect(call.data).toMatchObject({ uses: { increment: 1 } });
        expect(prisma.invite.update).not.toHaveBeenCalled();
        expect(prisma.roomMember.upsert).toHaveBeenCalled();
      });

      it('admits the addressee of a personal invite', async () => {
        stored(invite({ toUserId: 'u1' }));
        await svc.join('u1', ROOM, 'INVCODE1');
        expect(prisma.roomMember.upsert).toHaveBeenCalled();
      });

      it('refuses a personal invite to anyone but its addressee', async () => {
        stored(invite({ toUserId: 'someone-else' }));
        await expect(svc.join('u1', ROOM, 'INVCODE1')).rejects.toMatchObject({
          response: { code: 'ROOM_PRIVATE' },
        });
        expect(prisma.invite.updateMany).not.toHaveBeenCalled();
        expect(prisma.invite.update).not.toHaveBeenCalled();
        expect(prisma.roomMember.upsert).not.toHaveBeenCalled();
      });

      it('refuses when a concurrent join used the last slot', async () => {
        prisma.invite.findUnique.mockResolvedValue(
          invite({ uses: 0, maxUses: 1 }),
        );
        prisma.invite.updateMany.mockResolvedValue({ count: 0 });
        await expect(svc.join('u1', ROOM, 'INVCODE1')).rejects.toMatchObject({
          response: { code: 'ROOM_PRIVATE' },
        });
        expect(prisma.roomMember.upsert).not.toHaveBeenCalled();
      });

      it.each([
        ['unknown', null],
        ['for another room', invite({ roomId: 'room-2' })],
        ['expired', invite({ expiresAt: new Date(Date.now() - 1000) })],
        ['used up', invite({ uses: 50, maxUses: 50 })],
      ])('refuses an %s invite', async (_label, row) => {
        stored(row);
        await expect(svc.join('u1', ROOM, 'INVCODE1')).rejects.toBeInstanceOf(
          ForbiddenException,
        );
        expect(prisma.invite.update).not.toHaveBeenCalled();
        expect(prisma.roomMember.upsert).not.toHaveBeenCalled();
      });
    });

    it('seats a late joiner as spectator when the room is full', async () => {
      joinRoom({
        visibility: 'PUBLIC',
        settings: { maxPlayers: 2 },
        members: [member(HOST, 'HOST'), member('p2', 'PLAYER')],
      });
      await svc.join('u1', ROOM);
      expect(prisma.roomMember.upsert.mock.calls[0][0].create.role).toBe(
        'SPECTATOR',
      );
    });

    it('seats players past twelve in a room with no limit, up to the server ceiling', async () => {
      const crowd = (n: number) => [
        member(HOST, 'HOST'),
        ...Array.from({ length: n - 1 }, (_, i) => member(`p${i}`, 'PLAYER')),
      ];
      joinRoom({
        visibility: 'PUBLIC',
        settings: { maxPlayers: null },
        members: crowd(DEFAULT_ROOM_PLAYER_CEILING - 1),
      });
      await svc.join('u1', ROOM);
      expect(prisma.roomMember.upsert.mock.calls[0][0].create.role).toBe(
        'PLAYER',
      );
      joinRoom({
        visibility: 'PUBLIC',
        settings: { maxPlayers: null },
        members: crowd(DEFAULT_ROOM_PLAYER_CEILING),
      });
      await svc.join('u2', ROOM);
      expect(prisma.roomMember.upsert.mock.calls[1][0].create.role).toBe(
        'SPECTATOR',
      );
      expect(prisma.clientEvent.create).toHaveBeenCalledTimes(1);
      expect(prisma.clientEvent.create).toHaveBeenCalledWith({
        data: {
          userId: HOST,
          name: 'srv.room_seats_full',
          props: {
            roomId: ROOM,
            seats: DEFAULT_ROOM_PLAYER_CEILING,
            noLimit: true,
          },
          ts: expect.any(Date),
        },
      });
    });

    it('seats a joiner as spectator during a match without late join', async () => {
      joinRoom({
        visibility: 'PUBLIC',
        status: 'IN_MATCH',
        settings: { allowLateJoin: false },
      });
      await svc.join('u1', ROOM);
      expect(prisma.roomMember.upsert.mock.calls[0][0].create.role).toBe(
        'SPECTATOR',
      );
    });

    it('admits a late joiner as player when late join is allowed', async () => {
      joinRoom({ visibility: 'PUBLIC', status: 'IN_MATCH' });
      await svc.join('u1', ROOM);
      expect(prisma.roomMember.upsert.mock.calls[0][0].create.role).toBe(
        'PLAYER',
      );
    });

    it('is ROOM_FULL when the spectator seats are taken too', async () => {
      joinRoom({
        visibility: 'PUBLIC',
        settings: { maxPlayers: 2, maxSpectators: 1 },
        members: [
          member(HOST, 'HOST'),
          member('p2', 'PLAYER'),
          member('s1', 'SPECTATOR'),
        ],
      });
      await expect(svc.join('u1', ROOM)).rejects.toMatchObject({
        response: { code: 'ROOM_FULL' },
      });
    });
  });

  describe('leave and host migration', () => {
    it('marks a non-host member as left', async () => {
      prisma.room.findUnique.mockResolvedValue({
        hostUserId: HOST,
        status: 'LOBBY',
      });
      await redis.client.sadd(`room:${ROOM}:connected`, 'u1');
      await expect(svc.leave('u1', ROOM)).resolves.toEqual({ left: true });
      expect(prisma.roomMember.updateMany.mock.calls[0][0].where).toEqual({
        roomId: ROOM,
        userId: 'u1',
        leftAt: null,
      });
      expect(await redis.client.sismember(`room:${ROOM}:connected`, 'u1')).toBe(
        0,
      );
    });

    it('takes a leaving member out of the call', async () => {
      prisma.room.findUnique.mockResolvedValue({
        hostUserId: HOST,
        status: 'LOBBY',
      });
      await svc.leave('u1', ROOM);
      expect(calls.remove).toHaveBeenCalledWith(ROOM, 'u1');
    });

    it('is a no-op for an unknown room', async () => {
      prisma.room.findUnique.mockResolvedValue(null);
      await expect(svc.leave('u1', ROOM)).resolves.toEqual({ left: true });
      expect(prisma.roomMember.updateMany).not.toHaveBeenCalled();
      expect(calls.remove).not.toHaveBeenCalled();
    });

    it('hands the host role to the earliest connected player', async () => {
      prisma.room.findUnique.mockResolvedValue({
        hostUserId: HOST,
        status: 'LOBBY',
      });
      prisma.roomMember.findMany.mockResolvedValue([
        { userId: 'offline-early' },
        { userId: 'online-late' },
      ]);
      await redis.client.sadd(`room:${ROOM}:connected`, 'online-late');
      await expect(svc.leave(HOST, ROOM)).resolves.toEqual({
        left: true,
        newHostUserId: 'online-late',
      });
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.room.update.mock.calls[0][0]).toEqual({
        where: { id: ROOM },
        data: { hostUserId: 'online-late' },
      });
      expect(realtime.events('room:host_changed')[0].payload).toMatchObject({
        hostUserId: 'online-late',
      });
    });

    it('falls back to the earliest player when nobody is connected', async () => {
      prisma.roomMember.findMany.mockResolvedValue([
        { userId: 'a' },
        { userId: 'b' },
      ]);
      await expect(svc.migrateHost(ROOM)).resolves.toBe('a');
    });

    it('closes the room when nobody is left', async () => {
      prisma.roomMember.findMany.mockResolvedValue([]);
      await expect(svc.migrateHost(ROOM)).resolves.toBeNull();
      expect(prisma.room.update.mock.calls[0][0].data.status).toBe('CLOSED');
      expect(realtime.events('room:closed')).toHaveLength(1);
    });
  });

  describe('rematch countdown', () => {
    const PENDING = {
      afterMatchId: 'm-1',
      quizId: 'quiz-1',
      modeId: 'mode-1',
      difficulty: 'MEDIUM' as const,
      startsAt: Date.now() + 20_000,
    };
    const cancelled = () =>
      realtime
        .events('room:rematch_cancelled')
        .map((e: any) => e.payload.reason);
    const arrange = (connected: string[], members: string[]) => {
      prisma.room.findUnique.mockResolvedValue({
        hostUserId: HOST,
        status: 'OPEN',
      });
      prisma.roomMember.findMany.mockResolvedValue(
        members.map((userId) => ({ userId })),
      );
      for (const u of connected)
        void redis.client.sadd(`room:${ROOM}:connected`, u);
    };

    it('shows in the room state until it is claimed', async () => {
      await svc.setPendingRematch(ROOM, PENDING);
      prisma.room.findUnique.mockResolvedValue(roomRow());
      expect((await svc.state(ROOM)).scheduledRematch).toEqual(PENDING);
      await expect(svc.takePendingRematch(ROOM, 'other')).resolves.toBe(false);
      await expect(svc.takePendingRematch(ROOM, 'm-1')).resolves.toBe(true);
      await expect(svc.takePendingRematch(ROOM, 'm-1')).resolves.toBe(false);
      expect((await svc.state(ROOM)).scheduledRematch).toBeNull();
    });

    it('cancelling broadcasts once and leaves nothing for the job', async () => {
      await svc.setPendingRematch(ROOM, PENDING);
      await expect(svc.cancelPendingRematch(ROOM, 'disabled')).resolves.toBe(
        true,
      );
      await expect(svc.cancelPendingRematch(ROOM, 'disabled')).resolves.toBe(
        false,
      );
      expect(cancelled()).toEqual(['disabled']);
      await expect(svc.takePendingRematch(ROOM, 'm-1')).resolves.toBe(false);
    });

    it('turning autoRematch off cancels the countdown at once', async () => {
      await svc.setPendingRematch(ROOM, PENDING);
      prisma.room.findUnique.mockResolvedValue({
        hostUserId: HOST,
        status: 'OPEN',
        settings: { autoRematch: true },
        visibility: 'PRIVATE',
      });
      await svc.updateSettings(HOST, ROOM, { autoRematch: false });
      expect(cancelled()).toEqual(['disabled']);
      expect(await svc.pendingRematch(ROOM)).toBeNull();
    });

    it('does nothing without a countdown', async () => {
      await expect(svc.onMemberGoneDuringRematch(ROOM, HOST)).resolves.toBe(
        null,
      );
      expect(prisma.room.findUnique).not.toHaveBeenCalled();
    });

    it('a guest leaving keeps it while two players remain', async () => {
      await svc.setPendingRematch(ROOM, PENDING);
      arrange([HOST, 'p2'], [HOST, 'p2', 'p3']);
      await svc.onMemberGoneDuringRematch(ROOM, 'p3');
      expect(cancelled()).toEqual([]);
    });

    it('stops it when fewer than two players remain', async () => {
      await svc.setPendingRematch(ROOM, PENDING);
      arrange([HOST, 'p2'], [HOST, 'p2']);
      await svc.onMemberGoneDuringRematch(ROOM, 'p2');
      expect(cancelled()).toEqual(['not_enough_players']);
    });

    it('a host who drops hands over and the countdown goes on', async () => {
      await svc.setPendingRematch(ROOM, PENDING);
      arrange(['p2', 'p3'], [HOST, 'p2', 'p3']);
      await expect(svc.onMemberGoneDuringRematch(ROOM, HOST)).resolves.toBe(
        'p2',
      );
      expect(realtime.events('room:host_changed')[0].payload).toMatchObject({
        hostUserId: 'p2',
      });
      expect(cancelled()).toEqual([]);
      expect(await svc.pendingRematch(ROOM)).toEqual(PENDING);
    });

    it('stops it as host_away when nobody connected can take over', async () => {
      await svc.setPendingRematch(ROOM, PENDING);
      arrange([], [HOST, 'p2']);
      await expect(svc.onMemberGoneDuringRematch(ROOM, HOST)).resolves.toBe(
        null,
      );
      expect(cancelled()).toEqual(['host_away']);
      expect(realtime.events('room:host_changed')).toHaveLength(0);
      expect(prisma.room.update).not.toHaveBeenCalled();
    });

    it('a host who leaves reports the player who took over', async () => {
      await svc.setPendingRematch(ROOM, PENDING);
      arrange([HOST, 'p2', 'p3'], ['p2', 'p3']);
      await expect(svc.leave(HOST, ROOM)).resolves.toEqual({
        left: true,
        newHostUserId: 'p2',
      });
      expect(realtime.events('room:host_changed')).toHaveLength(1);
      expect(cancelled()).toEqual([]);
    });
  });

  describe('host actions', () => {
    const hostRoom = (over: Record<string, unknown> = {}) =>
      prisma.room.findUnique.mockResolvedValue({
        hostUserId: HOST,
        status: 'LOBBY',
        settings: {},
        visibility: 'PRIVATE',
        ...over,
      });

    it('assertHost is 404 for a closed room and 403 for a non-host', async () => {
      hostRoom({ status: 'CLOSED' });
      await expect(svc.assertHost(HOST, ROOM)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      hostRoom();
      await expect(svc.assertHost('u1', ROOM)).rejects.toMatchObject({
        response: { code: 'NOT_HOST' },
      });
    });

    it('updateSettings merges, saves and broadcasts', async () => {
      hostRoom({ settings: { maxPlayers: 4 } });
      const s = await svc.updateSettings(HOST, ROOM, {
        allowLateJoin: false,
      });
      expect(s).toMatchObject({ maxPlayers: 4, allowLateJoin: false });
      expect(prisma.room.update.mock.calls[0][0].data.lang).toBe('ar-EG');
      expect(realtime.events('room:settings_changed')[0].payload).toMatchObject(
        { settings: s },
      );
    });

    it('updateSettings keeps the lobby preview keys and null clears them', async () => {
      hostRoom({ settings: { nextQuizId: 'quiz-9' } });
      const s = await svc.updateSettings(HOST, ROOM, { nextModeId: 'party' });
      expect(s).toMatchObject({ nextQuizId: 'quiz-9', nextModeId: 'party' });
      hostRoom({ settings: { nextQuizId: 'quiz-9', nextModeId: 'party' } });
      const cleared = await svc.updateSettings(HOST, ROOM, {
        nextQuizId: null,
      });
      expect(cleared.nextQuizId).toBeNull();
      expect(cleared.nextModeId).toBe('party');
      hostRoom();
      await expect(
        svc.updateSettings(HOST, ROOM, { nextQuizId: 'x'.repeat(65) }),
      ).rejects.toMatchObject({ response: { code: 'INVALID_ROOM_SETTINGS' } });
    });

    it('updateSettings keeps public rooms audio-only', async () => {
      hostRoom({ visibility: 'PUBLIC' });
      const s = await svc.updateSettings(HOST, ROOM, {
        videoEnabled: true,
      });
      expect(s.videoEnabled).toBe(false);
    });

    it('updateSettings to no limit turns video off and a later limit can turn it back on', async () => {
      entitlements.limitsFor.mockResolvedValue({ maxPlayers: null });
      hostRoom({ settings: { maxPlayers: 6, videoEnabled: true } });
      const open = await svc.updateSettings(HOST, ROOM, { maxPlayers: null });
      expect(open).toMatchObject({ maxPlayers: null, videoEnabled: false });
      hostRoom({ settings: open });
      const capped = await svc.updateSettings(HOST, ROOM, {
        maxPlayers: 10,
        videoEnabled: true,
      });
      expect(capped).toMatchObject({ maxPlayers: 10, videoEnabled: true });
    });

    it('updateSettings leaves the size alone when the patch does not name it', async () => {
      entitlements.limitsFor.mockResolvedValue({ maxPlayers: null });
      hostRoom({ settings: { maxPlayers: null, videoEnabled: false } });
      const s = await svc.updateSettings(HOST, ROOM, { allowLateJoin: false });
      expect(s.maxPlayers).toBeNull();
    });

    it('kick refuses the host and notifies the room and the user', async () => {
      hostRoom();
      await expect(svc.kick(HOST, ROOM, HOST)).rejects.toMatchObject({
        response: { code: 'CANNOT_KICK_SELF' },
      });
      await expect(svc.kick(HOST, ROOM, 'u1')).resolves.toEqual({
        kicked: true,
      });
      expect(realtime.events('room:player_left')[0].payload).toMatchObject({
        userId: 'u1',
        kicked: true,
      });
      expect(realtime.events('room:kicked')[0]).toMatchObject({
        to: 'user:u1',
        payload: { roomId: ROOM },
      });
      expect(calls.remove).toHaveBeenCalledTimes(1);
      expect(calls.remove).toHaveBeenCalledWith(ROOM, 'u1');
      // An approval would let them straight back in.
      expect(prisma.roomJoinRequest.updateMany).toHaveBeenCalledWith({
        where: {
          roomId: ROOM,
          userId: 'u1',
          status: { in: ['PENDING', 'APPROVED'] },
        },
        data: {
          status: 'REJECTED',
          decidedById: HOST,
          decidedAt: expect.any(Date),
        },
      });
    });

    it('promote to player is refused when the room is full', async () => {
      hostRoom({ settings: { maxPlayers: 2 } });
      prisma.roomMember.count.mockResolvedValue(2);
      await expect(
        svc.promote(HOST, ROOM, 'u1', 'PLAYER'),
      ).rejects.toMatchObject({ response: { code: 'ROOM_FULL' } });
    });

    it('promote in a room with no limit stops at the server ceiling', async () => {
      const ceiling = new RoomService(
        prisma as never,
        redis as never,
        flags as never,
        new JsonSchemaService(),
        realtime as never,
        entitlements as never,
        push as never,
        calls as never,
        { dressOf: jest.fn().mockResolvedValue(null) } as never,
        makeConfig({ ROOM_PLAYER_CEILING: 20 }) as never,
      );
      hostRoom({ settings: { maxPlayers: null } });
      prisma.roomMember.count.mockResolvedValue(19);
      await expect(
        ceiling.promote(HOST, ROOM, 'u1', 'PLAYER'),
      ).resolves.toEqual({ role: 'PLAYER' });
      prisma.roomMember.count.mockResolvedValue(20);
      await expect(
        ceiling.promote(HOST, ROOM, 'u1', 'PLAYER'),
      ).rejects.toMatchObject({ response: { code: 'ROOM_FULL' } });
    });

    it('promote changes the role and broadcasts it', async () => {
      hostRoom();
      prisma.roomMember.count.mockResolvedValue(1);
      await expect(svc.promote(HOST, ROOM, 'u1', 'PLAYER')).resolves.toEqual({
        role: 'PLAYER',
      });
      await svc.promote(HOST, ROOM, 'u1', 'SPECTATOR');
      expect(prisma.roomMember.count).toHaveBeenCalledTimes(1);
      expect(
        realtime.events('room:role_changed').map((e: any) => e.payload.role),
      ).toEqual(['PLAYER', 'SPECTATOR']);
    });

    it('promote changes what the member may publish in the call', async () => {
      hostRoom({ settings: { videoEnabled: true } });
      prisma.roomMember.count.mockResolvedValue(1);
      await svc.promote(HOST, ROOM, 'u1', 'PLAYER');
      await svc.promote(HOST, ROOM, 'u1', 'SPECTATOR');
      expect(calls.setPublish.mock.calls).toEqual([
        [ROOM, 'u1', { canPublish: true, video: true }],
        [ROOM, 'u1', { canPublish: false, video: true }],
      ]);
    });

    it('promote keeps an audio-only room audio-only', async () => {
      hostRoom({ settings: { videoEnabled: false } });
      prisma.roomMember.count.mockResolvedValue(1);
      await svc.promote(HOST, ROOM, 'u1', 'PLAYER');
      flags.set('video_rooms', false);
      hostRoom({ settings: { videoEnabled: true } });
      await svc.promote(HOST, ROOM, 'u1', 'PLAYER');
      expect(calls.setPublish.mock.calls.map((c) => c[2].video)).toEqual([
        false,
        false,
      ]);
    });

    it('close marks the room closed and clears its live keys', async () => {
      await redis.client.set(`room:${ROOM}:match`, 'm');
      await expect(svc.close(ROOM)).resolves.toEqual({ closed: true });
      expect(prisma.room.update.mock.calls[0][0].data).toMatchObject({
        status: 'CLOSED',
        closedAt: expect.any(Date),
      });
      expect(await svc.currentMatchId(ROOM)).toBeNull();
      expect(calls.close).toHaveBeenCalledWith(ROOM);
    });

    it('setStatus never reopens a closed room', async () => {
      await svc.setStatus(ROOM, 'IN_MATCH');
      expect(prisma.room.updateMany.mock.calls[0][0].where).toEqual({
        id: ROOM,
        status: { not: 'CLOSED' },
      });
    });
  });

  describe('reactions', () => {
    beforeEach(() => {
      flags.isExplicitlyEnabled.mockImplementation(
        (k: string) => k === 'reactions',
      );
    });

    const inRoom = (ids: string[], over: Record<string, unknown> = {}) =>
      prisma.room.findUnique.mockResolvedValue({
        status: 'OPEN',
        settings: {},
        members: ids.map((userId) => ({ userId })),
        ...over,
      });

    it('goes to the room with who threw it and at whom', async () => {
      inRoom(['u1', 'u2']);
      expect(await svc.react('u1', ROOM, 'tomato', 'u2')).toEqual({
        sent: true,
      });
      expect(realtime.events('room:reaction')[0].payload).toEqual({
        userId: 'u1',
        toUserId: 'u2',
        kind: 'tomato',
        serverNow: expect.any(Number),
      });
      inRoom(['u1']);
      await svc.react('u1', ROOM, 'heart', null);
      expect(realtime.events('room:reaction')[1].payload).toMatchObject({
        toUserId: null,
        kind: 'heart',
      });
    });

    it('is refused when the host or the switch turned it off', async () => {
      inRoom(['u1'], { settings: { reactions: false } });
      await expect(svc.react('u1', ROOM, 'laugh', null)).rejects.toMatchObject({
        response: { code: 'REACTIONS_OFF' },
      });
      inRoom(['u1']);
      flags.isExplicitlyEnabled.mockReturnValue(false);
      await expect(svc.react('u1', ROOM, 'laugh', null)).rejects.toMatchObject({
        response: { code: 'REACTIONS_OFF' },
      });
      expect(realtime.events('room:reaction')).toHaveLength(0);
    });

    it('is for members only, and not in a closed room', async () => {
      inRoom(['u2']);
      await expect(svc.react('u1', ROOM, 'heart', 'u2')).rejects.toMatchObject({
        response: { code: 'ROOM_UNAVAILABLE' },
      });
      inRoom(['u1'], { status: 'CLOSED' });
      await expect(svc.react('u1', ROOM, 'heart', null)).rejects.toMatchObject({
        response: { code: 'ROOM_NOT_FOUND' },
      });
    });

    it('reaches neither someone who left nor someone blocked, without saying why', async () => {
      inRoom(['u1']);
      expect(await svc.react('u1', ROOM, 'tomato', 'u2')).toEqual({
        sent: false,
      });
      inRoom(['u1', 'u2']);
      prisma.friendship.findFirst.mockResolvedValue({ id: 'f1' });
      expect(await svc.react('u1', ROOM, 'tomato', 'u2')).toEqual({
        sent: false,
      });
      expect(realtime.events('room:reaction')).toHaveLength(0);
    });
  });

  describe('live keys', () => {
    it('setCurrentMatch stores with a TTL and clears with null', async () => {
      await svc.setCurrentMatch(ROOM, 'm-1');
      expect(redis.client.set).toHaveBeenCalledWith(
        `room:${ROOM}:match`,
        'm-1',
        'EX',
        6 * 3600,
      );
      expect(await svc.currentMatchId(ROOM)).toBe('m-1');
      await svc.setCurrentMatch(ROOM, null);
      expect(await svc.currentMatchId(ROOM)).toBeNull();
    });

    it('markConnected adds with a TTL and removes', async () => {
      await svc.markConnected(ROOM, 'u1', true);
      expect(redis.client.expire).toHaveBeenCalledWith(
        `room:${ROOM}:connected`,
        24 * 3600,
      );
      expect([...(await svc.connectedSet(ROOM))]).toEqual(['u1']);
      await svc.markConnected(ROOM, 'u1', false);
      expect((await svc.connectedSet(ROOM)).size).toBe(0);
    });

    it('the last member to go starts the wait of an empty room', async () => {
      await svc.markConnected(ROOM, 'u1', true);
      await svc.markConnected(ROOM, 'u2', true);
      await svc.markConnected(ROOM, 'u1', false);
      expect(await svc.emptySince(ROOM)).toBeNull();
      const before = Date.now();
      await svc.markConnected(ROOM, 'u2', false);
      expect(await svc.emptySince(ROOM)).toBeGreaterThanOrEqual(before);
      expect(redis.client.set).toHaveBeenCalledWith(
        `room:${ROOM}:empty-at`,
        expect.any(Number),
        'EX',
        24 * 3600,
      );
    });

    it('a member who came back and goes again moves the wait; a room found empty keeps its record', async () => {
      await redis.client.set(`room:${ROOM}:empty-at`, '1000');
      await svc.markEmpty(ROOM, 5000);
      expect(await svc.emptySince(ROOM)).toBe(1000);
      await svc.markConnected(ROOM, 'u1', true);
      await svc.markConnected(ROOM, 'u1', false);
      expect(await svc.emptySince(ROOM)).toBeGreaterThan(5000);
    });

    it('markEmpty records a room nothing recorded, and close forgets it', async () => {
      expect(await svc.emptySince(ROOM)).toBeNull();
      await svc.markEmpty(ROOM, 5000);
      expect(await svc.emptySince(ROOM)).toBe(5000);
      await svc.close(ROOM);
      expect(await svc.emptySince(ROOM)).toBeNull();
    });

    it('counts the connected members of several rooms', async () => {
      await svc.markConnected('r1', 'a', true);
      await svc.markConnected('r1', 'b', true);
      expect(await svc.connectedCounts(['r1', 'r2'])).toEqual(
        new Map([
          ['r1', 2],
          ['r2', 0],
        ]),
      );
      expect((await svc.connectedCounts([])).size).toBe(0);
    });
  });

  describe('home list and join requests', () => {
    const NOW = Date.parse('2026-12-17T12:00:00Z');

    it('lobbyAccess says what the viewer can do', () => {
      const at = (ms: number) => new Date(NOW - ms);
      expect(lobbyAccess('PUBLIC', false, undefined, NOW)).toBe('OPEN');
      expect(lobbyAccess('PRIVATE', true, undefined, NOW)).toBe('MEMBER');
      expect(lobbyAccess('PUBLIC', true, undefined, NOW)).toBe('MEMBER');
      expect(lobbyAccess('PRIVATE', false, undefined, NOW)).toBe('REQUEST');
      for (const status of ['PENDING', 'APPROVED'] as const)
        expect(
          lobbyAccess('PRIVATE', false, { status, decidedAt: null }, NOW),
        ).toBe(status);
      expect(
        lobbyAccess(
          'PRIVATE',
          false,
          { status: 'REJECTED', decidedAt: at(60_000) },
          NOW,
        ),
      ).toBe('REJECTED');
      expect(
        lobbyAccess(
          'PRIVATE',
          false,
          { status: 'REJECTED', decidedAt: at(JOIN_REQUEST_COOLDOWN_MS + 1) },
          NOW,
        ),
      ).toBe('REQUEST');
      for (const status of ['CANCELLED', 'EXPIRED'] as const)
        expect(
          lobbyAccess('PRIVATE', false, { status, decidedAt: null }, NOW),
        ).toBe('REQUEST');
    });

    describe('lobby', () => {
      const listed = (over: Record<string, unknown> = {}) => ({
        id: 'r1',
        code: '123456',
        title: 'Room',
        lang: 'ar-EG',
        visibility: 'PRIVATE',
        status: 'LOBBY',
        settings: {},
        host: { id: HOST, name: 'Host' },
        _count: { members: 3 },
        members: [],
        joinRequests: [],
        ...over,
      });

      it('is off until room_lobby is turned on', async () => {
        await expect(svc.lobby('u1')).rejects.toMatchObject({
          response: { code: 'ROOM_LOBBY_OFF' },
        });
        expect(prisma.room.findMany).not.toHaveBeenCalled();
      });

      it('lists public rooms and listed private ones, never a private code', async () => {
        flags.set('room_lobby', true);
        prisma.friendship.findMany.mockResolvedValue([]);
        prisma.room.findMany.mockResolvedValue([
          listed(),
          listed({ id: 'r2', visibility: 'PUBLIC', code: '654321' }),
          listed({
            id: 'r3',
            members: [{ role: 'PLAYER' }],
          }),
          listed({
            id: 'r4',
            joinRequests: [{ status: 'PENDING', decidedAt: null }],
          }),
        ]);
        const page = await svc.lobby('u1', 'ar-EG');
        expect(
          page.items.map((r) => [r.id, r.code, r.access, r.members]),
        ).toEqual([
          ['r1', null, 'REQUEST', 3],
          ['r2', '654321', 'OPEN', 3],
          ['r3', null, 'MEMBER', 3],
          ['r4', null, 'PENDING', 3],
        ]);
        expect(page.items[0].settings).toEqual(DEFAULT_ROOM_SETTINGS);
        expect(page.nextCursor).toBeNull();
        const where = prisma.room.findMany.mock.calls[0][0].where;
        expect(where).toEqual({
          status: { not: 'CLOSED' },
          OR: [
            { visibility: 'PUBLIC' },
            { visibility: 'PRIVATE', listed: true },
          ],
          host: { isBanned: false },
          lang: 'ar-EG',
          // A pinned room nobody is in is not a room to walk into.
          members: { some: { leftAt: null } },
        });
      });

      it('leaves out the rooms of hosts blocked either way, and pages', async () => {
        flags.set('room_lobby', true);
        prisma.friendship.findMany.mockResolvedValue([
          { requesterId: 'u1', addresseeId: 'h2' },
          { requesterId: 'h3', addresseeId: 'u1' },
        ]);
        prisma.room.findMany.mockResolvedValue([
          listed({ id: 'a' }),
          listed({ id: 'b' }),
          listed({ id: 'c' }),
        ]);
        const page = await svc.lobby('u1', undefined, 'z', 2);
        expect(page.items.map((r) => r.id)).toEqual(['a', 'b']);
        expect(page.nextCursor).toBe('b');
        const args = prisma.room.findMany.mock.calls[0][0];
        expect(args.where.hostUserId).toEqual({ notIn: ['h2', 'h3'] });
        expect(args).toMatchObject({ take: 3, cursor: { id: 'z' }, skip: 1 });
      });
    });

    describe('requestJoin', () => {
      const target = (over: Record<string, unknown> = {}) =>
        prisma.room.findUnique.mockResolvedValue({
          id: ROOM,
          status: 'LOBBY',
          visibility: 'PRIVATE',
          listed: true,
          hostUserId: HOST,
          members: [{ userId: HOST }],
          ...over,
        });
      const created = {
        id: 'jr1',
        status: 'PENDING',
        createdAt: new Date(),
        decidedAt: null,
        user: { id: 'u1', name: 'Mona', username: null, avatarUrl: null },
      };

      beforeEach(() => {
        flags.set('room_lobby', true);
        prisma.friendship.findFirst.mockResolvedValue(null);
        prisma.roomJoinRequest.findUnique.mockResolvedValue(null);
        prisma.roomJoinRequest.upsert.mockResolvedValue(created);
        prisma.roomJoinRequest.count.mockResolvedValue(1);
      });

      it('is off with the flag', async () => {
        flags.set('room_lobby', false);
        await expect(svc.requestJoin('u1', ROOM)).rejects.toMatchObject({
          response: { code: 'ROOM_LOBBY_OFF' },
        });
      });

      it.each([
        ['an unknown room', null, 'ROOM_NOT_FOUND'],
        ['a closed room', { status: 'CLOSED' }, 'ROOM_NOT_FOUND'],
        [
          'a room the player is in',
          { members: [{ userId: HOST }, { userId: 'u1' }] },
          'ALREADY_IN_ROOM',
        ],
        ['a public room', { visibility: 'PUBLIC' }, 'JOIN_REQUEST_NOT_NEEDED'],
        ['an unlisted room', { listed: false }, 'ROOM_NOT_LISTED'],
      ])('refuses %s', async (_l, over, code) => {
        if (over === null) prisma.room.findUnique.mockResolvedValue(null);
        else target(over);
        await expect(svc.requestJoin('u1', ROOM)).rejects.toMatchObject({
          response: { code },
        });
        expect(prisma.roomJoinRequest.upsert).not.toHaveBeenCalled();
      });

      it('refuses a player blocked with someone in the room', async () => {
        target();
        prisma.friendship.findFirst.mockResolvedValue({ id: 'f1' });
        await expect(svc.requestJoin('u1', ROOM)).rejects.toMatchObject({
          response: { code: 'ROOM_UNAVAILABLE' },
        });
      });

      it('asks the host, by event when online', async () => {
        target();
        realtime.isOnline.mockResolvedValue(true);
        await expect(svc.requestJoin('u1', ROOM)).resolves.toEqual({
          request: {
            id: 'jr1',
            status: 'PENDING',
            createdAt: expect.any(Date),
            decidedAt: null,
          },
        });
        expect(realtime.events('room:join_request')).toEqual([
          {
            to: `user:${HOST}`,
            event: 'room:join_request',
            payload: {
              roomId: ROOM,
              request: {
                id: 'jr1',
                user: created.user,
                createdAt: expect.any(Date),
              },
              pending: 1,
              serverNow: expect.any(Number),
            },
          },
        ]);
        expect(push.send).not.toHaveBeenCalled();
      });

      it('pushes a host whose app is closed', async () => {
        target();
        await svc.requestJoin('u1', ROOM);
        expect(push.send).toHaveBeenCalledWith(HOST, {
          kind: 'join_request',
          vars: { name: 'Mona' },
          data: { roomId: ROOM, requestId: 'jr1' },
        });
      });

      it('asking again while waiting or approved changes nothing', async () => {
        target();
        for (const status of ['PENDING', 'APPROVED']) {
          prisma.roomJoinRequest.findUnique.mockResolvedValue({
            id: 'jr1',
            status,
          });
          await expect(svc.requestJoin('u1', ROOM)).resolves.toEqual({
            request: { id: 'jr1', status },
          });
        }
        expect(prisma.roomJoinRequest.upsert).not.toHaveBeenCalled();
        expect(realtime.events('room:join_request')).toHaveLength(0);
      });

      it('waits ten minutes after a no, then asks afresh', async () => {
        target();
        prisma.roomJoinRequest.findUnique.mockResolvedValue({
          id: 'jr1',
          status: 'REJECTED',
          decidedAt: new Date(Date.now() - 2 * 60_000),
        });
        await expect(svc.requestJoin('u1', ROOM)).rejects.toMatchObject({
          response: { code: 'JOIN_REQUEST_COOLDOWN' },
        });
        prisma.roomJoinRequest.findUnique.mockResolvedValue({
          id: 'jr1',
          status: 'REJECTED',
          decidedAt: new Date(Date.now() - JOIN_REQUEST_COOLDOWN_MS - 1000),
        });
        await svc.requestJoin('u1', ROOM);
        expect(
          prisma.roomJoinRequest.upsert.mock.calls[0][0].update,
        ).toMatchObject({
          status: 'PENDING',
          decidedAt: null,
          decidedById: null,
        });
      });
    });

    describe('the host answers', () => {
      const hostRoom = () =>
        prisma.room.findUnique.mockResolvedValue({
          hostUserId: HOST,
          status: 'LOBBY',
          settings: {},
          visibility: 'PRIVATE',
        });

      it('only the host sees and answers requests', async () => {
        hostRoom();
        await expect(svc.joinRequests('u1', ROOM)).rejects.toMatchObject({
          response: { code: 'NOT_HOST' },
        });
        await expect(
          svc.decideJoinRequest('u1', ROOM, 'jr1', true),
        ).rejects.toMatchObject({ response: { code: 'NOT_HOST' } });
        prisma.roomJoinRequest.findMany.mockResolvedValue([{ id: 'jr1' }]);
        await expect(svc.joinRequests(HOST, ROOM)).resolves.toEqual({
          items: [{ id: 'jr1' }],
        });
      });

      it('approves a waiting request and tells the player', async () => {
        hostRoom();
        prisma.roomJoinRequest.updateMany.mockResolvedValue({ count: 1 });
        prisma.roomJoinRequest.findUniqueOrThrow.mockResolvedValue({
          id: 'jr1',
          userId: 'u1',
          status: 'APPROVED',
          decidedAt: new Date(),
        });
        prisma.roomJoinRequest.count.mockResolvedValue(0);
        const res = await svc.decideJoinRequest(HOST, ROOM, 'jr1', true);
        expect(res).toEqual({
          request: {
            id: 'jr1',
            status: 'APPROVED',
            decidedAt: expect.any(Date),
          },
          pending: 0,
        });
        expect(prisma.roomJoinRequest.updateMany).toHaveBeenCalledWith({
          where: { id: 'jr1', roomId: ROOM, status: 'PENDING' },
          data: {
            status: 'APPROVED',
            decidedById: HOST,
            decidedAt: expect.any(Date),
          },
        });
        expect(realtime.events('room:join_request_decided')[0]).toMatchObject({
          to: 'user:u1',
          payload: { roomId: ROOM, requestId: 'jr1', status: 'APPROVED' },
        });
        expect(push.send).toHaveBeenCalledWith('u1', {
          kind: 'join_request_approved',
          data: { roomId: ROOM },
        });
      });

      it('a no is said by event only, never pushed', async () => {
        hostRoom();
        prisma.roomJoinRequest.updateMany.mockResolvedValue({ count: 1 });
        prisma.roomJoinRequest.findUniqueOrThrow.mockResolvedValue({
          id: 'jr1',
          userId: 'u1',
          status: 'REJECTED',
          decidedAt: new Date(),
        });
        await svc.decideJoinRequest(HOST, ROOM, 'jr1', false);
        expect(
          realtime.events('room:join_request_decided')[0].payload,
        ).toMatchObject({ status: 'REJECTED' });
        expect(push.send).not.toHaveBeenCalled();
      });

      it('a request already answered or taken back is 404', async () => {
        hostRoom();
        prisma.roomJoinRequest.updateMany.mockResolvedValue({ count: 0 });
        await expect(
          svc.decideJoinRequest(HOST, ROOM, 'jr1', true),
        ).rejects.toMatchObject({
          response: { code: 'JOIN_REQUEST_NOT_FOUND' },
        });
        expect(realtime.emitted).toHaveLength(0);
      });
    });

    describe('taking requests back', () => {
      it('the player cancels a waiting request and the host is told', async () => {
        prisma.roomJoinRequest.findUnique.mockResolvedValue({
          id: 'jr1',
          status: 'PENDING',
          room: { hostUserId: HOST },
        });
        prisma.roomJoinRequest.count.mockResolvedValue(0);
        await expect(svc.cancelJoinRequest('u1', ROOM)).resolves.toEqual({
          cancelled: true,
        });
        expect(prisma.roomJoinRequest.update).toHaveBeenCalledWith({
          where: { id: 'jr1' },
          data: { status: 'CANCELLED' },
        });
        expect(realtime.events('room:join_request_cancelled')[0]).toMatchObject(
          {
            to: `user:${HOST}`,
            payload: { roomId: ROOM, requestId: 'jr1', pending: 0 },
          },
        );
      });

      it('cancelling nothing, or an answered request, changes nothing', async () => {
        prisma.roomJoinRequest.findUnique.mockResolvedValueOnce(null);
        await expect(svc.cancelJoinRequest('u1', ROOM)).resolves.toEqual({
          cancelled: false,
        });
        prisma.roomJoinRequest.findUnique.mockResolvedValueOnce({
          id: 'jr1',
          status: 'APPROVED',
          room: { hostUserId: HOST },
        });
        await expect(svc.cancelJoinRequest('u1', ROOM)).resolves.toEqual({
          cancelled: false,
        });
        expect(prisma.roomJoinRequest.update).not.toHaveBeenCalled();
      });

      it("a banned player's open requests all end", async () => {
        prisma.roomJoinRequest.findMany.mockResolvedValue([
          { id: 'jr1', roomId: 'r1', room: { hostUserId: 'h1' } },
          { id: 'jr2', roomId: 'r2', room: { hostUserId: 'h2' } },
        ]);
        await svc.cancelJoinRequestsOf('u1');
        expect(prisma.roomJoinRequest.updateMany).toHaveBeenCalledWith({
          where: { id: { in: ['jr1', 'jr2'] } },
          data: { status: 'CANCELLED' },
        });
        expect(
          realtime.events('room:join_request_cancelled').map((e) => e.to),
        ).toEqual(['user:h1', 'user:h2']);
      });

      it('closing a room expires its open requests', async () => {
        await svc.close(ROOM);
        expect(prisma.roomJoinRequest.updateMany).toHaveBeenCalledWith({
          where: { roomId: ROOM, status: { in: ['PENDING', 'APPROVED'] } },
          data: { status: 'EXPIRED' },
        });
      });
    });
  });

  describe('listings', () => {
    it('publicRooms pages with a cursor', async () => {
      const rows = [1, 2, 3].map((n) => ({
        id: `r${n}`,
        settings: {},
        _count: { members: n },
      }));
      prisma.room.findMany.mockResolvedValue(rows);
      const page = await svc.publicRooms('en', undefined, 2);
      expect(page.items.map((r) => [r.id, r.members])).toEqual([
        ['r1', 1],
        ['r2', 2],
      ]);
      expect(page.nextCursor).toBe('r2');
      const args = prisma.room.findMany.mock.calls[0][0];
      expect(args.where).toMatchObject({ visibility: 'PUBLIC', lang: 'en' });
      expect(args.take).toBe(3);

      prisma.room.findMany.mockResolvedValue(rows.slice(0, 1));
      const last = await svc.publicRooms(undefined, 'r2', 2);
      expect(last.nextCursor).toBeNull();
      expect(prisma.room.findMany.mock.calls[1][0]).toMatchObject({
        cursor: { id: 'r2' },
        skip: 1,
      });
    });

    it('myRooms flattens membership rows, a pinned room nobody is in included', async () => {
      prisma.friendship.findMany.mockResolvedValue([]);
      prisma.roomMember.findMany.mockResolvedValue([
        {
          role: 'PLAYER',
          leftAt: new Date(),
          room: { id: 'r2', pinnedById: 'o', _count: { members: 0 } },
        },
        {
          role: 'HOST',
          leftAt: null,
          room: { id: ROOM, pinnedById: null, _count: { members: 3 } },
        },
      ]);
      jest
        .spyOn(svc, 'connectedCounts')
        .mockResolvedValue(new Map([[ROOM, 2]]));
      expect(await svc.myRooms('u1')).toEqual([
        {
          id: 'r2',
          _count: { members: 0 },
          members: 0,
          myRole: 'PLAYER',
          ownerUserId: 'o',
          seated: false,
          connected: 0,
        },
        {
          id: ROOM,
          _count: { members: 3 },
          members: 3,
          myRole: 'HOST',
          ownerUserId: null,
          seated: true,
          connected: 2,
        },
      ]);
      expect(prisma.roomMember.findMany.mock.calls[0][0].where).toEqual({
        userId: 'u1',
        OR: [{ leftAt: null }, { keptAt: { not: null } }],
        room: { status: { not: 'CLOSED' } },
      });
    });

    it('myRooms leaves out a pinned room whose owner and I blocked one another', async () => {
      prisma.friendship.findMany.mockResolvedValue([
        { requesterId: 'u1', addresseeId: 'o' },
        { requesterId: 'x', addresseeId: 'u1' },
      ]);
      prisma.roomMember.findMany.mockResolvedValue([]);
      await svc.myRooms('u1');
      expect(prisma.roomMember.findMany.mock.calls[0][0].where.room.OR).toEqual(
        [{ pinnedById: null }, { pinnedById: { notIn: ['o', 'x'] } }],
      );
    });
  });

  describe('pinned rooms', () => {
    const OWNER = 'owner';
    const pinnedRow = (over: Record<string, unknown> = {}) =>
      roomRow({
        status: 'OPEN',
        code: '123456',
        title: 'القعدة',
        hostUserId: OWNER,
        pinnedById: OWNER,
        members: [],
        ...over,
      });
    const given = (over: Record<string, unknown> = {}) => {
      const row = pinnedRow(over);
      prisma.room.findUnique.mockResolvedValue(row);
      return row;
    };
    const online = (...ids: string[]) =>
      redis.client.sadd(`room:${ROOM}:connected`, ...ids);
    const newHost = () =>
      realtime
        .events('room:host_changed')
        .map((e: any) => e.payload.hostUserId);

    beforeEach(() => {
      prisma.friendship.findFirst.mockResolvedValue(null);
      prisma.friendship.findMany.mockResolvedValue([]);
      prisma.roomMember.findMany.mockResolvedValue([]);
      prisma.roomMember.count.mockResolvedValue(0);
      prisma.room.count.mockResolvedValue(0);
      realtime.memberSockets.mockResolvedValue(1);
    });

    describe('pin and rename', () => {
      it('gives the room to its host and keeps it for everyone seated', async () => {
        given({
          pinnedById: null,
          members: [member(OWNER, 'HOST'), member('u1', 'PLAYER')],
        });
        prisma.roomMember.findMany.mockResolvedValue([
          { userId: OWNER },
          { userId: 'u1' },
        ]);
        await svc.pin(OWNER, ROOM, '  قعدة   الخميس ');
        expect(prisma.room.update).toHaveBeenCalledWith({
          where: { id: ROOM },
          data: {
            title: 'قعدة الخميس',
            pinnedById: OWNER,
            pinnedAt: expect.any(Date),
          },
        });
        expect(prisma.roomMember.updateMany).toHaveBeenCalledWith({
          where: { roomId: ROOM, userId: { in: [OWNER, 'u1'] } },
          data: { keptAt: expect.any(Date) },
        });
        expect(realtime.events('room:info_changed')[0].payload).toEqual({
          title: 'قعدة الخميس',
          ownerUserId: OWNER,
          serverNow: expect.any(Number),
        });
      });

      it('is for the host only, and never for a 1v1 room', async () => {
        given({ pinnedById: null });
        await expect(svc.pin('u1', ROOM)).rejects.toMatchObject({
          response: { code: 'NOT_HOST' },
        });
        given({ pinnedById: null, code: 'SD12AB', title: 'Showdown' });
        await expect(svc.pin(OWNER, ROOM)).rejects.toMatchObject({
          response: { code: 'BAD_REQUEST' },
        });
        expect(prisma.room.update).not.toHaveBeenCalled();
      });

      it('stops at three rooms a player, and pinning one again only renames it', async () => {
        prisma.room.count.mockResolvedValue(PINNED_ROOMS_PER_OWNER);
        given({ pinnedById: null });
        await expect(svc.pin(OWNER, ROOM)).rejects.toMatchObject({
          response: { code: 'PINNED_ROOMS_LIMIT', params: { max: 3 } },
        });
        given();
        await svc.pin(OWNER, ROOM, 'اسم تاني');
        expect(prisma.room.update).toHaveBeenCalledWith({
          where: { id: ROOM },
          data: { title: 'اسم تاني' },
        });
        expect(prisma.roomMember.updateMany).not.toHaveBeenCalled();
      });

      it('is renamed by its owner, not by whoever runs it for now', async () => {
        given({ hostUserId: 'u1' });
        await expect(svc.rename('u1', ROOM, 'x')).rejects.toMatchObject({
          response: { code: 'NOT_ROOM_OWNER' },
        });
        await expect(svc.rename(OWNER, ROOM, ' ')).resolves.toEqual({
          title: null,
        });
        given({ pinnedById: null, hostUserId: 'u1' });
        await expect(svc.rename('u1', ROOM, 'بتاعنا')).resolves.toEqual({
          title: 'بتاعنا',
        });
        await expect(svc.rename(OWNER, ROOM, 'x')).rejects.toMatchObject({
          response: { code: 'NOT_HOST' },
        });
      });
    });

    describe('unpin and forget', () => {
      it('unpinning an empty room closes it; one in use stays as an ordinary room', async () => {
        given();
        await expect(svc.unpin(OWNER, ROOM)).resolves.toEqual({ closed: true });
        expect(realtime.events('room:closed')).toHaveLength(1);

        prisma.roomMember.count.mockResolvedValue(2);
        await expect(svc.unpin(OWNER, ROOM)).resolves.toEqual({
          closed: false,
        });
        expect(prisma.room.update).toHaveBeenLastCalledWith({
          where: { id: ROOM },
          data: { pinnedById: null, pinnedAt: null },
        });
        expect(realtime.events('room:info_changed')[0].payload).toMatchObject({
          ownerUserId: null,
        });
        await expect(svc.unpin('u1', ROOM)).rejects.toMatchObject({
          response: { code: 'NOT_ROOM_OWNER' },
        });
      });

      it('a player takes the room off their home; the owner unpins instead', async () => {
        given();
        await expect(svc.forget('u1', ROOM)).resolves.toEqual({
          removed: true,
        });
        expect(prisma.roomMember.updateMany).toHaveBeenCalledWith({
          where: { roomId: ROOM, userId: 'u1' },
          data: { keptAt: null },
        });
        await expect(svc.forget(OWNER, ROOM)).rejects.toMatchObject({
          response: { code: 'BAD_REQUEST' },
        });
      });

      it('only the owner closes it, and closing forgets the pin', async () => {
        given({ hostUserId: 'u1' });
        await expect(svc.assertCanClose('u1', ROOM)).rejects.toMatchObject({
          response: { code: 'NOT_ROOM_OWNER' },
        });
        await svc.assertCanClose(OWNER, ROOM);
        await svc.close(ROOM);
        expect(prisma.room.update.mock.calls[0][0].data).toMatchObject({
          status: 'CLOSED',
          pinnedById: null,
          pinnedAt: null,
        });
      });
    });

    describe('coming back', () => {
      it('a player who keeps it needs no code, a stranger does', async () => {
        given();
        prisma.roomMember.findUnique.mockResolvedValue({ keptAt: new Date() });
        await svc.join('u1', ROOM);
        expect(prisma.roomMember.upsert.mock.calls[0][0].update).toEqual({
          role: 'PLAYER',
          leftAt: null,
          joinedAt: expect.any(Date),
        });
        prisma.roomMember.findUnique.mockResolvedValue({ keptAt: null });
        await expect(svc.join('u2', ROOM)).rejects.toMatchObject({
          response: { code: 'ROOM_PRIVATE' },
        });
      });

      it('a newcomer with the code keeps it too, up to the limit', async () => {
        given();
        prisma.roomMember.findUnique.mockResolvedValue(null);
        await svc.join('u1', ROOM, '123456');
        expect(prisma.roomMember.upsert.mock.calls[0][0].create.keptAt).toEqual(
          expect.any(Date),
        );
        prisma.roomMember.count.mockResolvedValue(PINNED_ROOM_KEEPERS);
        await svc.join('u2', ROOM, '123456');
        expect(
          prisma.roomMember.upsert.mock.calls[1][0].create,
        ).not.toHaveProperty('keptAt');
      });

      it('a block with the owner shuts the door, the owner there or not', async () => {
        given({ members: [member('u2', 'PLAYER')] });
        const across = jest.spyOn(svc, 'blockedAcross').mockResolvedValue(true);
        await expect(svc.join('u1', ROOM, '123456')).rejects.toMatchObject({
          response: { code: 'ROOM_UNAVAILABLE' },
        });
        expect(across).toHaveBeenCalledWith('u1', ['u2', OWNER]);
      });
    });

    describe('who runs it', () => {
      it('whoever enters while the owner is away, until the owner is back', async () => {
        given({ members: [member('u1', 'PLAYER')] });
        await online('u1');
        await svc.settleHost(ROOM, 'u1');
        expect(newHost()).toEqual(['u1']);

        given({
          hostUserId: 'u1',
          members: [member('u1', 'HOST'), member(OWNER, 'PLAYER')],
        });
        await online(OWNER);
        await svc.settleHost(ROOM, OWNER);
        expect(newHost()).toEqual(['u1', OWNER]);
      });

      it('nothing changes for the host already there, or in a room not pinned', async () => {
        given({
          hostUserId: 'u1',
          members: [member('u1', 'HOST'), member('u2', 'PLAYER')],
        });
        await online('u1', 'u2');
        await svc.settleHost(ROOM, 'u2');
        given({ pinnedById: null, members: [member('u2', 'PLAYER')] });
        await svc.settleHost(ROOM, 'u2');
        expect(newHost()).toEqual([]);
      });

      it('a match keeps its host, who may only have lost the connection', async () => {
        given({
          status: 'IN_MATCH',
          hostUserId: 'u1',
          members: [member('u1', 'HOST'), member(OWNER, 'PLAYER')],
        });
        await online(OWNER);
        await svc.settleHost(ROOM, OWNER);
        expect(newHost()).toEqual([]);
        // The match over, the owner has the room again.
        given({
          hostUserId: 'u1',
          members: [member('u1', 'HOST'), member(OWNER, 'PLAYER')],
        });
        await online('u1');
        await svc.setStatus(ROOM, 'OPEN');
        expect(newHost()).toEqual([OWNER]);
      });

      it('a record of players who are long gone does not keep the room from the one who enters', async () => {
        given({
          hostUserId: 'u1',
          members: [member('u1', 'HOST'), member('u2', 'PLAYER')],
        });
        await online('u1', 'u2');
        realtime.memberSockets.mockResolvedValue(0);
        await svc.settleHost(ROOM, 'u2');
        expect(newHost()).toEqual(['u2']);
      });

      it('the last one out leaves it open and empty, the owner its host', async () => {
        given({ hostUserId: 'u1' });
        await online('u1');
        await redis.client.set(`room:${ROOM}:teams`, 'x');
        await svc.leave('u1', ROOM);
        expect(prisma.room.update).toHaveBeenLastCalledWith({
          where: { id: ROOM },
          data: { hostUserId: OWNER, status: 'OPEN' },
        });
        expect(realtime.events('room:closed')).toEqual([]);
        expect(await redis.client.get(`room:${ROOM}:teams`)).toBeNull();
        expect(calls.close).toHaveBeenCalledWith(ROOM);
      });

      it('a match still running keeps the room in it when the last one leaves', async () => {
        given({ hostUserId: 'u1', status: 'IN_MATCH' });
        await redis.client.set(`room:${ROOM}:match`, 'm1');
        await svc.rest(ROOM);
        expect(prisma.room.update).toHaveBeenLastCalledWith({
          where: { id: ROOM },
          data: { hostUserId: OWNER },
        });
      });

      it('a spectator still there runs it when the players are gone', async () => {
        given({ hostUserId: 'u1', members: [{ userId: 'w1' }] });
        await online('w1');
        await expect(svc.leave('u1', ROOM)).resolves.toEqual({
          left: true,
          newHostUserId: 'w1',
        });
      });

      it('nobody puts the owner out, and a kicked player loses the room', async () => {
        given({ hostUserId: 'u1' });
        await expect(svc.kick('u1', ROOM, OWNER)).rejects.toMatchObject({
          response: { code: 'NOT_ROOM_OWNER' },
        });
        await svc.kick('u1', ROOM, 'u2');
        expect(prisma.roomMember.updateMany.mock.calls[0][0].data).toEqual({
          leftAt: expect.any(Date),
          keptAt: null,
        });
      });
    });

    describe('calling the players', () => {
      const kept = (userId: string, seated = false) => ({
        userId,
        leftAt: seated ? null : new Date(),
        keptAt: new Date(),
      });
      const told = () => push.send.mock.calls.map((c) => c[0]);

      beforeEach(() => {
        given();
        prisma.user.findUnique.mockResolvedValue({ name: 'منى' });
        redis.client.ttl.mockResolvedValue(545);
      });

      it('tells everyone who keeps the room, is not in it and has no block with the caller', async () => {
        prisma.roomMember.findMany.mockResolvedValue([
          kept('me', true),
          kept('here', true),
          kept('dropped', true),
          kept('away'),
          kept('blocked'),
          { userId: 'guest', leftAt: null, keptAt: null },
        ]);
        prisma.friendship.findMany.mockResolvedValue([
          { requesterId: 'blocked', addresseeId: 'me' },
        ]);
        await online('me', 'here');
        await expect(svc.callPlayers('me', ROOM)).resolves.toEqual({
          notified: 2,
          away: 2,
          nextCallAt: expect.any(Number),
        });
        expect(told()).toEqual(['dropped', 'away']);
        expect(push.send.mock.calls[0][1]).toEqual({
          kind: 'room_call',
          vars: { name: 'منى', room: 'القعدة' },
          data: { roomId: ROOM, roomCode: '123456' },
        });
      });

      it('once every ten minutes, and nobody twice within half an hour', async () => {
        prisma.roomMember.findMany.mockResolvedValue([
          kept('me', true),
          kept('away'),
        ]);
        await svc.callPlayers('me', ROOM);
        await expect(svc.callPlayers('me', ROOM)).rejects.toMatchObject({
          response: {
            code: 'ROOM_CALL_COOLDOWN',
            params: { minutes: 10, seconds: 545 },
          },
        });
        await redis.client.del(`room:${ROOM}:called`);
        await expect(svc.callPlayers('me', ROOM)).resolves.toEqual({
          notified: 0,
          away: 1,
          nextCallAt: null,
        });
        expect(told()).toEqual(['away']);
      });

      it('a call that reached nobody can be made again', async () => {
        prisma.roomMember.findMany.mockResolvedValue([
          kept('me', true),
          kept('away'),
        ]);
        push.send.mockResolvedValueOnce('skipped');
        await expect(svc.callPlayers('me', ROOM)).resolves.toMatchObject({
          notified: 0,
          nextCallAt: null,
        });
        await expect(svc.callPlayers('me', ROOM)).resolves.toMatchObject({
          notified: 1,
        });
      });

      it('is for someone in a pinned room', async () => {
        prisma.roomMember.findMany.mockResolvedValue([kept('me')]);
        await expect(svc.callPlayers('me', ROOM)).rejects.toMatchObject({
          response: { code: 'JOIN_ROOM_FIRST' },
        });
        given({ pinnedById: null });
        await expect(svc.callPlayers('me', ROOM)).rejects.toMatchObject({
          response: { code: 'ROOM_NOT_PINNED' },
        });
      });
    });
  });

  describe('createInvite', () => {
    beforeEach(() => {
      prisma.roomMember.findFirst.mockResolvedValue({ id: 'm1' });
      prisma.invite.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ ...data, id: 'inv-1' }),
      );
      prisma.room.findUnique.mockResolvedValue({
        code: 'ABC234',
        title: 'Quiz night',
        lang: 'ar-EG',
      });
      prisma.user.findUnique.mockResolvedValue({ id: HOST, name: 'Host' });
    });

    it('requires membership', async () => {
      prisma.roomMember.findFirst.mockResolvedValue(null);
      await expect(svc.createInvite('u1', ROOM)).rejects.toMatchObject({
        response: { code: 'JOIN_ROOM_FIRST' },
      });
    });

    it('returns a deep link and a WhatsApp share link', async () => {
      const inv = await svc.createInvite(HOST, ROOM);
      expect(inv.code).toMatch(/^[A-Z0-9]{8}$/);
      expect(inv.link).toBe(`https://lamma.test/r/ABC234?i=${inv.code}`);
      expect(inv.whatsapp).toBe(
        `https://wa.me/?text=${encodeURIComponent(`Quiz night: ${inv.link}`)}`,
      );
      expect(inv.delivery).toBeNull();
      const data = prisma.invite.create.mock.calls[0][0].data;
      expect(data).toMatchObject({ kind: 'ROOM', roomId: ROOM });
      expect(data.expiresAt.getTime() - Date.now()).toBeGreaterThan(
        23 * 3600_000,
      );
    });

    it('delivers over the socket to an online addressee', async () => {
      realtime.isOnline.mockResolvedValue(true);
      const inv = await svc.createInvite(HOST, ROOM, 'u2');
      expect(inv.delivery).toBe('socket');
      expect(realtime.events('social:invite')[0]).toMatchObject({
        to: 'user:u2',
        payload: { invite: { code: inv.code, roomId: ROOM } },
      });
      expect(push.send).not.toHaveBeenCalled();
    });

    it('falls back to push for an offline addressee', async () => {
      const inv = await svc.createInvite(HOST, ROOM, 'u2');
      expect(inv.delivery).toBe('push');
      expect(push.send).toHaveBeenCalledWith(
        'u2',
        expect.objectContaining({
          kind: 'invite',
          data: { roomId: ROOM, roomCode: 'ABC234', inviteCode: inv.code },
        }),
      );
    });
  });

  describe('resolveInvite', () => {
    it('describes a live invite', async () => {
      prisma.invite.findUnique.mockResolvedValue({
        ...invite(),
        room: { id: ROOM },
        fromUser: { id: HOST },
      });
      await expect(svc.resolveInvite('invcode1')).resolves.toMatchObject({
        kind: 'ROOM',
        room: { id: ROOM },
        fromUser: { id: HOST },
      });
    });

    it.each([null, invite({ expiresAt: new Date(0) })])(
      'is INVITE_EXPIRED for %j',
      async (row) => {
        prisma.invite.findUnique.mockResolvedValue(row);
        await expect(svc.resolveInvite('x')).rejects.toMatchObject({
          response: { code: 'INVITE_EXPIRED' },
        });
      },
    );
  });
});
