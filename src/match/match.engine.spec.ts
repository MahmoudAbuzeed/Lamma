import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { BOT_USER_EMAIL } from './match.engine';
import {
  BOT_MIN_DELAY_MS,
  HOST_CHECK_MS,
  PAUSE_ABORT_MS,
  PHASE_MS,
} from './match.types';
import {
  EngineKit,
  jobIds,
  makeEngine,
  mcqDoc,
  mcqItem,
  phaseOf,
  player,
  right,
  seedMatch,
  wrong,
} from '../../test/kit/engine';
import { OFFICIAL_MODES, mergeRules } from '../mode/mode-rules';
import { clampWager } from '../scoring/scoring';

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

function arrangeStart(
  k: EngineKit,
  o: {
    quiz?: Record<string, unknown> | null;
    doc?: ReturnType<typeof mcqDoc> | null;
    members?: string[];
    connected?: string[];
  } = {},
) {
  k.prisma.quiz.findUnique.mockResolvedValue(
    o.quiz === null ? null : { ...QUIZ, ...o.quiz },
  );
  k.prisma.quizVersion.findUnique.mockResolvedValue(
    o.doc === null ? null : { doc: o.doc ?? mcqDoc(3) },
  );
  const members = o.members ?? ['u1', 'u2'];
  k.prisma.roomMember.findMany.mockResolvedValue(members.map(member));
  for (const u of o.connected ?? members)
    void k.redis.client.sadd('room:room-1:connected', u);
  k.prisma.match.create.mockResolvedValue({ id: 'm1' });
}

const codeOf = (code: string) => ({
  response: expect.objectContaining({ code }),
});

const ctxPlayers = async (k: EngineKit, id = 'm1') =>
  Object.fromEntries((await k.state.players(id)).map((p) => [p.userId, p]));

const answerDto = (
  itemIdx: number,
  seq: number,
  payload: unknown,
  id = 'a',
) => ({
  itemIdx,
  seq,
  answerId: id,
  payload: payload as never,
});

afterEach(() => jest.restoreAllMocks());

describe('MatchEngine.start', () => {
  it('refuses when the rooms flag is off', async () => {
    const k = makeEngine({ flags: { rooms: false } });
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).rejects.toMatchObject(codeOf('ROOMS_OFF'));
  });

  it('propagates the host check', async () => {
    const k = makeEngine();
    k.rooms.assertHost.mockRejectedValue(new ForbiddenException('not host'));
    await expect(
      k.engine.start('u2', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses while a match is already running', async () => {
    const k = makeEngine();
    k.rooms.currentMatchId.mockResolvedValue('m0');
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).rejects.toMatchObject(codeOf('MATCH_RUNNING'));
  });

  it.each([
    ['missing', null],
    ['a private draft of another author', { status: 'DRAFT' }],
    ['never published', { publishedVersion: 0 }],
  ])('hides a quiz that is %s', async (_label, quiz) => {
    const k = makeEngine();
    arrangeStart(k, { quiz });
    const p = k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    await expect(p).rejects.toBeInstanceOf(NotFoundException);
    await expect(p).rejects.toMatchObject(codeOf('QUIZ_NOT_FOUND'));
  });

  it('lets the author host their own unpublished-status quiz', async () => {
    const k = makeEngine();
    arrangeStart(k, { quiz: { status: 'DRAFT', authorId: 'u1' } });
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).resolves.toEqual({ matchId: 'm1' });
  });

  it('fails when the published version row is missing', async () => {
    const k = makeEngine();
    arrangeStart(k, { doc: null });
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).rejects.toMatchObject(codeOf('QUIZ_VERSION_MISSING'));
  });

  it('refuses a mode that does not apply to the format', async () => {
    const k = makeEngine();
    arrangeStart(k);
    k.modes.getBySlugOrId.mockResolvedValue({
      ...k.modes.mode,
      applicableFormats: ['MAP'],
    });
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).rejects.toMatchObject(codeOf('MODE_NOT_APPLICABLE'));
  });

  it('refuses bingo when the pool cannot fill a card', async () => {
    const k = makeEngine();
    arrangeStart(k, {
      doc: mcqDoc(3, {
        pool: [1, 2, 3].map((n) => ({ id: `p${n}`, text: `${n}` })),
      }),
    });
    k.modes.getBySlugOrId.mockResolvedValue({
      ...k.modes.mode,
      rules: { bingo: { enabled: true, size: 3 } },
    });
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'bingo' }),
    ).rejects.toMatchObject(codeOf('BINGO_POOL_TOO_SMALL'));
  });

  it('refuses a quiz whose items are all extras', async () => {
    const k = makeEngine();
    const doc = mcqDoc(2);
    doc.items.forEach((i) => (i.extra = true));
    arrangeStart(k, { doc });
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).rejects.toMatchObject(codeOf('QUIZ_HAS_NO_ITEMS'));
  });

  it('refuses when no member is connected and there are no bots', async () => {
    const k = makeEngine();
    arrangeStart(k, { connected: [] });
    const p = k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    await expect(p).rejects.toBeInstanceOf(BadRequestException);
    await expect(p).rejects.toMatchObject(codeOf('NO_PLAYERS'));
  });

  it('creates the match, enters STARTING and schedules the first advance', async () => {
    const k = makeEngine();
    const doc = mcqDoc(3);
    doc.items.push(mcqItem(9, { extra: true }));
    arrangeStart(k, {
      doc,
      members: ['u1', 'u2', 'u3'],
      connected: ['u1', 'u2'],
    });

    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).resolves.toEqual({ matchId: 'm1' });

    expect(await phaseOf(k)).toEqual({
      phase: 'STARTING',
      seq: 1,
      itemIdx: -1,
    });
    expect(k.prisma.match.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          roomId: 'room-1',
          quizId: 'quiz-1',
          kind: 'ROOM',
          status: 'RUNNING',
          itemOrder: ['i1', 'i2', 'i3'],
        }),
      }),
    );
    expect(k.queue.add).toHaveBeenCalledWith(
      'match-phase',
      'advance',
      { matchId: 'm1', expectedSeq: 1 },
      expect.objectContaining({ delay: PHASE_MS.STARTING, jobId: 'm1-1' }),
    );
    const players = await ctxPlayers(k);
    expect(players.u1.connected).toBe(true);
    expect(players.u3.connected).toBe(false);
    expect(k.rooms.setCurrentMatch).toHaveBeenCalledWith('room-1', 'm1');
    expect(k.rooms.setStatus).toHaveBeenCalledWith('room-1', 'IN_MATCH');
    expect(k.prisma.mode.update).toHaveBeenCalledWith({
      where: { id: 'mode-1' },
      data: { plays: { increment: 1 } },
    });
    expect(k.realtime.setPresence).toHaveBeenCalledWith('u1', {
      status: 'in_match',
      roomId: 'room-1',
      matchId: 'm1',
    });
    expect(
      k.realtime
        .events('match:pending')
        .map((e) => e.to)
        .sort(),
    ).toEqual(['user:u1', 'user:u2', 'user:u3']);
    const started = k.realtime.events('match:started')[0];
    expect(started.to).toBe('room:room-1');
    expect(started.payload).toMatchObject({
      matchId: 'm1',
      quiz: { id: 'quiz-1', itemCount: 3 },
      mode: { id: 'mode-1', slug: 'classic' },
      itemTimeMs: 30_000,
      seq: 1,
    });
    expect(k.realtime.events('match:phase')[0].payload).toMatchObject({
      phase: 'STARTING',
      phaseSeq: 1,
      itemIdx: -1,
      itemCount: 3,
      seq: 2,
    });
  });

  it('honours startingMs and splits players into teams', async () => {
    const k = makeEngine();
    arrangeStart(k, { members: ['a', 'b', 'c', 'd'] });
    k.modes.getBySlugOrId.mockResolvedValue({
      ...k.modes.mode,
      rules: { team: { enabled: true, size: 2 } },
    });
    await k.engine.start('a', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'teams',
      startingMs: 8000,
    });
    expect(k.queue.add.mock.calls[0][3]).toMatchObject({ delay: 8000 });
    const p = await ctxPlayers(k);
    expect([p.a.team, p.b.team, p.c.team, p.d.team]).toEqual([0, 1, 0, 1]);
  });

  it('LIVE5 forces the live-5 mode and five items', async () => {
    const k = makeEngine();
    arrangeStart(k, { doc: mcqDoc(8) });
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'ignored',
      kind: 'LIVE5',
    });
    expect(k.modes.getBySlugOrId).toHaveBeenCalledWith('live-5');
    const ctx = await k.state.context('m1');
    expect(ctx!.itemOrder).toHaveLength(5);
    expect(new Set(ctx!.itemOrder).size).toBe(5);
    expect(ctx!.meta.itemCount).toBe(5);
  });

  it('adds the seeded bot, which counts as a player when nobody is connected', async () => {
    const k = makeEngine();
    arrangeStart(k, { members: ['u1'], connected: [] });
    k.prisma.user.findUnique.mockResolvedValue({ id: 'bot-1' });
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'showdown',
      kind: 'SHOWDOWN',
      botCount: 1,
    });
    expect(k.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: BOT_USER_EMAIL },
      select: { id: true },
    });
    const p = await ctxPlayers(k);
    expect(p['bot-1']).toMatchObject({ isBot: true, connected: true });
    expect(k.realtime.events('match:pending').map((e) => e.to)).toEqual([
      'user:u1',
    ]);
  });

  it('fails clearly when the bot user was never seeded', async () => {
    const k = makeEngine();
    arrangeStart(k);
    await expect(
      k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'classic',
        botCount: 1,
      }),
    ).rejects.toThrow('bot user missing');
  });

  it('deals and sends a bingo card to each human', async () => {
    const k = makeEngine();
    const pool = Array.from({ length: 9 }, (_, n) => ({
      id: `p${n}`,
      text: `${n}`,
    }));
    const doc = mcqDoc(3, { pool });
    doc.items.forEach((i, n) => (i.poolOptionId = `p${n}`));
    arrangeStart(k, { doc });
    k.modes.getBySlugOrId.mockResolvedValue({
      ...k.modes.mode,
      rules: { bingo: { enabled: true, size: 3 } },
    });
    await k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'bingo' });
    const cards = k.realtime.events('match:bingo_card');
    expect(cards.map((c) => c.to).sort()).toEqual(['user:u1', 'user:u2']);
    expect(cards[0].payload).toMatchObject({ size: 3, marked: [], lines: 0 });
    expect((cards[0].payload as { cells: string[] }).cells).toHaveLength(9);
  });
});

describe('MatchEngine.advance routing', () => {
  it('drops a stale seq and an unknown match', async () => {
    const k = makeEngine();
    await seedMatch(k, { phase: 'QUESTION', phaseSeq: 5 });
    await k.engine.advance('m1', 4);
    await k.engine.advance('nope', 1);
    expect(k.redis.client.matchTransition).not.toHaveBeenCalled();
    expect(k.queue.add).not.toHaveBeenCalled();
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION', seq: 5 });
  });

  it.each(['LOBBY', 'ENDED', 'ABORTED'] as const)(
    'does nothing in %s',
    async (phase) => {
      const k = makeEngine();
      await seedMatch(k, { phase, phaseSeq: 5 });
      await k.engine.advance('m1', 5);
      expect(k.redis.client.matchTransition).not.toHaveBeenCalled();
    },
  );

  it('routes the worker job name "advance" and ignores unknown names', async () => {
    const k = makeEngine();
    await seedMatch(k, { phase: 'QUESTION', phaseSeq: 5 });
    await k.queue.run('match-phase', { name: 'mystery', data: {} });
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION' });
    await k.queue.run('match-phase', {
      name: 'advance',
      data: { matchId: 'm1', expectedSeq: 5 },
    });
    expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED', seq: 6 });
  });

  it('STARTING → ROUND_INTRO for item 0 with a sanitized item', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'STARTING',
      phaseSeq: 1,
      itemIdx: -1,
      players: [player('u1', { lockedOut: true, wager: 50 }), player('u2')],
    });
    await k.engine.advance('m1', 1);
    expect(await phaseOf(k)).toEqual({
      phase: 'ROUND_INTRO',
      seq: 2,
      itemIdx: 0,
    });
    expect(k.queue.add).toHaveBeenCalledWith(
      'match-phase',
      'advance',
      { matchId: 'm1', expectedSeq: 2 },
      expect.objectContaining({ delay: PHASE_MS.ROUND_INTRO, jobId: 'm1-2' }),
    );
    const item = k.realtime.events('match:item')[0].payload as any;
    expect(item).toMatchObject({
      itemIdx: 0,
      timeLimitMs: 30_000,
      preload: [],
    });
    expect(item.item.id).toBe('i1');
    expect(item.item.input.correctOptionId).toBeUndefined();
    expect((await ctxPlayers(k)).u1).toMatchObject({
      lockedOut: false,
      wager: 0,
    });
  });

  it('ROUND_INTRO → QUESTION records qStart/qSeq and schedules bots', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'ROUND_INTRO',
      phaseSeq: 2,
      itemIdx: 1,
      players: [
        player('u1'),
        player('bot-1', { isBot: true }),
        player('bot-2', { isBot: true, eliminated: true }),
      ],
    });
    await k.engine.advance('m1', 2);
    expect(await phaseOf(k)).toEqual({ phase: 'QUESTION', seq: 3, itemIdx: 1 });
    const h = await k.redis.client.hgetall('match:m1');
    expect(h.qSeq).toBe('3');
    expect(Number(h.qStart)).toBe(Number(h.phaseStartedAt));
    const bots = k.queue.add.mock.calls.filter((c) => c[1] === 'bot');
    expect(bots).toHaveLength(1);
    expect(bots[0][2]).toEqual({
      matchId: 'm1',
      itemIdx: 1,
      userId: 'bot-1',
      expectedSeq: 3,
    });
    const opts = bots[0][3] as { jobId: string; delay: number };
    expect(opts.jobId).toBe('m1-bot-bot-1-1');
    expect(opts.delay).toBeGreaterThanOrEqual(BOT_MIN_DELAY_MS);
    expect(opts.delay).toBeLessThan(BOT_MIN_DELAY_MS + 6000);
  });

  it('QUESTION → LOCKED for the short lock window', async () => {
    const k = makeEngine();
    await seedMatch(k, { phase: 'QUESTION', phaseSeq: 3 });
    await k.engine.advance('m1', 3);
    expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED', seq: 4 });
    expect(k.queue.add.mock.calls[0][3]).toMatchObject({
      delay: PHASE_MS.LOCKED,
    });
  });

  it('LOCKED → REVEAL emits results, resets missed streaks and persists answers', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'QUESTION',
      phaseSeq: 3,
      players: [
        player('u1'),
        player('u2', { streak: 2 }),
        player('s1', { role: 'SPECTATOR' }),
      ],
    });
    await k.engine.answer('m1', 'u1', answerDto(0, 3, right(1), 'ans-1'));
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION' });
    await k.engine.advance('m1', 3);
    await k.engine.advance('m1', 4);
    expect(await phaseOf(k)).toMatchObject({ phase: 'REVEAL', seq: 5 });

    const reveal = k.realtime.events('match:reveal')[0].payload as any;
    expect(reveal.correct).toEqual({ optionId: 'i1o1' });
    expect(reveal.perPlayer).toHaveLength(2);
    expect(reveal.perPlayer.find((p: any) => p.userId === 'u1')).toMatchObject({
      isCorrect: true,
      streak: 1,
    });
    expect(reveal.perPlayer.find((p: any) => p.userId === 'u2')).toEqual({
      userId: 'u2',
      payload: null,
      isCorrect: false,
      ms: 0,
      points: 0,
      streak: 0,
    });
    expect((await ctxPlayers(k)).u2.streak).toBe(0);
    expect(k.prisma.answer.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          id: 'ans-1',
          matchId: 'm1',
          userId: 'u1',
          itemIdx: 0,
          isCorrect: true,
        }),
      ],
      skipDuplicates: true,
    });
  });

  it('REVEAL with nobody answering skips createMany and the host says "nobody"', async () => {
    const k = makeEngine({ flags: { ai_host: true } });
    await seedMatch(k, { phase: 'LOCKED', phaseSeq: 4 });
    await k.engine.advance('m1', 4);
    expect(k.prisma.answer.createMany).not.toHaveBeenCalled();
    const line = k.realtime.events('match:host_line')[0].payload as any;
    expect(line).toMatchObject({ mood: 'nobody', audioUrl: null });
    expect(typeof line.text).toBe('string');
  });

  it('REVEAL → ROUND_INTRO for the next item', async () => {
    const k = makeEngine();
    await seedMatch(k, { phase: 'REVEAL', phaseSeq: 5, itemIdx: 0 });
    await k.engine.advance('m1', 5);
    expect(await phaseOf(k)).toEqual({
      phase: 'ROUND_INTRO',
      seq: 6,
      itemIdx: 1,
    });
  });

  it('REVEAL → LEADERBOARD at a round boundary, then ROUND_INTRO', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      doc: mcqDoc(7),
      phase: 'REVEAL',
      phaseSeq: 5,
      itemIdx: 4,
      players: [player('u1', { score: 10 }), player('u2', { score: 30 })],
    });
    await k.engine.advance('m1', 5);
    expect(await phaseOf(k)).toMatchObject({
      phase: 'LEADERBOARD',
      itemIdx: 4,
    });
    const lb = k.realtime.events('match:leaderboard')[0].payload as any;
    expect(lb.standings.map((s: any) => s.userId)).toEqual(['u2', 'u1']);
    expect(lb.teams).toBeNull();
    await k.engine.advance('m1', 6);
    expect(await phaseOf(k)).toEqual({
      phase: 'ROUND_INTRO',
      seq: 7,
      itemIdx: 5,
    });
    expect((await k.state.meta('m1'))!.roundIdx).toBe(1);
  });

  it.each([
    ['after the last item', {}, 2],
    ['once bingo is won', { bingoWon: true }, 0],
    ['when no active player is left', { allGone: true }, 0],
  ])('REVEAL → PODIUM %s', async (_l, o: any, itemIdx) => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'REVEAL',
      phaseSeq: 5,
      itemIdx,
      players: o.allGone
        ? [
            player('u1', { connected: false }),
            player('u2', { eliminated: true }),
          ]
        : undefined,
    });
    if (o.bingoWon) await k.redis.client.hset('match:m1', 'bingoWon', 'u1');
    await k.engine.advance('m1', 5);
    expect(await phaseOf(k)).toMatchObject({ phase: 'PODIUM', seq: 6 });
  });

  it('PODIUM → ENDED expires the match keys and schedules nothing', async () => {
    const k = makeEngine();
    await seedMatch(k, { phase: 'PODIUM', phaseSeq: 9 });
    await k.engine.advance('m1', 9);
    expect(await phaseOf(k)).toMatchObject({ phase: 'ENDED', seq: 10 });
    expect(k.queue.add).not.toHaveBeenCalled();
    const expired = k.redis.client.expire.mock.calls.map((c) => c[0]);
    expect(expired).toEqual(
      expect.arrayContaining(['match:m1', 'match:m1:ctx', 'match:m1:players']),
    );
    expect(k.redis.client.expire).toHaveBeenCalledWith('match:m1', 600);
  });

  it('PAUSED: the pause timer aborts a match nobody came back to', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'PAUSED',
      phaseSeq: 7,
      players: [
        player('u1', { connected: false, score: 40 }),
        player('bot', { isBot: true }),
      ],
    });
    await k.engine.advance('m1', 7);
    expect(await phaseOf(k)).toMatchObject({ phase: 'ABORTED', seq: 8 });
    expect(k.prisma.match.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { status: 'ABORTED', endedAt: expect.any(Date) },
    });
    expect(k.prisma.matchPlayer.updateMany).toHaveBeenCalledWith({
      where: { matchId: 'm1', userId: 'u1' },
      data: { finalScore: 40, bestStreak: 0 },
    });
    expect(k.rooms.setCurrentMatch).toHaveBeenCalledWith('room-1', null);
    expect(k.rooms.setStatus).toHaveBeenCalledWith('room-1', 'OPEN');
  });

  it('PAUSED: the pause timer leaves the match alone when a human is connected', async () => {
    const k = makeEngine();
    await seedMatch(k, { phase: 'PAUSED', phaseSeq: 7 });
    await k.engine.advance('m1', 7);
    expect(await phaseOf(k)).toMatchObject({ phase: 'PAUSED', seq: 7 });
    expect(k.prisma.match.update).not.toHaveBeenCalled();
  });
});

describe('MatchEngine.answer', () => {
  it('throws for an unknown match', async () => {
    const k = makeEngine();
    await expect(
      k.engine.answer('nope', 'u1', answerDto(0, 1, right(1))),
    ).rejects.toMatchObject(codeOf('MATCH_NOT_FOUND'));
  });

  it.each([
    [
      'the phase is not QUESTION/LOCKED',
      { phase: 'ROUND_INTRO' },
      answerDto(0, 5, right(1)),
    ],
    ['the item index differs', {}, answerDto(1, 5, right(2))],
    ['the question seq differs', {}, answerDto(0, 4, right(1))],
  ])('wrong_phase when %s', async (_l, seed: any, dto) => {
    const k = makeEngine();
    await seedMatch(k, { phaseSeq: 5, ...seed });
    await expect(k.engine.answer('m1', 'u1', dto)).resolves.toEqual({
      status: 'wrong_phase',
    });
  });

  it('accepts during LOCKED with the question seq', async () => {
    const k = makeEngine();
    await seedMatch(k, { phaseSeq: 5 });
    await k.engine.advance('m1', 5);
    expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED', seq: 6 });
    await expect(
      k.engine.answer('m1', 'u1', answerDto(0, 5, right(1))),
    ).resolves.toMatchObject({ status: 'accepted' });
  });

  it.each([
    ['unknown', 'ghost'],
    ['a spectator', 's1'],
    ['eliminated', 'dead'],
  ])('not_player when the user is %s', async (_l, userId) => {
    const k = makeEngine();
    await seedMatch(k, {
      players: [
        player('u1'),
        player('s1', { role: 'SPECTATOR' }),
        player('dead', { eliminated: true }),
      ],
    });
    await expect(
      k.engine.answer('m1', userId, answerDto(0, 5, right(1))),
    ).resolves.toEqual({ status: 'not_player' });
  });

  it('locked when the player is locked out', async () => {
    const k = makeEngine();
    await seedMatch(k, { players: [player('u1', { lockedOut: true })] });
    await expect(
      k.engine.answer('m1', 'u1', answerDto(0, 5, right(1))),
    ).resolves.toEqual({ status: 'locked' });
  });

  it('locked in buzzer mode unless the player holds the buzz', async () => {
    const k = makeEngine();
    await seedMatch(k, { rules: { buzzer: { enabled: true } } });
    await expect(
      k.engine.answer('m1', 'u1', answerDto(0, 5, right(1))),
    ).resolves.toEqual({ status: 'locked' });
    await k.state.claimBuzz('m1', 0, 'u2');
    await expect(
      k.engine.answer('m1', 'u1', answerDto(0, 5, right(1))),
    ).resolves.toEqual({ status: 'locked' });
    await expect(
      k.engine.answer('m1', 'u2', answerDto(0, 5, right(1))),
    ).resolves.toMatchObject({ status: 'accepted' });
    expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED' });
  });

  it('late after the item time plus the lock window, accepted exactly at it', async () => {
    const now = 1_700_000_000_000;
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const limit = 30_000 + PHASE_MS.LOCKED;
    const k = makeEngine();
    await seedMatch(k, { questionAgoMs: limit + 1 });
    await expect(
      k.engine.answer('m1', 'u1', answerDto(0, 5, right(1))),
    ).resolves.toEqual({ status: 'late' });
    const k2 = makeEngine();
    await seedMatch(k2, { questionAgoMs: limit });
    await expect(
      k2.engine.answer('m1', 'u1', answerDto(0, 5, right(1))),
    ).resolves.toEqual({ status: 'accepted', serverMs: limit });
  });

  it.each([
    [0, 1000],
    [100, 950],
    [300, 850],
    [5000, 850],
  ])(
    'subtracts half the rtt (rtt %i → %i ms), capped at 150',
    async (rtt, ms) => {
      jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
      const k = makeEngine();
      await seedMatch(k, { questionAgoMs: 1000 });
      await expect(
        k.engine.answer('m1', 'u1', answerDto(0, 5, right(1)), rtt),
      ).resolves.toEqual({ status: 'accepted', serverMs: ms });
    },
  );

  it('never reports a negative latency', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const k = makeEngine();
    await seedMatch(k, { questionAgoMs: 10 });
    await expect(
      k.engine.answer('m1', 'u1', answerDto(0, 5, right(1)), 300),
    ).resolves.toEqual({ status: 'accepted', serverMs: 0 });
  });

  it('dup for a second answer, keeping the first', async () => {
    const k = makeEngine();
    await seedMatch(k, { players: [player('u1'), player('u2'), player('u3')] });
    const first = await k.engine.answer(
      'm1',
      'u1',
      answerDto(0, 5, right(1), 'x'),
    );
    const again = await k.engine.answer(
      'm1',
      'u1',
      answerDto(0, 5, wrong(1), 'y'),
    );
    expect(again).toEqual({ status: 'dup', serverMs: first.serverMs });
    const stored = await k.state.answers('m1', 0);
    expect(stored.u1).toMatchObject({ answerId: 'x', isCorrect: true });
    expect((await ctxPlayers(k)).u1.answered).toBe(1);
  });

  it('scores a correct answer and updates streak, counts and answer_count', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      players: [
        player('u1', { streak: 1, bestStreak: 1 }),
        player('u2'),
        player('u3'),
      ],
      questionAgoMs: 0,
    });
    const res = await k.engine.answer('m1', 'u1', answerDto(0, 5, right(1)));
    expect(res.status).toBe('accepted');
    const u1 = (await ctxPlayers(k)).u1;
    expect(u1).toMatchObject({
      streak: 2,
      bestStreak: 2,
      answered: 1,
      correct: 1,
    });
    expect(u1.score).toBeGreaterThan(1200);
    expect(u1.score).toBeLessThanOrEqual(1250);
    expect(k.realtime.events('match:answer_count')[0].payload).toMatchObject({
      itemIdx: 0,
      answered: 1,
      total: 3,
    });
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION' });
  });

  it('locks the item once every active player has answered', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      players: [
        player('u1'),
        player('u2'),
        player('away', { connected: false }),
      ],
    });
    await k.engine.answer('m1', 'u1', answerDto(0, 5, wrong(1)));
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION' });
    await k.engine.answer('m1', 'u2', answerDto(0, 5, wrong(1)));
    expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED', seq: 6 });
    expect((await ctxPlayers(k)).u2).toMatchObject({
      streak: 0,
      correct: 0,
      answered: 1,
    });
  });

  it('SHOWDOWN: the first correct answer locks; a later correct one is beaten', async () => {
    const k = makeEngine();
    await seedMatch(k, { kind: 'SHOWDOWN' });
    await expect(
      k.engine.answer('m1', 'u1', answerDto(0, 5, right(1))),
    ).resolves.toMatchObject({ status: 'accepted' });
    expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED' });
    await expect(
      k.engine.answer('m1', 'u2', answerDto(0, 5, right(1))),
    ).resolves.toMatchObject({ status: 'beaten' });
    const p = await ctxPlayers(k);
    expect(p.u1.score).toBeGreaterThan(0);
    expect(p.u2.score).toBe(0);
    expect((await k.state.answers('m1', 0)).u2.points).toBe(0);
  });

  it('wager mode pays the wager on a hit and charges it on a miss', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      rules: { wager: { enabled: true, min: 10, max: 500 } },
      players: [
        player('u1', { score: 200, wager: 150 }),
        player('u2', { score: 200, wager: 80 }),
        player('u3'),
      ],
    });
    await k.engine.answer('m1', 'u1', answerDto(0, 5, right(1)));
    await k.engine.answer('m1', 'u2', answerDto(0, 5, wrong(1)));
    const p = await ctxPlayers(k);
    expect(p.u1.score).toBe(350);
    expect(p.u2.score).toBe(120);
  });

  it('minefield costs a life and eliminates at zero', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      rules: { minefield: { enabled: true, lives: 2 } },
      players: [
        player('u1', { lives: 2 }),
        player('u2', { lives: 1 }),
        player('u3'),
      ],
    });
    await k.engine.answer('m1', 'u1', answerDto(0, 5, wrong(1)));
    await k.engine.answer('m1', 'u2', answerDto(0, 5, wrong(1)));
    const p = await ctxPlayers(k);
    expect(p.u1).toMatchObject({ lives: 1, eliminated: false });
    expect(p.u2).toMatchObject({ lives: 0, eliminated: true });
    expect(
      k.realtime
        .events('match:player_eliminated')
        .map((e: any) => e.payload.userId),
    ).toEqual(['u2']);
  });

  it('sudden death eliminates on the first miss', async () => {
    const k = makeEngine();
    await seedMatch(k, { rules: { suddenDeath: true } });
    await k.engine.answer('m1', 'u1', answerDto(0, 5, wrong(1)));
    expect((await ctxPlayers(k)).u1.eliminated).toBe(true);
  });

  it('buzzer miss locks the player out and frees the buzz', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      rules: { buzzer: { enabled: true, lockoutAfterWrong: true } },
    });
    await k.state.claimBuzz('m1', 0, 'u1');
    await k.engine.answer('m1', 'u1', answerDto(0, 5, wrong(1)));
    expect((await ctxPlayers(k)).u1.lockedOut).toBe(true);
    expect(await k.state.buzzWinner('m1', 0)).toBeNull();
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION' });
  });

  it('bingo: a correct answer marks the card, pays the line bonus and flags the win', async () => {
    const k = makeEngine();
    const pool = Array.from({ length: 9 }, (_, n) => ({
      id: `p${n}`,
      text: `${n}`,
    }));
    const doc = mcqDoc(3, { pool });
    doc.items[0].poolOptionId = 'p2';
    await seedMatch(k, {
      doc,
      rules: { bingo: { enabled: true, size: 3 } },
      players: [
        player('u1', {
          card: pool.map((p) => p.id),
          marked: ['p0', 'p1'],
          bingoLines: 0,
        }),
        player('u2'),
      ],
      questionAgoMs: 0,
    });
    const res = await k.engine.answer('m1', 'u1', answerDto(0, 5, right(1)));
    expect(res.status).toBe('accepted');
    const u1 = (await ctxPlayers(k)).u1;
    expect(u1.marked).toEqual(['p0', 'p1', 'p2']);
    expect(u1.bingoLines).toBe(1);
    expect(u1.score).toBeGreaterThan(3000 + 1200);
    expect(k.realtime.events('match:bingo')[0].payload).toMatchObject({
      userId: 'u1',
      lines: 1,
      marked: 3,
    });
    expect(await k.redis.client.hget('match:m1', 'bingoWon')).toBe('u1');
  });
});

describe('MatchEngine.wager', () => {
  const rules = { wager: { enabled: true, min: 10, max: 500 } };

  it.each([
    [1000, 300, 300],
    [5, 300, 10],
    [123.6, 300, 124],
    [400, 900, 400],
    [9999, 900, 500],
    [100, 0, 10],
  ])('wager %d with score %d clamps to %d', async (points, score, expected) => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'ROUND_INTRO',
      rules,
      players: [player('u1', { score })],
    });
    await expect(k.engine.wager('m1', 'u1', 0, points)).resolves.toEqual({
      ok: true,
      wager: expected,
    });
    expect((await ctxPlayers(k)).u1.wager).toBe(expected);
  });

  it('the official wager-party mode accepts a positive bet from a zero score', async () => {
    const official = OFFICIAL_MODES.find((m) => m.slug === 'wager-party')!;
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'ROUND_INTRO',
      rules: official.rules,
      players: [player('u1', { score: 0 })],
    });
    const res = await k.engine.wager('m1', 'u1', 0, 300);
    expect(res.ok).toBe(true);
    expect(res.wager).toBeGreaterThan(0);
    expect(res.wager).toBe(
      clampWager(300, mergeRules(official.rules).wager, 0),
    );
  });

  it('accepts during QUESTION too', async () => {
    const k = makeEngine();
    await seedMatch(k, { rules, players: [player('u1', { score: 100 })] });
    await expect(k.engine.wager('m1', 'u1', 0, 50)).resolves.toEqual({
      ok: true,
      wager: 50,
    });
  });

  it.each([
    ['wagers are disabled', { rules: {} }, 'u1', 0],
    ['the phase is REVEAL', { rules, phase: 'REVEAL' }, 'u1', 0],
    ['the item differs', { rules }, 'u1', 1],
    ['the user is a spectator', { rules }, 's1', 0],
    ['the user is unknown', { rules }, 'ghost', 0],
  ])('refuses when %s', async (_l, seed: any, userId, itemIdx) => {
    const k = makeEngine();
    await seedMatch(k, {
      ...seed,
      players: [player('u1'), player('s1', { role: 'SPECTATOR' })],
    });
    await expect(k.engine.wager('m1', userId, itemIdx, 50)).resolves.toEqual({
      ok: false,
    });
  });

  it('refuses after the player has answered and for an unknown match', async () => {
    const k = makeEngine();
    await seedMatch(k, { rules, players: [player('u1'), player('u2')] });
    await k.engine.answer('m1', 'u1', answerDto(0, 5, right(1)));
    await expect(k.engine.wager('m1', 'u1', 0, 50)).resolves.toEqual({
      ok: false,
    });
    await expect(k.engine.wager('nope', 'u1', 0, 50)).resolves.toEqual({
      ok: false,
    });
  });
});

describe('MatchEngine.snapshot: item time and standings', () => {
  it.each([
    ['perItem 12 s', { kind: 'perItem', seconds: 12 }, 3, 12_000],
    ['no timer', { kind: 'none', seconds: 0 }, 3, 30_000],
    [
      'quiz 300 s over 3 items (clamped high)',
      { kind: 'quiz', seconds: 300 },
      3,
      30_000,
    ],
    [
      'quiz 60 s over 20 items (clamped low)',
      { kind: 'quiz', seconds: 60 },
      20,
      8_000,
    ],
    ['quiz 100 s over 5 items', { kind: 'quiz', seconds: 100 }, 5, 20_000],
  ])('itemTimeMs: %s', async (_l, timer: any, count, expected) => {
    const k = makeEngine();
    await seedMatch(k, {
      doc: mcqDoc(count),
      rules: { timer },
      phase: 'LEADERBOARD',
    });
    expect((await k.engine.snapshot('m1')).itemTimeMs).toBe(expected);
  });

  it('ranks by score, then best streak, then earliest join; spectators are left out', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'LEADERBOARD',
      players: [
        player('a', { score: 100, bestStreak: 1, joinedAtItem: 0 }),
        player('b', { score: 100, bestStreak: 2, joinedAtItem: 3 }),
        player('c', { score: 100, bestStreak: 2, joinedAtItem: 1 }),
        player('d', { score: 200 }),
        player('s', { role: 'SPECTATOR', score: 999 }),
      ],
    });
    const snap = await k.engine.snapshot('m1');
    expect(snap.standings.map((s) => [s.userId, s.rank])).toEqual([
      ['d', 1],
      ['c', 2],
      ['b', 3],
      ['a', 4],
    ]);
    expect(snap.teams).toBeNull();
    expect(snap.players).toHaveLength(5);
  });

  it('sums team scores and sorts teams', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'LEADERBOARD',
      rules: { team: { enabled: true, size: 2 } },
      players: [
        player('a', { team: 0, score: 10 }),
        player('b', { team: 1, score: 50 }),
        player('c', { team: 0, score: 20 }),
        player('d', { team: 1, score: 5 }),
      ],
    });
    expect((await k.engine.snapshot('m1')).teams).toEqual([
      { team: 1, score: 55, members: ['b', 'd'] },
      { team: 0, score: 30, members: ['c', 'a'] },
    ]);
  });

  it('shows the sanitized item, my answer, and the reveal only in REVEAL', async () => {
    const k = makeEngine();
    await seedMatch(k, { players: [player('u1'), player('u2'), player('u3')] });
    await k.engine.answer('m1', 'u1', answerDto(0, 5, right(1), 'mine'));
    const q = await k.engine.snapshot('m1', 'u1');
    expect(q).toMatchObject({
      phase: 'QUESTION',
      questionSeq: 5,
      answered: 1,
      reveal: null,
      myAnswer: { answerId: 'mine' },
    });
    expect((q.item as any).input.correctOptionId).toBeUndefined();
    expect((await k.engine.snapshot('m1', 'u2')).myAnswer).toBeNull();
    await k.engine.advance('m1', 5);
    await k.engine.advance('m1', 6);
    expect((await k.engine.snapshot('m1')).reveal).toEqual({
      optionId: 'i1o1',
    });
    await expect(k.engine.snapshot('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('MatchEngine podium', () => {
  async function podium(k: EngineKit, kind: 'ROOM' | 'SHOWDOWN' = 'ROOM') {
    await seedMatch(k, {
      kind,
      phase: 'REVEAL',
      phaseSeq: 5,
      itemIdx: 2,
      players: [
        player('u1', { score: 12_000, bestStreak: 3 }),
        player('u2', { score: 100, bestStreak: 1 }),
        player('bot', { isBot: true, score: 5000 }),
        player('s1', { role: 'SPECTATOR', score: 0 }),
      ],
    });
    k.prisma.answer.findMany.mockResolvedValue([
      { userId: 'u1', isCorrect: true, latencyMs: 1000 },
      { userId: 'u1', isCorrect: true, latencyMs: 2000 },
      { userId: 'u1', isCorrect: true, latencyMs: 3000 },
      { userId: 'u2', isCorrect: true, latencyMs: 500 },
      { userId: 'u2', isCorrect: true, latencyMs: 700 },
      { userId: 'u2', isCorrect: false, latencyMs: 100 },
      { userId: 'bot', isCorrect: true, latencyMs: 9000 },
    ]);
    await k.engine.advance('m1', 5);
    return k.realtime.events('match:podium')[0]?.payload as any;
  }

  it('clamps XP to [5, 200], skips bots, and writes final results', async () => {
    const k = makeEngine();
    const finished = jest.fn().mockResolvedValue(undefined);
    k.engine.onFinish(finished);
    const p = await podium(k);
    expect(await phaseOf(k)).toMatchObject({ phase: 'PODIUM', seq: 6 });
    expect(p.xp).toEqual({ u1: 200, u2: 5 });
    expect(p.standings.map((s: any) => s.userId)).toEqual(['u1', 'bot', 'u2']);
    expect(p.recapPending).toBe(false);
    expect(k.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(k.prisma.matchPlayer.updateMany).toHaveBeenCalledWith({
      where: { matchId: 'm1', userId: 'u1' },
      data: { finalScore: 12_000, finalRank: 1, bestStreak: 3, xpAwarded: 200 },
    });
    expect(k.prisma.matchPlayer.updateMany).toHaveBeenCalledWith({
      where: { matchId: 'm1', userId: 'bot' },
      data: { finalScore: 5000, finalRank: 2, bestStreak: 0, xpAwarded: 0 },
    });
    expect(k.prisma.user.update).toHaveBeenCalledTimes(2);
    expect(k.prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u2' },
      data: { xp: { increment: 5 } },
    });
    expect(k.prisma.match.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { status: 'FINISHED', endedAt: expect.any(Date) },
    });
    expect(k.prisma.quiz.update).toHaveBeenCalledWith({
      where: { id: 'quiz-1' },
      data: { plays: { increment: 3 }, finishes: { increment: 3 } },
    });
    expect(k.rooms.setCurrentMatch).toHaveBeenCalledWith('room-1', null);
    expect(k.rooms.setStatus).toHaveBeenCalledWith('room-1', 'OPEN');
    expect(k.realtime.setPresence).toHaveBeenCalledWith('u1', {
      status: 'in_room',
      roomId: 'room-1',
    });
    expect(finished).toHaveBeenCalledWith('m1', [
      { userId: 'u1', score: 12_000, rank: 1, xp: 200 },
      { userId: 'u2', score: 100, rank: 3, xp: 5 },
    ]);
  });

  it('awards fastest thumb, sharpshooter and on fire', async () => {
    const k = makeEngine();
    const p = await podium(k);
    expect(p.awards).toEqual([
      { key: 'fastest_thumb', userId: 'u2', name: 'u2', value: 600 },
      { key: 'sharpshooter', userId: 'u1', name: 'u1', value: 100 },
      { key: 'on_fire', userId: 'u1', name: 'u1', value: 3 },
    ]);
  });

  it('gives no awards when nobody qualifies', async () => {
    const k = makeEngine();
    await seedMatch(k, { phase: 'REVEAL', phaseSeq: 5, itemIdx: 2 });
    k.prisma.answer.findMany.mockResolvedValue([
      { userId: 'u1', isCorrect: true, latencyMs: 100 },
      { userId: 'u1', isCorrect: false, latencyMs: 100 },
    ]);
    await k.engine.advance('m1', 5);
    expect(
      (k.realtime.events('match:podium')[0].payload as any).awards,
    ).toEqual([]);
  });

  it('schedules a rematch when the room asks for one', async () => {
    const k = makeEngine();
    k.prisma.room.findUnique.mockResolvedValue({
      status: 'OPEN',
      settings: { autoRematch: true },
    });
    await podium(k);
    expect(k.queue.add).toHaveBeenCalledWith(
      'match-phase',
      'rematch',
      {
        roomId: 'room-1',
        matchId: 'm1',
        quizId: 'quiz-1',
        modeId: 'mode-1',
        kind: 'ROOM',
      },
      expect.objectContaining({
        delay: PHASE_MS.PODIUM + 5000,
        jobId: 'rematch-m1',
      }),
    );
    expect(
      k.realtime.events('room:rematch_scheduled')[0].payload,
    ).toMatchObject({
      roomId: 'room-1',
      afterMatchId: 'm1',
    });
  });

  it.each([
    ['autoRematch is off', { status: 'OPEN', settings: {} }],
    [
      'the room is closed',
      { status: 'CLOSED', settings: { autoRematch: true } },
    ],
    ['the room is gone', null],
  ])('no rematch when %s', async (_l, room) => {
    const k = makeEngine();
    k.prisma.room.findUnique.mockResolvedValue(room);
    await podium(k);
    expect(k.queue.add.mock.calls.some((c) => c[1] === 'rematch')).toBe(false);
  });

  it('never rematches a showdown and queues the recap when AI is available', async () => {
    const k = makeEngine();
    k.ai.isAvailable.mockReturnValue(true);
    const p = await podium(k, 'SHOWDOWN');
    expect(k.prisma.room.findUnique).not.toHaveBeenCalled();
    expect(p.recapPending).toBe(true);
    expect(k.queue.add).toHaveBeenCalledWith(
      'match-recap',
      'recap',
      { matchId: 'm1' },
      { jobId: 'recap-m1' },
    );
  });

  it('a failing finish hook does not break the podium', async () => {
    const k = makeEngine();
    k.engine.onFinish(() => Promise.reject(new Error('boom')));
    await podium(k);
    await new Promise((r) => setImmediate(r));
    expect(await phaseOf(k)).toMatchObject({ phase: 'PODIUM' });
  });
});

describe('MatchEngine rematch job', () => {
  const job = {
    roomId: 'room-1',
    matchId: 'm1',
    quizId: 'quiz-1',
    modeId: 'mode-1',
    kind: 'ROOM',
  };
  const run = (k: EngineKit) =>
    k.queue.run('match-phase', { name: 'rematch', data: job });
  const cancelled = (k: EngineKit) =>
    k.realtime
      .events('room:rematch_cancelled')
      .map((e: any) => e.payload.reason);

  function arrange(
    k: EngineKit,
    room: unknown,
    connected: string[],
    members: string[],
  ) {
    k.prisma.room.findUnique.mockResolvedValue(room);
    k.rooms.connectedSet.mockResolvedValue(new Set(connected));
    k.prisma.roomMember.findMany.mockResolvedValue(
      members.map((userId) => ({ userId })),
    );
    return jest.spyOn(k.engine, 'start').mockResolvedValue({ matchId: 'm2' });
  }
  const room = (patch: Record<string, unknown> = {}) => ({
    status: 'OPEN',
    hostUserId: 'u1',
    settings: { autoRematch: true },
    ...patch,
  });

  it('starts the next match with the same quiz and mode', async () => {
    const k = makeEngine();
    const start = arrange(k, room(), ['u1', 'u2'], ['u1', 'u2']);
    await run(k);
    expect(start).toHaveBeenCalledWith('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'mode-1',
      kind: 'ROOM',
    });
    expect(cancelled(k)).toEqual([]);
  });

  it.each([
    ['closed room', room({ status: 'CLOSED' }), ['u1', 'u2'], []],
    ['missing room', null, ['u1', 'u2'], []],
    ['a match already running', room({ status: 'IN_MATCH' }), ['u1', 'u2'], []],
    [
      'autoRematch turned off',
      room({ settings: {} }),
      ['u1', 'u2'],
      ['disabled'],
    ],
    ['the host away', room(), ['u2', 'u3'], ['host_away']],
    ['fewer than two present', room(), ['u1'], ['not_enough_players']],
  ])('does not start with %s', async (_l, r, connected, reasons) => {
    const k = makeEngine();
    const start = arrange(k, r, connected, ['u1', 'u2', 'u3']);
    await run(k);
    expect(start).not.toHaveBeenCalled();
    expect(cancelled(k)).toEqual(reasons);
  });

  it('reports start_failed when start throws', async () => {
    const k = makeEngine();
    arrange(k, room(), ['u1', 'u2'], ['u1', 'u2']).mockRejectedValue(
      new Error('x'),
    );
    await run(k);
    expect(cancelled(k)).toEqual(['start_failed']);
  });
});

describe('MatchEngine disconnect, pause and host migration', () => {
  it('pauses when the last connected human drops, then aborts when the timer fires', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'QUESTION',
      phaseSeq: 5,
      players: [
        player('u1'),
        player('u2', { connected: false }),
        player('bot', { isBot: true }),
      ],
      hostUserId: 'u9',
    });
    await k.engine.onDisconnect('m1', 'u1');
    expect(await phaseOf(k)).toMatchObject({ phase: 'PAUSED', seq: 6 });
    expect(
      Number((await k.redis.client.hgetall('match:m1')).pausedAt),
    ).toBeGreaterThan(0);
    const [, name, data, opts] = k.queue.add.mock.calls[0];
    expect([name, data]).toEqual([
      'advance',
      { matchId: 'm1', expectedSeq: 6 },
    ]);
    expect(opts).toMatchObject({ delay: PAUSE_ABORT_MS, jobId: 'm1-6' });

    await k.queue.run('match-phase', { name, data });
    expect(await phaseOf(k)).toMatchObject({ phase: 'ABORTED', seq: 7 });
    expect(k.prisma.match.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { status: 'ABORTED', endedAt: expect.any(Date) },
    });
    expect(k.rooms.setStatus).toHaveBeenCalledWith('room-1', 'OPEN');
  });

  it('a reconnect resumes at ROUND_INTRO and makes the pause timer stale', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'QUESTION',
      phaseSeq: 5,
      itemIdx: 1,
      players: [player('u1')],
    });
    await k.engine.onDisconnect('m1', 'u1');
    const pauseJob = k.queue.add.mock.calls[0];
    await k.engine.onReconnect('m1', 'u1');
    expect(await phaseOf(k)).toEqual({
      phase: 'ROUND_INTRO',
      seq: 7,
      itemIdx: 1,
    });
    expect((await ctxPlayers(k)).u1.connected).toBe(true);
    await k.queue.run('match-phase', { name: pauseJob[1], data: pauseJob[2] });
    expect(await phaseOf(k)).toMatchObject({ phase: 'ROUND_INTRO', seq: 7 });
  });

  it('resumes item 0 when paused before the first item', async () => {
    const k = makeEngine();
    await seedMatch(k, { phase: 'PAUSED', phaseSeq: 2, itemIdx: -1 });
    await k.engine.onReconnect('m1', 'u1');
    expect(await phaseOf(k)).toMatchObject({
      phase: 'ROUND_INTRO',
      itemIdx: 0,
    });
  });

  it('a reconnect outside PAUSED only marks the player connected', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      players: [player('u1', { connected: false }), player('u2')],
    });
    await k.engine.onReconnect('m1', 'u1');
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION', seq: 5 });
    expect((await ctxPlayers(k)).u1.connected).toBe(true);
  });

  it('does not pause while another human is connected', async () => {
    const k = makeEngine();
    await seedMatch(k, { hostUserId: 'u9' });
    await k.engine.onDisconnect('m1', 'u1');
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION', seq: 5 });
    expect((await ctxPlayers(k)).u1.connected).toBe(false);
    expect(k.queue.add).not.toHaveBeenCalled();
  });

  it.each(['PODIUM', 'ENDED', 'ABORTED', 'PAUSED'] as const)(
    'does not pause in %s',
    async (phase) => {
      const k = makeEngine();
      await seedMatch(k, { phase, players: [player('u1')], hostUserId: 'u9' });
      await k.engine.onDisconnect('m1', 'u1');
      expect(await phaseOf(k)).toMatchObject({ phase, seq: 5 });
    },
  );

  it('ignores unknown matches and users', async () => {
    const k = makeEngine();
    await k.engine.onDisconnect('nope', 'u1');
    await k.engine.onReconnect('nope', 'u1');
    await seedMatch(k, { players: [player('u1')], hostUserId: 'u9' });
    await k.engine.onDisconnect('m1', 'ghost');
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION' });
    expect(k.queue.add).not.toHaveBeenCalled();
  });

  it('a host disconnect schedules a host check that migrates the host', async () => {
    const k = makeEngine();
    await seedMatch(k, { hostUserId: 'u1' });
    k.rooms.migrateHost.mockResolvedValue('u2');
    await k.engine.onDisconnect('m1', 'u1');
    const [, name, data, opts] = k.queue.add.mock.calls[0] as any[];
    expect(name).toBe('hostcheck');
    expect(data).toEqual({ matchId: 'm1', userId: 'u1' });
    expect(opts.delay).toBe(HOST_CHECK_MS);
    expect(opts.jobId).toMatch(/^m1-hostcheck-\d+$/);
    await k.queue.run('match-phase', { name, data });
    expect(k.rooms.migrateHost).toHaveBeenCalledWith('room-1');
    expect((await k.state.meta('m1'))!.hostUserId).toBe('u2');
  });

  it('the host check does nothing when the host came back or changed', async () => {
    const k = makeEngine();
    await seedMatch(k, { hostUserId: 'u1' });
    await k.queue.run('match-phase', {
      name: 'hostcheck',
      data: { matchId: 'm1', userId: 'u1' },
    });
    await k.queue.run('match-phase', {
      name: 'hostcheck',
      data: { matchId: 'm1', userId: 'u2' },
    });
    expect(k.rooms.migrateHost).not.toHaveBeenCalled();
  });

  it('the abortcheck job aborts only a PAUSED match with nobody connected', async () => {
    const k = makeEngine();
    await seedMatch(k, { phase: 'PAUSED', phaseSeq: 3 });
    await k.queue.run('match-phase', {
      name: 'abortcheck',
      data: { matchId: 'm1' },
    });
    expect(await phaseOf(k)).toMatchObject({ phase: 'PAUSED' });
    await k.state.updatePlayer('m1', 'u1', { connected: false });
    await k.state.updatePlayer('m1', 'u2', { connected: false });
    await k.queue.run('match-phase', {
      name: 'abortcheck',
      data: { matchId: 'm1' },
    });
    expect(await phaseOf(k)).toMatchObject({ phase: 'ABORTED' });
  });
});

describe('MatchEngine.setRole and late joiners', () => {
  it.each(['PODIUM', 'ENDED', 'ABORTED'] as const)(
    'ignores role changes in %s',
    async (phase) => {
      const k = makeEngine();
      await seedMatch(k, { phase });
      await k.engine.setRole('m1', 'u1', 'SPECTATOR');
      expect((await ctxPlayers(k)).u1.role).toBe('PLAYER');
    },
  );

  it('adds an unknown user as a late player from the current item', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      itemIdx: 2,
      rules: { minefield: { enabled: true, lives: 3 } },
    });
    k.prisma.user.findUnique.mockResolvedValue({
      name: 'Nour',
      avatarUrl: 'a.png',
    });
    await k.engine.setRole('m1', 'u9', 'PLAYER');
    expect((await ctxPlayers(k)).u9).toMatchObject({
      role: 'PLAYER',
      name: 'Nour',
      joinedAtItem: 2,
      lives: 3,
      score: 0,
    });
    expect(k.prisma.matchPlayer.upsert).toHaveBeenCalledWith({
      where: { matchId_userId: { matchId: 'm1', userId: 'u9' } },
      update: {},
      create: { matchId: 'm1', userId: 'u9', joinedAtItem: 2 },
    });
    expect(k.realtime.events('match:player_joined')[0].payload).toMatchObject({
      userId: 'u9',
      role: 'PLAYER',
      joinedAtItem: 2,
    });
  });

  it('adds an unknown user as a spectator without a MatchPlayer row', async () => {
    const k = makeEngine();
    await seedMatch(k);
    await k.engine.addParticipant('m1', 'u9', false);
    expect((await ctxPlayers(k)).u9).toMatchObject({
      role: 'SPECTATOR',
      name: 'Player',
    });
    expect(k.prisma.matchPlayer.upsert).not.toHaveBeenCalled();
  });

  it('addParticipant for an existing player is a reconnect', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      players: [player('u1', { connected: false }), player('u2')],
    });
    await k.engine.addParticipant('m1', 'u1', true);
    expect((await ctxPlayers(k)).u1.connected).toBe(true);
    expect(k.realtime.events('match:player_joined')).toHaveLength(0);
  });

  it('a same-role change emits nothing', async () => {
    const k = makeEngine();
    await seedMatch(k);
    await k.engine.setRole('m1', 'u1', 'PLAYER');
    expect(k.realtime.events('match:role_changed')).toHaveLength(0);
  });

  it('promotes a spectator: fresh lives, join item, MatchPlayer row', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      itemIdx: 1,
      rules: { minefield: { enabled: true, lives: 2 } },
      players: [
        player('u1'),
        player('s1', {
          role: 'SPECTATOR',
          eliminated: true,
          lockedOut: true,
          lives: 0,
        }),
      ],
    });
    await k.engine.setRole('m1', 's1', 'PLAYER');
    expect((await ctxPlayers(k)).s1).toMatchObject({
      role: 'PLAYER',
      joinedAtItem: 1,
      eliminated: false,
      lockedOut: false,
      lives: 2,
    });
    expect(k.prisma.matchPlayer.upsert).toHaveBeenCalledTimes(1);
    expect(k.realtime.events('match:role_changed')[0].payload).toMatchObject({
      userId: 's1',
      role: 'PLAYER',
      joinedAtItem: 1,
    });
  });

  it('demotes a player: keeps the score, leaves the standings', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      players: [player('u1', { score: 700 }), player('u2')],
    });
    await k.engine.setRole('m1', 'u1', 'SPECTATOR');
    expect((await ctxPlayers(k)).u1).toMatchObject({
      role: 'SPECTATOR',
      score: 700,
    });
    expect(k.prisma.matchPlayer.upsert).not.toHaveBeenCalled();
    const snap = await k.engine.snapshot('m1');
    expect(snap.standings.map((s) => s.userId)).toEqual(['u2']);
  });
});

describe('MatchEngine buzz, media readiness and bots', () => {
  it('buzz: first claim wins and is announced; others lose', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      rules: { buzzer: { enabled: true } },
      players: [player('u1'), player('u2'), player('out', { lockedOut: true })],
    });
    await expect(k.engine.buzz('m1', 'u1', 0)).resolves.toEqual({
      status: 'won',
    });
    await expect(k.engine.buzz('m1', 'u2', 0)).resolves.toEqual({
      status: 'lost',
    });
    await expect(k.engine.buzz('m1', 'out', 0)).resolves.toEqual({
      status: 'locked',
    });
    await expect(k.engine.buzz('m1', 'ghost', 0)).resolves.toEqual({
      status: 'locked',
    });
    await expect(k.engine.buzz('m1', 'u1', 1)).resolves.toEqual({
      status: 'wrong_phase',
    });
    const events = k.realtime.events('match:buzz_winner');
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ itemIdx: 0, userId: 'u1' });
  });

  it('buzz is wrong_phase without the buzzer rule', async () => {
    const k = makeEngine();
    await seedMatch(k);
    await expect(k.engine.buzz('m1', 'u1', 0)).resolves.toEqual({
      status: 'wrong_phase',
    });
  });

  it('opens the question early once every human reports media ready', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'ROUND_INTRO',
      phaseSeq: 2,
      players: [player('u1'), player('u2'), player('bot', { isBot: true })],
    });
    await k.engine.mediaReady('m1', 'u1', 0);
    expect(await phaseOf(k)).toMatchObject({ phase: 'ROUND_INTRO' });
    await k.engine.mediaReady('m1', 'u1', 1);
    await k.engine.mediaReady('m1', 'u2', 0);
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION', seq: 3 });
  });

  it('a bot job answers the current question', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      kind: 'SHOWDOWN',
      players: [player('u1'), player('bot', { isBot: true })],
    });
    jest.spyOn(Math, 'random').mockReturnValue(0.1);
    await k.queue.run('match-phase', {
      name: 'bot',
      data: { matchId: 'm1', itemIdx: 0, userId: 'bot', expectedSeq: 5 },
    });
    expect((await k.state.answers('m1', 0)).bot).toMatchObject({
      isCorrect: true,
    });
  });

  it('a bot job misses on purpose and is dropped outside its question', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      players: [player('u1'), player('bot', { isBot: true })],
    });
    jest.spyOn(Math, 'random').mockReturnValue(0.9);
    await k.queue.run('match-phase', {
      name: 'bot',
      data: { matchId: 'm1', itemIdx: 1, userId: 'bot', expectedSeq: 5 },
    });
    expect(await k.state.answers('m1', 0)).toEqual({});
    await k.queue.run('match-phase', {
      name: 'bot',
      data: { matchId: 'm1', itemIdx: 0, userId: 'bot', expectedSeq: 5 },
    });
    expect((await k.state.answers('m1', 0)).bot).toMatchObject({
      isCorrect: false,
      payload: { optionId: 'i1o2' },
    });
  });
});

describe('MatchEngine recap worker', () => {
  it('stores the recap and broadcasts it', async () => {
    const k = makeEngine();
    const ai = k.ai as any;
    ai.isAvailable.mockReturnValue(true);
    ai.generateJson = jest.fn().mockResolvedValue({
      data: { recap: 'Great game', awards: [] },
    });
    k.prisma.match.findUnique.mockResolvedValue({
      id: 'm1',
      roomId: 'room-1',
      players: [
        {
          isBot: false,
          finalRank: 1,
          finalScore: 10,
          bestStreak: 2,
          user: { name: 'A' },
        },
        {
          isBot: true,
          finalRank: 2,
          finalScore: 5,
          bestStreak: 0,
          user: { name: 'Bot' },
        },
      ],
      quiz: { title: 'Q', lang: 'ar' },
      room: { lang: 'ar' },
    });
    await k.queue.run('match-recap', {
      name: 'recap',
      data: { matchId: 'm1' },
    });
    expect(ai.generateJson.mock.calls[0][0].user).toContain('1. A: 10 pts');
    expect(ai.generateJson.mock.calls[0][0].user).not.toContain('Bot');
    expect(k.prisma.match.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { recap: { recap: 'Great game', awards: [] } },
    });
    expect(k.realtime.events('match:recap')[0].payload).toMatchObject({
      matchId: 'm1',
      recap: 'Great game',
    });
  });

  it('skips without AI and swallows AI failures', async () => {
    const k = makeEngine();
    k.prisma.match.findUnique.mockResolvedValue({
      id: 'm1',
      players: [],
      quiz: { title: 'Q', lang: 'ar' },
      room: null,
    });
    await k.queue.run('match-recap', {
      name: 'recap',
      data: { matchId: 'm1' },
    });
    const ai = k.ai as any;
    ai.isAvailable.mockReturnValue(true);
    ai.generateJson = jest.fn().mockRejectedValue(new Error('down'));
    await k.queue.run('match-recap', {
      name: 'recap',
      data: { matchId: 'm1' },
    });
    expect(k.prisma.match.update).not.toHaveBeenCalled();
  });
});

describe('MatchEngine job ids', () => {
  it('never contain ":" (BullMQ rejects them)', async () => {
    const k = makeEngine();
    k.prisma.room.findUnique.mockResolvedValue({
      status: 'OPEN',
      settings: { autoRematch: true },
    });
    k.ai.isAvailable.mockReturnValue(true);
    await seedMatch(k, {
      id: 'c0ffee00-1111-4222-8333-444455556666',
      phase: 'ROUND_INTRO',
      phaseSeq: 2,
      itemIdx: 2,
      hostUserId: 'u1',
      players: [player('u1'), player('bot', { isBot: true })],
    });
    const id = 'c0ffee00-1111-4222-8333-444455556666';
    k.prisma.answer.findMany.mockResolvedValue([]);
    await k.engine.advance(id, 2);
    await k.engine.onDisconnect(id, 'u1');
    await k.engine.onReconnect(id, 'u1');
    const m = await k.state.meta(id);
    await k.redis.client.hset(k.state.key(id), 'phase', 'REVEAL');
    await k.engine.advance(id, m!.phaseSeq);
    const ids = jobIds(k);
    expect(ids.length).toBeGreaterThanOrEqual(6);
    for (const jobId of ids) expect(jobId).not.toContain(':');
  });
});
