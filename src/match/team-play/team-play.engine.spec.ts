import { NotFoundException } from '@nestjs/common';
import {
  EngineKit,
  makeEngine,
  mcqDoc,
  phaseOf,
  right,
  wrong,
} from '../../../test/kit/engine';

const TEAM_RULES = {
  timer: { kind: 'perItem', seconds: 30 },
  hints: 'never',
  team: { enabled: true, size: 2, answer: 'captain' },
};

const QUIZ = {
  id: 'quiz-1',
  status: 'LAB',
  format: 'MULTIPLE_CHOICE',
  lang: 'ar',
  difficulty: 'MEDIUM',
  publishedVersion: 1,
  authorId: 'author',
  title: 'Capitals',
};

const member = (userId: string) => ({
  userId,
  user: { id: userId, name: `name-${userId}`, avatarUrl: null },
});

const codeOf = (code: string) => ({
  response: expect.objectContaining({ code }),
});

const FOUR = ['u1', 'u2', 'u3', 'u4'];
const SIDES = { u1: 0, u2: 0, u3: 1, u4: 1 };

function arrange(
  o: {
    flags?: Record<string, boolean>;
    members?: string[];
    connected?: string[];
    teams?: Record<string, number>;
    items?: number;
    stored?: {
      names: Array<string | null>;
      captains: Array<string | null>;
    };
  } = {},
): EngineKit {
  const k = makeEngine({ flags: { team_play: true, ...o.flags } });
  k.modes.mode.rules = TEAM_RULES;
  k.modes.mode.slug = 'teams';
  const members = o.members ?? FOUR;
  k.prisma.quiz.findUnique.mockResolvedValue(QUIZ);
  k.prisma.quizVersion.findUnique.mockResolvedValue({
    doc: mcqDoc(o.items ?? 3),
  });
  k.prisma.roomMember.findMany.mockResolvedValue(members.map(member));
  for (const u of o.connected ?? members)
    void k.redis.client.sadd('room:room-1:connected', u);
  k.prisma.match.create.mockResolvedValue({ id: 'm1' });
  k.rooms.teamsOf.mockResolvedValue(o.teams ?? SIDES);
  if (o.stored) k.rooms.storedTeamInfo.mockResolvedValue(o.stored);
  return k;
}

const start = (k: EngineKit, opts: Record<string, unknown> = {}) =>
  k.engine.start('u1', 'room-1', {
    quizId: 'quiz-1',
    modeId: 'teams',
    ...opts,
  });

async function tick(k: EngineKit) {
  const { seq } = await phaseOf(k);
  await k.engine.advance('m1', seq!);
}

/** Advances until `phase`, which is never further than a whole short match. */
async function until(k: EngineKit, phase: string) {
  for (let i = 0; i < 40 && (await phaseOf(k)).phase !== phase; i++)
    await tick(k);
  expect((await phaseOf(k)).phase).toBe(phase);
}

/** A started match at its first question. */
async function playing(o: Parameters<typeof arrange>[0] = {}) {
  const k = arrange(o);
  await start(k);
  await until(k, 'QUESTION');
  return k;
}

const qSeq = async (k: EngineKit) =>
  Number(await k.redis.client.hget('match:m1', 'qSeq'));

async function lock(
  k: EngineKit,
  userId: string,
  payload: unknown,
  answerId = `lock-${userId}`,
) {
  const { itemIdx } = await phaseOf(k);
  return k.engine.answer('m1', userId, {
    itemIdx: itemIdx!,
    seq: await qSeq(k),
    answerId,
    payload: payload as never,
  });
}

async function suggest(k: EngineKit, userId: string, payload: unknown) {
  const { itemIdx } = await phaseOf(k);
  return k.engine.teamPlay.suggest('m1', userId, {
    itemIdx: itemIdx!,
    seq: await qSeq(k),
    payload: payload as never,
  });
}

const eventsOf = (k: EngineKit, event: string, to?: string) =>
  k.realtime
    .events(event)
    .filter((e) => !to || e.to === to)
    .map((e) => e.payload as any);

const lastOf = (k: EngineKit, event: string, to?: string) =>
  eventsOf(k, event, to).at(-1);

const toOf = (k: EngineKit, event: string) =>
  k.realtime
    .events(event)
    .map((e) => e.to)
    .sort();

const teamsOf = (k: EngineKit) => k.engine.teamPlay.table('m1', []);

afterEach(() => jest.restoreAllMocks());

describe('Teams: start', () => {
  it('is refused while its switch is off, also when the flag row is missing', async () => {
    const off = arrange({ flags: { team_play: false } });
    await expect(start(off)).rejects.toMatchObject(codeOf('TEAMS_OFF'));
    const missing = makeEngine();
    missing.modes.mode.rules = TEAM_RULES;
    await expect(start(missing)).rejects.toMatchObject(codeOf('TEAMS_OFF'));
    expect(off.prisma.match.create).not.toHaveBeenCalled();
  });

  it('is a room match only', async () => {
    await expect(start(arrange(), { kind: 'SHOWDOWN' })).rejects.toMatchObject(
      codeOf('MODE_NOT_APPLICABLE'),
    );
  });

  it('needs somebody who is here on each side', async () => {
    await expect(
      start(arrange({ teams: { u1: 0, u2: 0, u3: 0, u4: 0 } })),
    ).rejects.toMatchObject(codeOf('TEAM_EMPTY'));
    const away = arrange({ connected: ['u1', 'u2'] });
    await expect(start(away)).rejects.toMatchObject(codeOf('TEAM_EMPTY'));
    expect(away.prisma.match.create).not.toHaveBeenCalled();
  });

  it('keeps the sides of the lobby, fills the smaller one, and names the captains', async () => {
    const k = arrange({
      members: ['u1', 'u2', 'u3', 'u4', 'u5'],
      teams: { u1: 0, u2: 0, u4: 1 },
      stored: { names: ['النسور', null], captains: ['u2', 'gone'] },
    });
    await start(k);
    const sides = { u1: 0, u2: 0, u3: 1, u4: 1, u5: 0 };
    expect(k.rooms.saveTeams).toHaveBeenCalledWith('room-1', sides);
    const started = lastOf(k, 'match:started');
    expect(started.teams).toEqual([
      {
        team: 0,
        name: 'النسور',
        color: 'red',
        captainId: 'u2',
        score: 0,
        rank: 1,
        streak: 0,
        members: ['u1', 'u2', 'u5'],
      },
      {
        team: 1,
        name: null,
        color: 'blue',
        // The stored captain left the room: the first member in seat order.
        captainId: 'u3',
        score: 0,
        rank: 1,
        streak: 0,
        members: ['u3', 'u4'],
      },
    ]);
    expect(
      Object.fromEntries(started.players.map((p: any) => [p.userId, p.team])),
    ).toEqual(sides);
    expect(started.players.every((p: any) => p.rank === 1)).toBe(true);
    expect((await teamsOf(k)).teams.map((t) => t.captainId)).toEqual([
      'u2',
      'u3',
    ]);
  });

  it('gives the armband to a member who is here when the chosen captain is not', async () => {
    const k = arrange({
      connected: ['u2', 'u3', 'u4'],
      stored: { names: [null, null], captains: ['u1', 'u4'] },
    });
    await start(k);
    expect(
      lastOf(k, 'match:started').teams.map((t: any) => t.captainId),
    ).toEqual(['u2', 'u4']);
  });
});

describe('Teams: proposals', () => {
  it('reach the teammates only, and a later one replaces the first', async () => {
    const k = await playing();
    await expect(suggest(k, 'u2', wrong(1))).resolves.toEqual({
      status: 'accepted',
    });
    await suggest(k, 'u2', right(1));
    expect(toOf(k, 'match:team_suggestion')).toEqual(['user:u1', 'user:u1']);
    expect(lastOf(k, 'match:team_suggestion')).toMatchObject({
      matchId: 'm1',
      itemIdx: 0,
      team: 0,
      userId: 'u2',
      payload: right(1),
    });
    const snap: any = await k.engine.snapshot('m1', 'u1');
    expect(snap.teamSuggestions).toEqual([{ userId: 'u2', payload: right(1) }]);
    expect(
      ((await k.engine.snapshot('m1', 'u3')) as any).teamSuggestions,
    ).toEqual([]);
  });

  it('are taken back with a null payload', async () => {
    const k = await playing();
    await suggest(k, 'u2', right(1));
    await expect(suggest(k, 'u2', null)).resolves.toEqual({
      status: 'accepted',
    });
    expect(lastOf(k, 'match:team_suggestion', 'user:u1').payload).toBe(null);
    expect(
      ((await k.engine.snapshot('m1', 'u1')) as any).teamSuggestions,
    ).toEqual([]);
  });

  it('are refused outside the open question, from outside a team, and once the team has answered', async () => {
    const k = await playing();
    const stale = {
      itemIdx: 0,
      seq: (await qSeq(k)) - 1,
      payload: right(1) as never,
    };
    await expect(k.engine.teamPlay.suggest('m1', 'u2', stale)).resolves.toEqual(
      {
        status: 'wrong_phase',
      },
    );
    await expect(
      k.engine.teamPlay.suggest('m1', 'u2', {
        ...stale,
        itemIdx: 1,
        seq: await qSeq(k),
      }),
    ).resolves.toEqual({ status: 'wrong_phase' });
    await expect(suggest(k, 'stranger', right(1))).resolves.toEqual({
      status: 'not_player',
    });
    await k.engine.setRole('m1', 'u4', 'SPECTATOR');
    await expect(suggest(k, 'u4', right(1))).resolves.toEqual({
      status: 'not_player',
    });
    await k.state.updatePlayer('m1', 'u2', { lockedOut: true });
    await expect(suggest(k, 'u2', right(1))).resolves.toEqual({
      status: 'locked',
    });
    await k.state.updatePlayer('m1', 'u2', { lockedOut: false });
    await lock(k, 'u1', right(1));
    await expect(suggest(k, 'u2', right(1))).resolves.toEqual({
      status: 'team_locked',
    });
    await until(k, 'REVEAL');
    await expect(suggest(k, 'u3', right(1))).resolves.toEqual({
      status: 'wrong_phase',
    });
    expect(eventsOf(k, 'match:team_suggestion')).toHaveLength(0);
  });

  it('do not exist in a match the players answer alone, or in no match', async () => {
    const k = arrange();
    k.modes.mode.rules = {};
    await start(k);
    await until(k, 'QUESTION');
    await expect(suggest(k, 'u1', right(1))).resolves.toEqual({
      status: 'wrong_phase',
    });
    await expect(
      k.engine.teamPlay.suggest('nope', 'u1', {
        itemIdx: 0,
        seq: 1,
        payload: null,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('Teams: the captain locks', () => {
  it('only the captain may, once; the room learns that, the team learns what', async () => {
    const k = await playing();
    await expect(lock(k, 'u2', right(1))).resolves.toEqual({
      status: 'not_captain',
    });
    expect(eventsOf(k, 'match:team_locked')).toHaveLength(0);

    const res = await lock(k, 'u1', right(1));
    expect(res).toMatchObject({ status: 'accepted' });
    expect(typeof res.serverMs).toBe('number');
    const told = k.realtime.events('match:team_locked');
    expect(told).toHaveLength(1);
    expect(told[0].to).toBe('room:room-1');
    expect(told[0].payload).toMatchObject({
      itemIdx: 0,
      team: 0,
      byUserId: 'u1',
    });
    expect(told[0].payload).not.toHaveProperty('payload');
    expect(toOf(k, 'match:team_answer')).toEqual(['user:u2']);
    expect(lastOf(k, 'match:team_answer')).toMatchObject({
      team: 0,
      byUserId: 'u1',
      payload: right(1),
    });
    expect(lastOf(k, 'match:answer_count')).toMatchObject({
      itemIdx: 0,
      answered: 1,
      total: 2,
    });
    // The other side is still thinking.
    expect((await phaseOf(k)).phase).toBe('QUESTION');

    await expect(lock(k, 'u1', right(1))).resolves.toMatchObject({
      status: 'dup',
    });
    await expect(lock(k, 'u1', wrong(1), 'second')).resolves.toMatchObject({
      status: 'dup',
    });
    await expect(lock(k, 'u2', wrong(1))).resolves.toEqual({
      status: 'not_captain',
    });
    expect(eventsOf(k, 'match:team_locked')).toHaveLength(1);
    expect((await teamsOf(k)).teams[0].score).toBeGreaterThan(0);
  });

  it('closes the question when both sides have answered', async () => {
    const k = await playing();
    await lock(k, 'u1', right(1));
    await lock(k, 'u3', wrong(1));
    expect((await phaseOf(k)).phase).toBe('LOCKED');
    expect(lastOf(k, 'match:answer_count')).toMatchObject({
      answered: 2,
      total: 2,
    });
  });

  it('scores the team: points and a streak for a right answer, the streak lost on a wrong one', async () => {
    const k = await playing();
    await lock(k, 'u1', right(1));
    await lock(k, 'u3', wrong(1));
    let { teams, standings } = await k.engine.teamPlay.table(
      'm1',
      await k.state.players('m1'),
    );
    expect(teams[0]).toMatchObject({ rank: 1, streak: 1 });
    expect(teams[0].score).toBeGreaterThan(0);
    expect(teams[1]).toMatchObject({ score: 0, rank: 2, streak: 0 });
    expect(standings.map((s) => [s.userId, s.rank])).toEqual([
      ['u1', 1],
      ['u2', 1],
      ['u3', 2],
      ['u4', 2],
    ]);
    expect(standings[1].score).toBe(teams[0].score);
    // Nobody scores alone.
    expect((await k.state.players('m1')).every((p) => p.score === 0)).toBe(
      true,
    );

    await until(k, 'REVEAL');
    await until(k, 'QUESTION');
    await lock(k, 'u1', wrong(2));
    ({ teams, standings } = await k.engine.teamPlay.table('m1', []));
    expect(teams[0].streak).toBe(0);
    expect(standings).toEqual([]);
  });

  it('a retry of the stored answer is a dup also after the armband moved', async () => {
    const k = await playing();
    await lock(k, 'u1', right(1), 'same');
    await k.engine.onDisconnect('m1', 'u1');
    await expect(lock(k, 'u1', right(1), 'same')).resolves.toMatchObject({
      status: 'dup',
    });
    await expect(lock(k, 'u1', right(1), 'other')).resolves.toEqual({
      status: 'not_captain',
    });
  });
});

describe('Teams: reveal', () => {
  it('holds a team that never locked to what most of its members proposed, at the slowest speed', async () => {
    const k = await playing({
      members: ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'],
      teams: { u1: 0, u2: 0, u5: 0, u3: 1, u4: 1, u6: 1 },
    });
    // Team 0: two of three say the right one. Team 1 is locked by its captain.
    await suggest(k, 'u1', wrong(1));
    await suggest(k, 'u2', right(1));
    await suggest(k, 'u5', right(1));
    await suggest(k, 'u4', wrong(1));
    await lock(k, 'u3', right(1));
    await until(k, 'REVEAL');

    const reveal = lastOf(k, 'match:reveal');
    expect(reveal.itemIdx).toBe(0);
    expect(reveal.correct).toBeDefined();
    const [auto, locked] = reveal.perTeam;
    expect(auto).toMatchObject({
      team: 0,
      byUserId: 'u2',
      auto: true,
      payload: right(1),
      isCorrect: true,
      ms: 30_000,
      streak: 1,
    });
    expect(locked).toMatchObject({
      team: 1,
      byUserId: 'u3',
      auto: false,
      isCorrect: true,
    });
    // A right answer the clock had to send is worth less than a quick lock.
    expect(auto.points).toBeGreaterThan(0);
    expect(auto.points).toBeLessThan(locked.points);
    expect(
      Object.fromEntries(
        reveal.perPlayer.map((r: any) => [r.userId, [r.payload, r.isCorrect]]),
      ),
    ).toEqual({
      u1: [wrong(1), false],
      u2: [right(1), true],
      u5: [right(1), true],
      // The captain's lock is also what the captain proposed.
      u3: [right(1), true],
      u4: [wrong(1), false],
      u6: [null, false],
    });
    expect(reveal.perPlayer.every((r: any) => r.points === 0)).toBe(true);

    const rows = k.prisma.answer.createMany.mock.calls[0][0];
    expect(rows.skipDuplicates).toBe(true);
    expect(
      rows.data.map((r: any) => [r.userId, r.isCorrect, r.latencyMs]),
    ).toEqual([
      ['u2', true, 30_000],
      ['u3', true, expect.any(Number)],
    ]);
    expect(rows.data[0].id).toBe('auto-m1-0-0');
  });

  it('goes with the captain when the proposals are level', async () => {
    const k = await playing();
    await suggest(k, 'u1', wrong(1));
    await suggest(k, 'u2', right(1));
    await until(k, 'REVEAL');
    expect(lastOf(k, 'match:reveal').perTeam[0]).toMatchObject({
      byUserId: 'u1',
      auto: true,
      isCorrect: false,
      points: 0,
    });
  });

  it('a team with nothing to send scores nothing and loses its streak', async () => {
    const k = await playing();
    await lock(k, 'u1', right(1));
    await lock(k, 'u3', right(1));
    await until(k, 'REVEAL');
    await until(k, 'QUESTION');
    await lock(k, 'u3', right(2));
    await until(k, 'REVEAL');
    const reveal = lastOf(k, 'match:reveal');
    expect(reveal.perTeam[0]).toEqual({
      team: 0,
      byUserId: null,
      auto: false,
      payload: null,
      isCorrect: false,
      ms: 0,
      points: 0,
      streak: 0,
    });
    const { teams } = await teamsOf(k);
    expect(teams.map((t) => t.streak)).toEqual([0, 2]);
    expect(k.prisma.answer.createMany.mock.calls[1][0].data).toHaveLength(1);
  });

  it('writes no rows when neither side answered', async () => {
    const k = await playing();
    await until(k, 'REVEAL');
    expect(k.prisma.answer.createMany).not.toHaveBeenCalled();
    expect(lastOf(k, 'match:reveal').perTeam.map((r: any) => r.points)).toEqual(
      [0, 0],
    );
  });

  it('settles a question once, however often the reveal is replayed', async () => {
    const k = await playing();
    await suggest(k, 'u2', right(1));
    await until(k, 'REVEAL');
    const before = (await teamsOf(k)).teams[0].score;
    expect(before).toBeGreaterThan(0);
    const ctx = (await k.state.context('m1'))!;
    await k.engine.teamPlay.settle(ctx, 0, await k.state.players('m1'));
    expect((await teamsOf(k)).teams[0].score).toBe(before);
  });

  it('takes a lock that arrives in the moment after the clock, ahead of the proposals', async () => {
    const k = await playing();
    await suggest(k, 'u2', wrong(1));
    await until(k, 'LOCKED');
    await expect(lock(k, 'u1', right(1))).resolves.toMatchObject({
      status: 'accepted',
    });
    await until(k, 'REVEAL');
    expect(lastOf(k, 'match:reveal').perTeam[0]).toMatchObject({
      byUserId: 'u1',
      auto: false,
      isCorrect: true,
    });
  });
});

describe('Teams: the host', () => {
  const moods = (k: EngineKit) =>
    eventsOf(k, 'match:host_line').map((e) => e.mood);

  it('names the team that was right, both, or nobody', async () => {
    const k = await playing({
      flags: { ai_host: true },
      stored: { names: ['النسور', null], captains: [null, null] },
    });
    await lock(k, 'u1', right(1));
    await lock(k, 'u3', wrong(1));
    await until(k, 'REVEAL');
    expect(lastOf(k, 'match:host_line')).toMatchObject({
      mood: 'team_correct',
    });
    expect(lastOf(k, 'match:host_line').text).toContain('النسور');

    await until(k, 'QUESTION');
    await lock(k, 'u1', wrong(2));
    await lock(k, 'u3', right(2));
    await until(k, 'REVEAL');
    // A team with no name is called by its colour.
    expect(lastOf(k, 'match:host_line').text).toContain('الفريق الأزرق');

    await until(k, 'QUESTION');
    await lock(k, 'u1', right(3));
    await lock(k, 'u3', right(3));
    await until(k, 'REVEAL');
    expect(lastOf(k, 'match:host_line').mood).toBe('team_both');
    expect(moods(k)).not.toContain('correct');
  });

  it('says nobody, and calls a level match a draw', async () => {
    const k = await playing({ flags: { ai_host: true }, items: 1 });
    await until(k, 'REVEAL');
    expect(lastOf(k, 'match:host_line').mood).toBe('nobody');
    await until(k, 'PODIUM');
    expect(lastOf(k, 'match:host_line').mood).toBe('draw');
    expect(moods(k)).not.toContain('last_place');
  });

  it('names the leading team on the leaderboard, and none while they are level', async () => {
    const k = await playing({ flags: { ai_host: true }, items: 6 });
    for (let n = 1; n <= 5; n++) {
      await until(k, 'QUESTION');
      if (n === 1) await lock(k, 'u3', right(n));
      await until(k, 'REVEAL');
    }
    await until(k, 'LEADERBOARD');
    const board = lastOf(k, 'match:leaderboard');
    expect(board.teams.map((t: any) => t.rank)).toEqual([2, 1]);
    expect(board.standings.map((s: any) => s.userId)).toEqual([
      'u3',
      'u4',
      'u1',
      'u2',
    ]);
    expect(lastOf(k, 'match:host_line')).toMatchObject({ mood: 'leaderboard' });
    expect(lastOf(k, 'match:host_line').text).toContain('الفريق الأزرق');

    const level = await playing({ flags: { ai_host: true }, items: 6 });
    for (let n = 1; n <= 5; n++) {
      await until(level, 'QUESTION');
      await until(level, 'REVEAL');
    }
    await until(level, 'LEADERBOARD');
    expect(moods(level)).not.toContain('leaderboard');
  });
});

describe('Teams: podium', () => {
  it('every member finishes with the team’s points, rank, streak and XP', async () => {
    const k = await playing({ flags: { ai_host: true } });
    const results: unknown[] = [];
    k.engine.onFinish((_id, r) => {
      results.push(...r);
      return Promise.resolve();
    });
    for (let n = 1; n <= 3; n++) {
      await until(k, 'QUESTION');
      await suggest(k, 'u2', right(n));
      await suggest(k, 'u4', right(n));
      await lock(k, 'u1', right(n));
      await lock(k, 'u3', wrong(n));
    }
    await until(k, 'PODIUM');
    const podium = lastOf(k, 'match:podium');
    const [red, blue] = podium.teams;
    expect(red).toMatchObject({ team: 0, rank: 1, streak: 3 });
    expect(blue).toMatchObject({ team: 1, rank: 2, score: 0 });
    expect(
      podium.standings.map((s: any) => [s.userId, s.rank, s.score]),
    ).toEqual([
      ['u1', 1, red.score],
      ['u2', 1, red.score],
      ['u3', 2, 0],
      ['u4', 2, 0],
    ]);
    const xp = Math.min(200, Math.max(5, Math.round(red.score / 50)));
    expect(podium.xp).toEqual({ u1: xp, u2: xp, u3: 5, u4: 5 });
    expect(podium.awards).toEqual([
      { key: 'team_brain', userId: 'u1', name: 'name-u1', value: 3 },
      { key: 'unheard', userId: 'u4', name: 'name-u4', value: 3 },
      { key: 'sharpshooter', userId: 'u1', name: 'name-u1', value: 100 },
    ]);
    const rows = Object.fromEntries(
      k.prisma.matchPlayer.updateMany.mock.calls.map(([c]: any) => [
        c.where.userId,
        c.data,
      ]),
    );
    expect(rows.u2).toEqual({
      finalScore: red.score,
      finalRank: 1,
      bestStreak: 3,
      xpAwarded: xp,
    });
    expect(rows.u4).toEqual({
      finalScore: 0,
      finalRank: 2,
      bestStreak: 0,
      xpAwarded: 5,
    });
    // The awards come from the proposals, not from the answer rows.
    expect(k.prisma.answer.findMany).not.toHaveBeenCalled();
    expect(lastOf(k, 'match:host_line')).toMatchObject({ mood: 'team_podium' });
    expect(lastOf(k, 'match:host_line').text).toContain('الفريق الأحمر');
    await Promise.resolve();
    expect(results).toEqual([
      { userId: 'u1', score: red.score, rank: 1, xp },
      { userId: 'u2', score: red.score, rank: 1, xp },
      { userId: 'u3', score: 0, rank: 2, xp: 5 },
      { userId: 'u4', score: 0, rank: 2, xp: 5 },
    ]);
    await expect(k.engine.teamPlay.winner('m1')).resolves.toBe(0);
  });

  it('a level match has no winner and both sides are first', async () => {
    const k = await playing({ items: 1 });
    await until(k, 'PODIUM');
    const podium = lastOf(k, 'match:podium');
    expect(podium.teams.map((t: any) => t.rank)).toEqual([1, 1]);
    expect(podium.standings.map((s: any) => s.rank)).toEqual([1, 1, 1, 1]);
    expect(podium.awards).toEqual([]);
    await expect(k.engine.teamPlay.winner('m1')).resolves.toBe(null);
  });
});

describe('Teams: recap', () => {
  it('tells the writer what the teams made, not the players', async () => {
    const k = await playing({
      items: 1,
      stored: { names: [null, 'الصقور'], captains: [null, null] },
    });
    await lock(k, 'u3', right(1));
    await until(k, 'PODIUM');
    const score = (await teamsOf(k)).teams[1].score;
    const ai = k.ai as any;
    ai.isAvailable.mockReturnValue(true);
    ai.generateJson = jest.fn().mockResolvedValue({
      data: { recap: 'Great game', awards: [] },
    });
    const row = (userId: string, team: number, isBot = false) => ({
      isBot,
      team,
      finalRank: team === 1 ? 1 : 2,
      finalScore: team === 1 ? score : 0,
      bestStreak: 0,
      user: { name: `name-${userId}` },
    });
    k.prisma.match.findUnique.mockResolvedValue({
      id: 'm1',
      roomId: 'room-1',
      players: [row('u1', 0), row('u2', 0), row('u3', 1), row('bot', 1, true)],
      quiz: { title: 'Q', lang: 'ar' },
      room: { lang: 'ar' },
    });
    await k.queue.run('match-recap', {
      name: 'recap',
      data: { matchId: 'm1' },
    });
    const prompt: string = ai.generateJson.mock.calls[0][0].user;
    expect(prompt).toContain('Two teams played');
    expect(prompt).toContain(`1. الصقور (name-u3): ${score} pts`);
    expect(prompt).toContain('2. الفريق الأحمر (name-u1, name-u2): 0 pts');
    expect(prompt).not.toContain('best streak');
    expect(prompt).not.toContain('name-bot');
  });
});

describe('Teams: players come and go', () => {
  it('a captain whose socket drops passes the armband at once', async () => {
    const k = await playing();
    await k.engine.onDisconnect('m1', 'u1');
    const table = lastOf(k, 'match:teams');
    expect(table.teams.map((t: any) => t.captainId)).toEqual(['u2', 'u3']);
    await expect(lock(k, 'u2', right(1))).resolves.toMatchObject({
      status: 'accepted',
    });
    // Coming back does not take it away again.
    await k.engine.onReconnect('m1', 'u1');
    expect((await teamsOf(k)).teams[0].captainId).toBe('u2');
  });

  it('nothing moves when a member who is not the captain drops, or when nobody can take over', async () => {
    const k = await playing();
    await k.engine.onDisconnect('m1', 'u2');
    expect(eventsOf(k, 'match:teams')).toHaveLength(0);
    await k.engine.onDisconnect('m1', 'u1');
    expect(eventsOf(k, 'match:teams')).toHaveLength(0);
    expect((await teamsOf(k)).teams[0].captainId).toBe('u1');
  });

  it('a side with nobody left is not waited for', async () => {
    const k = await playing();
    await lock(k, 'u3', right(1));
    await k.engine.onDisconnect('m1', 'u2');
    expect((await phaseOf(k)).phase).toBe('QUESTION');
    await k.engine.onDisconnect('m1', 'u1');
    expect((await phaseOf(k)).phase).toBe('LOCKED');
  });

  it('the next question finds a captain who is here', async () => {
    const k = await playing();
    // Nobody is there to take the armband when the captain drops.
    await k.engine.onDisconnect('m1', 'u2');
    await k.engine.onDisconnect('m1', 'u1');
    await k.engine.onReconnect('m1', 'u2');
    expect((await teamsOf(k)).teams[0].captainId).toBe('u1');
    await until(k, 'REVEAL');
    await until(k, 'QUESTION');
    expect(lastOf(k, 'match:teams').teams[0].captainId).toBe('u2');
    await expect(lock(k, 'u2', right(2))).resolves.toMatchObject({
      status: 'accepted',
    });
  });

  it('a member who leaves the app loses their say on the question', async () => {
    const k = await playing();
    await suggest(k, 'u2', right(1));
    await expect(
      k.engine.focus('m1', 'u2', { focused: false }),
    ).resolves.toEqual({ leftApp: true, forfeited: true });
    expect(lastOf(k, 'match:team_suggestion', 'user:u1')).toMatchObject({
      userId: 'u2',
      payload: null,
    });
    await expect(suggest(k, 'u2', right(1))).resolves.toEqual({
      status: 'locked',
    });
    expect(eventsOf(k, 'match:teams')).toHaveLength(0);
    // What they proposed is not sent for the team.
    await until(k, 'REVEAL');
    expect(lastOf(k, 'match:reveal').perTeam[0].byUserId).toBe(null);
  });

  it('a captain who leaves the app hands over, and a side that all left is not waited for', async () => {
    const k = await playing();
    await lock(k, 'u3', right(1));
    await k.engine.focus('m1', 'u1', { focused: false });
    expect(lastOf(k, 'match:teams').teams[0].captainId).toBe('u2');
    expect((await phaseOf(k)).phase).toBe('QUESTION');
    await k.engine.focus('m1', 'u2', { focused: false });
    expect((await phaseOf(k)).phase).toBe('LOCKED');
  });

  it('leaving the app costs nothing once the team has answered', async () => {
    const k = await playing();
    await lock(k, 'u1', right(1));
    await expect(
      k.engine.focus('m1', 'u2', { focused: false }),
    ).resolves.toEqual({ leftApp: false, forfeited: false });
    expect(eventsOf(k, 'match:left_app')).toHaveLength(0);
  });

  it('a player who comes in late joins the smaller side', async () => {
    const k = await playing({
      members: ['u1', 'u2', 'u3'],
      teams: { u1: 0, u2: 0, u3: 1 },
    });
    k.prisma.user.findUnique.mockResolvedValue({
      name: 'Late',
      avatarUrl: null,
    });
    await k.engine.addParticipant('m1', 'u9', true);
    expect(lastOf(k, 'match:player_joined')).toMatchObject({
      userId: 'u9',
      role: 'PLAYER',
      team: 1,
    });
    expect(k.rooms.saveTeams).toHaveBeenLastCalledWith('room-1', { u9: 1 });
    expect(lastOf(k, 'match:teams').teams[1]).toMatchObject({
      captainId: 'u3',
      members: ['u3', 'u9'],
    });
    await expect(suggest(k, 'u9', right(1))).resolves.toEqual({
      status: 'accepted',
    });
    expect(toOf(k, 'match:team_suggestion')).toEqual(['user:u3']);

    await k.engine.addParticipant('m1', 'watcher', false);
    expect(lastOf(k, 'match:player_joined')).not.toHaveProperty('team');
    expect(eventsOf(k, 'match:teams')).toHaveLength(1);
  });

  it('a captain made a spectator passes the armband; a spectator made a player is seated', async () => {
    const k = await playing();
    await k.engine.setRole('m1', 'u1', 'SPECTATOR');
    let table = lastOf(k, 'match:teams');
    expect(table.teams[0]).toMatchObject({ captainId: 'u2', members: ['u2'] });
    // Their old side is theirs again when they play again.
    await k.engine.setRole('m1', 'u1', 'PLAYER');
    table = lastOf(k, 'match:teams');
    expect(table.teams[0]).toMatchObject({
      captainId: 'u2',
      members: ['u1', 'u2'],
    });

    k.prisma.user.findUnique.mockResolvedValue({ name: 'W', avatarUrl: null });
    await k.engine.addParticipant('m1', 'w', false);
    await k.engine.setRole('m1', 'w', 'PLAYER');
    expect(lastOf(k, 'match:role_changed')).toMatchObject({
      userId: 'w',
      role: 'PLAYER',
    });
    const side = lastOf(k, 'match:role_changed').team;
    expect([0, 1]).toContain(side);
    expect(lastOf(k, 'match:teams').teams[side].members).toContain('w');
  });

  it('the first player on a side with no captain takes the armband', async () => {
    const k = await playing();
    await k.redis.client.hset('match:m1:teams', 'captain:1', '');
    await k.engine.setRole('m1', 'u3', 'SPECTATOR');
    await k.engine.setRole('m1', 'u4', 'SPECTATOR');
    k.prisma.user.findUnique.mockResolvedValue({ name: 'N', avatarUrl: null });
    await k.engine.addParticipant('m1', 'n', true);
    expect(lastOf(k, 'match:teams').teams[1]).toMatchObject({
      captainId: 'n',
      members: ['n'],
    });
  });
});

describe('Teams: a question asked again after a pause', () => {
  it('keeps the answers it had, tells them again, and closes when both are in', async () => {
    const k = await playing();
    await lock(k, 'u1', right(1));
    for (const u of FOUR) await k.engine.onDisconnect('m1', u);
    expect((await phaseOf(k)).phase).toBe('PAUSED');
    k.realtime.emitted.length = 0;
    await k.engine.onReconnect('m1', 'u3');
    expect((await phaseOf(k)).phase).toBe('ROUND_INTRO');
    expect(lastOf(k, 'match:team_locked')).toMatchObject({
      itemIdx: 0,
      team: 0,
      byUserId: 'u1',
    });
    expect(toOf(k, 'match:team_answer')).toEqual(['user:u1', 'user:u2']);
    await until(k, 'QUESTION');
    await lock(k, 'u3', right(1));
    expect((await phaseOf(k)).phase).toBe('LOCKED');
  });

  it('does not open a question both sides have answered', async () => {
    const k = await playing();
    await lock(k, 'u1', right(1));
    await k.engine.teamPlay['store'].putAnswer('m1', 0, 1, {
      answerId: 'x',
      payload: right(1),
      serverMs: 10,
      isCorrect: true,
      closeness: 1,
      points: 0,
      streakAfter: 1,
      by: 'u3',
      auto: false,
    });
    for (const u of FOUR) await k.engine.onDisconnect('m1', u);
    await k.engine.onReconnect('m1', 'u3');
    await tick(k);
    expect((await phaseOf(k)).phase).toBe('LOCKED');
  });
});

describe('Teams: snapshot', () => {
  it('gives a member their side, its proposals and its answer; the verdict waits for the reveal', async () => {
    const k = await playing();
    await suggest(k, 'u2', wrong(1));
    await suggest(k, 'u4', right(1));
    await lock(k, 'u1', right(1));
    const mine: any = await k.engine.snapshot('m1', 'u2');
    expect(mine).toMatchObject({
      myTeam: 0,
      teamsLocked: [0],
      answered: 1,
      teamReveal: null,
    });
    expect(mine.teamSuggestions).toEqual([
      { userId: 'u2', payload: wrong(1) },
      { userId: 'u1', payload: right(1) },
    ]);
    expect(mine.teamAnswer).toEqual({
      byUserId: 'u1',
      auto: false,
      payload: right(1),
      serverMs: expect.any(Number),
    });
    expect(mine.teams.map((t: any) => t.captainId)).toEqual(['u1', 'u3']);
    expect(mine.standings).toHaveLength(4);

    const other: any = await k.engine.snapshot('m1', 'u4');
    expect(other.myTeam).toBe(1);
    expect(other.teamAnswer).toBe(null);
    expect(other.teamSuggestions).toEqual([
      { userId: 'u4', payload: right(1) },
    ]);
    // The other side has locked: that is known, what it sent is not.
    expect(other.teamsLocked).toEqual([0]);

    await until(k, 'REVEAL');
    const shown: any = await k.engine.snapshot('m1', 'u2');
    expect(shown.teamAnswer).toMatchObject({ isCorrect: true });
    expect(shown.teamAnswer.points).toBeGreaterThan(0);
    expect(shown.teamReveal.perTeam).toHaveLength(2);
    expect(shown.teamReveal.perPlayer).toHaveLength(4);
  });

  it('gives a spectator and a stranger no side, and nothing between questions', async () => {
    const k = await playing();
    await suggest(k, 'u2', right(1));
    await k.engine.setRole('m1', 'u4', 'SPECTATOR');
    for (const who of ['u4', 'stranger', undefined]) {
      const snap: any = await k.engine.snapshot('m1', who);
      expect(snap).toMatchObject({
        myTeam: null,
        teamSuggestions: [],
        teamAnswer: null,
      });
    }
    await until(k, 'PODIUM');
    expect(await k.engine.snapshot('m1', 'u1')).toMatchObject({
      myTeam: 0,
      teamsLocked: [],
      teamSuggestions: [],
      teamAnswer: null,
      teamReveal: null,
    });
  });
});
