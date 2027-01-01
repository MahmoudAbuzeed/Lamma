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
import { OFFICIAL_MODES, mergeRules, type ModeRules } from '../mode/mode-rules';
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

  it('plays a premium pack when the host’s plan has them, for the whole room', async () => {
    const k = makeEngine();
    arrangeStart(k, { quiz: { isPremium: true, authorId: 'lamma' } });
    const refused = k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
    await expect(refused).rejects.toMatchObject(codeOf('PREMIUM_REQUIRED'));
    expect(k.rooms.hostHasPremiumPacks).toHaveBeenCalledWith('u1');

    k.rooms.hostHasPremiumPacks.mockResolvedValue(true);
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).resolves.toEqual({ matchId: 'm1' });
  });

  it('asks nothing of the plan for a pack that is not premium, or the host’s own', async () => {
    const k = makeEngine();
    arrangeStart(k);
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    const own = makeEngine();
    arrangeStart(own, { quiz: { isPremium: true, authorId: 'u1' } });
    await own.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    expect(k.rooms.hostHasPremiumPacks).not.toHaveBeenCalled();
    expect(own.rooms.hostHasPremiumPacks).not.toHaveBeenCalled();
  });

  it('plays a private pack while its author is in the room, even after handing over the host', async () => {
    const k = makeEngine();
    arrangeStart(k, { quiz: { status: 'PRIVATE', authorId: 'u2' } });
    k.prisma.roomMember.findFirst.mockResolvedValue({ id: 'rm-2' });
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).resolves.toEqual({ matchId: 'm1' });
    expect(k.prisma.roomMember.findFirst).toHaveBeenCalledWith({
      where: { roomId: 'room-1', userId: 'u2', leftAt: null },
      select: { id: true },
    });
  });

  it('plays a pack waiting for review while its author is in the room', async () => {
    const k = makeEngine();
    arrangeStart(k, { quiz: { status: 'REVIEW', authorId: 'u2' } });
    k.prisma.roomMember.findFirst.mockResolvedValue({ id: 'rm-2' });
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).resolves.toEqual({ matchId: 'm1' });
  });

  it('hides a private pack once its author has left the room', async () => {
    const k = makeEngine();
    arrangeStart(k, { quiz: { status: 'PRIVATE', authorId: 'u2' } });
    k.prisma.roomMember.findFirst.mockResolvedValue(null);
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).rejects.toMatchObject(codeOf('QUIZ_NOT_FOUND'));
  });

  it('lets the author host their own unpublished-status quiz', async () => {
    const k = makeEngine();
    arrangeStart(k, { quiz: { status: 'DRAFT', authorId: 'u1' } });
    await expect(
      k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'classic' }),
    ).resolves.toEqual({ matchId: 'm1' });
  });

  describe('the pack of a game', () => {
    const pack = {
      status: 'UNLISTED',
      drawCount: 10,
      tags: ['game:hidden-picture'],
    };
    const ready = (flags: Record<string, boolean>, slug: string) => {
      const k = makeEngine({ flags });
      arrangeStart(k, { quiz: pack, doc: mcqDoc(40) });
      k.modes.getBySlugOrId.mockResolvedValue({ ...k.modes.mode, slug });
      return k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: slug });
    };

    it('starts in a room while its game is on', async () => {
      await expect(
        ready({ game_hidden_picture: true }, 'hidden-picture'),
      ).resolves.toEqual({ matchId: 'm1' });
    });

    it('is hidden while its game is off', async () => {
      await expect(ready({}, 'hidden-picture')).rejects.toMatchObject(
        codeOf('QUIZ_NOT_FOUND'),
      );
    });

    it('is not played by the rules of a quiz', async () => {
      await expect(
        ready({ game_hidden_picture: true }, 'classic'),
      ).rejects.toMatchObject(codeOf('MODE_NOT_APPLICABLE'));
    });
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

  it('plays at the chosen level: effective rules frozen, broadcast and in the snapshot', async () => {
    const k = makeEngine();
    arrangeStart(k);
    k.modes.getBySlugOrId.mockResolvedValue({
      ...k.modes.mode,
      slug: 'sudden-death',
      rules: {
        timer: { kind: 'perItem', seconds: 10 },
        suddenDeath: true,
        hints: 'never',
      },
    });
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'sudden-death',
      difficulty: 'EASY',
    });
    const started = k.realtime.events('match:started')[0].payload as {
      difficulty: string;
      rules: ModeRules;
    };
    expect(started).toMatchObject({
      difficulty: 'EASY',
      itemTimeMs: 15_000,
      rules: expect.objectContaining({
        timer: { kind: 'perItem', seconds: 15 },
        suddenDeath: true,
        hints: 'never',
      }),
    });
    expect(started.rules.scoring.basePoints).toBe(800);
    expect(k.prisma.match.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          difficulty: 'EASY',
          rules: expect.objectContaining({
            timer: { kind: 'perItem', seconds: 15 },
          }),
        }),
      }),
    );
    const ctx = await k.state.context('m1');
    expect(ctx!.meta.difficulty).toBe('EASY');
    expect(ctx!.rules.timer.seconds).toBe(15);
    expect((await k.engine.snapshot('m1')).difficulty).toBe('EASY');
  });

  it('minefield lives follow the level', async () => {
    for (const [level, lives] of [
      ['HARD', 1],
      ['EASY', 3],
      ['MEDIUM', 1],
    ] as const) {
      const k = makeEngine();
      arrangeStart(k);
      k.modes.getBySlugOrId.mockResolvedValue({
        ...k.modes.mode,
        rules: { minefield: { enabled: true, lives: 1 } },
      });
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'minefield',
        difficulty: level,
      });
      expect((await ctxPlayers(k)).u1.lives).toBe(lives);
    }
  });

  it('draws RANDOM from the engine rng, else the room setting, else MEDIUM', async () => {
    const k = makeEngine();
    arrangeStart(k);
    k.engine.rng = () => 0.99;
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
      difficulty: 'RANDOM',
    });
    expect(k.realtime.events('match:started')[0].payload).toMatchObject({
      difficulty: 'HARD',
    });

    const k2 = makeEngine();
    arrangeStart(k2);
    k2.rooms.assertHost.mockResolvedValue({
      id: 'room-1',
      settings: { nextDifficulty: 'EASY' },
    });
    await k2.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    expect(k2.realtime.events('match:started')[0].payload).toMatchObject({
      difficulty: 'EASY',
    });

    const k3 = makeEngine();
    arrangeStart(k3);
    await k3.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    expect(k3.realtime.events('match:started')[0].payload).toMatchObject({
      difficulty: 'MEDIUM',
      rules: mergeRules({}),
    });
  });

  it('Showdown always plays MEDIUM; an unknown level is refused', async () => {
    const k = makeEngine();
    arrangeStart(k);
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
      kind: 'SHOWDOWN',
      difficulty: 'HARD',
    });
    expect(k.realtime.events('match:started')[0].payload).toMatchObject({
      difficulty: 'MEDIUM',
    });
    const k2 = makeEngine();
    arrangeStart(k2);
    await expect(
      k2.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'classic',
        difficulty: 'EXPERT' as never,
      }),
    ).rejects.toMatchObject(codeOf('BAD_REQUEST'));
    expect(k2.prisma.match.create).not.toHaveBeenCalled();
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

describe('MatchEngine.start: a question bank', () => {
  const LEVELS = ['EASY', 'EASY', 'MEDIUM', 'MEDIUM', 'HARD'] as const;
  const bankDoc = (n = 40) =>
    mcqDoc(n, {
      items: Array.from({ length: n }, (_, i) =>
        mcqItem(i + 1, { difficulty: LEVELS[i % 5] }),
      ),
    });
  const arrangeBank = (k: EngineKit, drawCount: number | null = 10) =>
    arrangeStart(k, { quiz: { drawCount }, doc: bankDoc() });
  const started = (k: EngineKit) =>
    k.realtime.events('match:started')[0].payload as any;

  it('plays one round of the pool when the host names no count, easy first', async () => {
    const k = makeEngine();
    arrangeBank(k);
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    expect(started(k).quiz.itemCount).toBe(10);
    const ctx = await k.state.context('m1');
    expect(ctx!.itemOrder).toHaveLength(10);
    expect(new Set(ctx!.itemOrder).size).toBe(10);
    const levels = ctx!.itemOrder.map(
      (id) => bankDoc().items.find((i) => i.id === id)!.difficulty,
    );
    expect(levels).toEqual([
      ...Array<string>(4).fill('EASY'),
      ...Array<string>(4).fill('MEDIUM'),
      ...Array<string>(2).fill('HARD'),
    ]);
    expect(k.prisma.match.create.mock.calls[0][0].data.itemOrder).toEqual(
      ctx!.itemOrder,
    );
  });

  it('keeps the round, not the pool, in the match context', async () => {
    const k = makeEngine();
    arrangeBank(k);
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    const ctx = await k.state.context('m1');
    expect(ctx!.doc.items.map((i) => i.id)).toEqual(ctx!.itemOrder);
  });

  it("plays the host's count when one is chosen", async () => {
    const k = makeEngine();
    arrangeBank(k);
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
      itemCount: 15,
    });
    expect(started(k).quiz.itemCount).toBe(15);
    const k2 = makeEngine();
    arrangeBank(k2);
    k2.rooms.assertHost.mockResolvedValue({
      id: 'room-1',
      settings: { nextItemCount: 6 },
    });
    await k2.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    expect(started(k2).quiz.itemCount).toBe(6);
  });

  it('gives Showdown a round and LIVE5 its five', async () => {
    for (const [kind, want] of [
      ['SHOWDOWN', 10],
      ['LIVE5', 5],
    ] as const) {
      const k = makeEngine();
      arrangeBank(k);
      k.rooms.assertHost.mockResolvedValue({
        id: 'room-1',
        settings: { nextItemCount: 2 },
      });
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'showdown',
        kind,
      });
      expect(started(k).quiz.itemCount).toBe(want);
      const ctx = await k.state.context('m1');
      expect(new Set(ctx!.itemOrder).size).toBe(want);
      expect(ctx!.doc.items).toHaveLength(want);
    }
  });

  it('shuffles the round under a random order', async () => {
    const k = makeEngine();
    arrangeBank(k);
    k.modes.mode.rules = { order: 'random' };
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'random-order',
    });
    const ctx = await k.state.context('m1');
    expect(ctx!.itemOrder).toHaveLength(10);
    expect(ctx!.doc.items).toHaveLength(10);
  });

  const levelOf = (id: string) =>
    bankDoc().items.find((i) => i.id === id)!.difficulty;

  it('deals the level the host chose, or the room setting, and mixes with none', async () => {
    for (const level of ['EASY', 'MEDIUM', 'HARD'] as const) {
      const k = makeEngine();
      arrangeBank(k);
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'classic',
        difficulty: level,
        itemCount: 8,
      });
      const ctx = await k.state.context('m1');
      expect(new Set(ctx!.itemOrder.map(levelOf))).toEqual(new Set([level]));
    }
    const k = makeEngine();
    arrangeBank(k);
    k.rooms.assertHost.mockResolvedValue({
      id: 'room-1',
      settings: { nextDifficulty: 'HARD' },
    });
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
      itemCount: 8,
    });
    const ctx = await k.state.context('m1');
    expect(new Set(ctx!.itemOrder.map(levelOf))).toEqual(new Set(['HARD']));
  });

  it('fills a short level from the nearest one', async () => {
    const k = makeEngine();
    arrangeBank(k);
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
      difficulty: 'HARD',
    });
    const levels = (await k.state.context('m1'))!.itemOrder.map(levelOf);
    expect(levels.filter((l) => l === 'HARD')).toHaveLength(8);
    expect(levels.filter((l) => l === 'MEDIUM')).toHaveLength(2);
  });

  it("skips what the players and this room's earlier matches were dealt", async () => {
    const k = makeEngine();
    arrangeBank(k);
    const ids = bankDoc().items.map((i) => i.id);
    k.prisma.quizBankProgress.findMany.mockResolvedValue([
      { seen: Object.fromEntries(ids.slice(0, 15).map((id) => [id, 1])) },
      { seen: Object.fromEntries(ids.slice(15, 25).map((id) => [id, 3])) },
    ]);
    await k.redis.client.sadd('room:room-1:bank:quiz-1', ...ids.slice(25, 30));
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    expect(k.prisma.quizBankProgress.findMany).toHaveBeenCalledWith({
      where: { quizId: 'quiz-1', userId: { in: ['u1', 'u2'] } },
      select: { seen: true },
    });
    const ctx = await k.state.context('m1');
    expect(new Set(ctx!.itemOrder)).toEqual(new Set(ids.slice(30)));
    expect(ctx!.bank).toBe(true);
    expect(
      new Set(await k.redis.client.smembers('room:room-1:bank:quiz-1')),
    ).toEqual(new Set(ids.slice(25)));
    expect(k.redis.client.expire).toHaveBeenCalledWith(
      'room:room-1:bank:quiz-1',
      24 * 3600,
    );
  });

  it('still deals a round when the players saw the whole bank', async () => {
    const k = makeEngine();
    arrangeBank(k);
    k.prisma.quizBankProgress.findMany.mockResolvedValue([
      {
        seen: Object.fromEntries(bankDoc().items.map((i) => [i.id, 3])),
      },
    ]);
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    expect((await k.state.context('m1'))!.itemOrder).toHaveLength(10);
  });

  it('plays an ordinary quiz whole and keeps its document', async () => {
    const k = makeEngine();
    arrangeBank(k, null);
    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'classic',
    });
    expect(started(k).quiz.itemCount).toBe(40);
    const ctx = await k.state.context('m1');
    expect(ctx!.doc.items).toHaveLength(40);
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

  describe('an item with a picture', () => {
    const intro = async (patch: Partial<ReturnType<typeof mcqDoc>>) => {
      const k = makeEngine();
      await seedMatch(k, {
        doc: mcqDoc(2, patch),
        phase: 'STARTING',
        phaseSeq: 1,
        itemIdx: -1,
      });
      await k.engine.advance('m1', 1);
      const job = k.queue.add.mock.calls.find((c) => c[3]?.jobId === 'm1-2')!;
      return { k, delay: job[3].delay as number };
    };
    const media = [
      { id: 'pic', kind: 'image', assetId: 'a1' },
      { id: 'other', kind: 'image', assetId: 'a2' },
    ] as never;

    it('waits longer for the picture, and only for its own', async () => {
      const items = [
        mcqItem(1, { mediaId: 'pic' }),
        mcqItem(2, { mediaId: 'other' }),
      ];
      const { k, delay } = await intro({ media, items });
      expect(delay).toBe(PHASE_MS.ROUND_INTRO_MEDIA);
      const doc = k.media.manifestFor.mock.calls[0][0];
      expect(doc.media.map((m: { id: string }) => m.id)).toEqual(['pic']);
    });

    it('sends the picture the regions are drawn on', async () => {
      const { k, delay } = await intro({
        media,
        image: { mediaId: 'pic', width: 10, height: 10 },
      });
      expect(delay).toBe(PHASE_MS.ROUND_INTRO_MEDIA);
      const doc = k.media.manifestFor.mock.calls[0][0];
      expect(doc.media.map((m: { id: string }) => m.id)).toEqual(['pic']);
    });

    it('waits no longer for a picture box, whose pictures are rewards', async () => {
      const { delay } = await intro({
        media,
        format: 'PICTURE_BOX',
        items: [mcqItem(1, { mediaId: 'pic' }), mcqItem(2)],
      });
      expect(delay).toBe(PHASE_MS.ROUND_INTRO);
    });

    it('does not wait for a sound or a picture another item uses', async () => {
      const { delay } = await intro({ media });
      expect(delay).toBe(PHASE_MS.ROUND_INTRO);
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

  it('buzzer miss emits match:buzz_released before match:answer_count and allows steal', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      rules: { buzzer: { enabled: true, lockoutAfterWrong: true } },
      players: [player('u1'), player('u2'), player('u3')],
    });
    await k.state.claimBuzz('m1', 0, 'u1');

    // Prove invocation order: verify player lockout is persisted in Redis BEFORE releaseBuzz is called
    let lockedOutAtRelease: boolean | undefined;
    const origRelease = k.state.releaseBuzz.bind(k.state);
    jest
      .spyOn(k.state, 'releaseBuzz')
      .mockImplementation(async (id, itemIdx) => {
        const p = await k.state.player(id, 'u1');
        lockedOutAtRelease = p?.lockedOut;
        return origRelease(id, itemIdx);
      });

    await k.engine.answer('m1', 'u1', answerDto(0, 5, wrong(1)));

    // Lockout was persisted before release was called
    expect(lockedOutAtRelease).toBe(true);
    // Lockout remains persisted after completion
    expect((await ctxPlayers(k)).u1.lockedOut).toBe(true);
    // Redis buzzer claim is released
    expect(await k.state.buzzWinner('m1', 0)).toBeNull();

    // Event emitted with correct payload and sequencing
    const releasedEvents = k.realtime.events('match:buzz_released');
    expect(releasedEvents).toHaveLength(1);
    expect(releasedEvents[0].payload).toMatchObject({
      matchId: 'm1',
      itemIdx: 0,
      lockedOutUserId: 'u1',
    });
    const releaseSeq = (releasedEvents[0].payload as any).seq;
    expect(typeof releaseSeq).toBe('number');
    expect(typeof (releasedEvents[0].payload as any).serverNow).toBe('number');

    // Ordered before match:answer_count with strictly increasing sequence numbers
    const allEvents = k.realtime.emitted;
    const releaseIdx = allEvents.findIndex(
      (e) => e.event === 'match:buzz_released',
    );
    const answerCountIdx = allEvents.findIndex(
      (e) => e.event === 'match:answer_count',
    );
    expect(releaseIdx).toBeGreaterThanOrEqual(0);
    expect(answerCountIdx).toBeGreaterThan(releaseIdx);
    const answerCountSeq = (allEvents[answerCountIdx].payload as any).seq;
    expect(typeof answerCountSeq).toBe('number');
    expect(answerCountSeq).toBeGreaterThan(releaseSeq);

    // Another player can now buzz and win
    await expect(k.engine.buzz('m1', 'u2', 0)).resolves.toEqual({
      status: 'won',
    });
    expect(await k.state.buzzWinner('m1', 0)).toBe('u2');

    // Locked-out player cannot buzz
    await expect(k.engine.buzz('m1', 'u1', 0)).resolves.toEqual({
      status: 'locked',
    });
  });

  it('prevents self-reclaim race during buzzer release', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      rules: { buzzer: { enabled: true, lockoutAfterWrong: true } },
      players: [player('u1'), player('u2'), player('u3')],
    });
    await k.state.claimBuzz('m1', 0, 'u1');

    let selfBuzzResult: { status: string } | undefined;
    let otherBuzzResult: { status: string } | undefined;
    const origRelease = k.state.releaseBuzz.bind(k.state);

    jest
      .spyOn(k.state, 'releaseBuzz')
      .mockImplementation(async (id, itemIdx) => {
        // 1. Release buzzer in Redis
        await origRelease(id, itemIdx);

        // 2. Before release operation returns to answer flow, simulate failing player trying to buzz again
        selfBuzzResult = await k.engine.buzz(id, 'u1', itemIdx);

        // 3. Simulate another eligible player buzzing in concurrently
        otherBuzzResult = await k.engine.buzz(id, 'u2', itemIdx);
      });

    await k.engine.answer('m1', 'u1', answerDto(0, 5, wrong(1)));

    // Rejection with 'locked' because updatePlayer persisted lockedOut = true before release
    expect(selfBuzzResult).toEqual({ status: 'locked' });

    // Eligible player successfully claimed buzzer
    expect(otherBuzzResult).toEqual({ status: 'won' });

    // Final state verification
    expect((await ctxPlayers(k)).u1.lockedOut).toBe(true);
    expect(await k.state.buzzWinner('m1', 0)).toBe('u2');
  });

  it('correct answer does not emit match:buzz_released', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      rules: { buzzer: { enabled: true, lockoutAfterWrong: true } },
      players: [player('u1'), player('u2')],
    });
    await k.state.claimBuzz('m1', 0, 'u1');
    await k.engine.answer('m1', 'u1', answerDto(0, 5, right(1)));
    expect(k.realtime.events('match:buzz_released')).toHaveLength(0);
  });

  it('buzzer miss with lockoutAfterWrong disabled does not emit match:buzz_released', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      rules: { buzzer: { enabled: true, lockoutAfterWrong: false } },
      players: [player('u1'), player('u2')],
    });
    await k.state.claimBuzz('m1', 0, 'u1');
    await k.engine.answer('m1', 'u1', answerDto(0, 5, wrong(1)));
    expect(k.realtime.events('match:buzz_released')).toHaveLength(0);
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

  it('snapshot exposes buzzWinner and myLockedOut during QUESTION', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'QUESTION',
      rules: { buzzer: { enabled: true, lockoutAfterWrong: true } },
      players: [player('u1'), player('u2', { lockedOut: true })],
    });
    // Unclaimed buzzer
    const snap1 = await k.engine.snapshot('m1', 'u1');
    expect(snap1.buzzWinner).toBeNull();
    expect(snap1.myLockedOut).toBe(false);

    // Locked-out player receives myLockedOut = true
    const snap2 = await k.engine.snapshot('m1', 'u2');
    expect(snap2.myLockedOut).toBe(true);

    // Claimed buzzer returns buzzWinner
    await k.state.claimBuzz('m1', 0, 'u1');
    const snap3 = await k.engine.snapshot('m1', 'u1');
    expect(snap3.buzzWinner).toBe('u1');

    // Unknown or omitted user defaults myLockedOut = false
    const snapAnon = await k.engine.snapshot('m1');
    expect(snapAnon.buzzWinner).toBe('u1');
    expect(snapAnon.myLockedOut).toBe(false);
  });

  it('snapshot returns buzzWinner = null outside QUESTION or without buzzer rule', async () => {
    const k = makeEngine();
    // Non-buzzer match
    await seedMatch(k, {
      phase: 'QUESTION',
      rules: { buzzer: { enabled: false } },
      players: [player('u1')],
    });
    await k.state.claimBuzz('m1', 0, 'u1');
    expect((await k.engine.snapshot('m1', 'u1')).buzzWinner).toBeNull();

    // Buzzer match but outside QUESTION (e.g. ROUND_INTRO)
    await seedMatch(k, {
      phase: 'ROUND_INTRO',
      rules: { buzzer: { enabled: true } },
      players: [player('u1')],
    });
    expect((await k.engine.snapshot('m1', 'u1')).buzzWinner).toBeNull();
  });

  it('snapshot serializes persisted lives in Minefield and null in non-Minefield', async () => {
    const k = makeEngine();
    // Minefield match with multiple lives
    await seedMatch(k, {
      rules: { minefield: { enabled: true, lives: 3 } },
      players: [
        player('u1', { lives: 3 }),
        player('u2', { lives: 1, eliminated: false }),
        player('u3', { lives: 0, eliminated: true }),
      ],
    });
    const snapMinefield = await k.engine.snapshot('m1', 'u1');
    expect(
      snapMinefield.players.map((p) => [p.userId, p.lives, p.eliminated]),
    ).toEqual([
      ['u1', 3, false],
      ['u2', 1, false],
      ['u3', 0, true],
    ]);

    // Non-minefield match returns lives: null (not sentinel 999)
    await seedMatch(k, {
      rules: { minefield: { enabled: false } },
      players: [player('u1', { lives: 999 })],
    });
    const snapPlain = await k.engine.snapshot('m1', 'u1');
    expect(snapPlain.players[0].lives).toBeNull();
  });

  it('initializes bot lives to configured Minefield lives and serializes in snapshot', async () => {
    const k = makeEngine();
    arrangeStart(k, { members: ['u1'], connected: ['u1'] });
    k.prisma.user.findUnique.mockResolvedValue({ id: 'bot-1' });
    k.modes.getBySlugOrId.mockResolvedValue({
      id: 'minefield',
      slug: 'minefield',
      name: 'Minefield',
      rules: { minefield: { enabled: true, lives: 3 } },
      applicableFormats: ['MULTIPLE_CHOICE'],
    });

    await k.engine.start('u1', 'room-1', {
      quizId: 'quiz-1',
      modeId: 'minefield',
      botCount: 1,
    });

    // Both human and bot begin with configured Minefield lives in state
    const players = await ctxPlayers(k, 'm1');
    expect(players['u1'].lives).toBe(3);
    expect(players['bot-1'].lives).toBe(3);

    // Snapshot serializes configured lives for both
    const snap = await k.engine.snapshot('m1', 'u1');
    const u1Snap = snap.players.find((p) => p.userId === 'u1');
    const botSnap = snap.players.find((p) => p.userId === 'bot-1');
    expect(u1Snap?.lives).toBe(3);
    expect(botSnap?.lives).toBe(3);

    // Eliminated bot lives are accurately represented in snapshot
    await seedMatch(k, {
      id: 'm-elim',
      rules: { minefield: { enabled: true, lives: 3 } },
      players: [
        player('u1', { lives: 2 }),
        player('bot-elim', { isBot: true, lives: 0, eliminated: true }),
      ],
    });
    const snapElim = await k.engine.snapshot('m-elim', 'u1');
    const botElimSnap = snapElim.players.find((p) => p.userId === 'bot-elim');
    expect(botElimSnap?.lives).toBe(0);
    expect(botElimSnap?.eliminated).toBe(true);

    // Non-minefield snapshots still return lives: null for both bots and humans
    await seedMatch(k, {
      id: 'm-plain',
      rules: { minefield: { enabled: false } },
      players: [
        player('u1', { lives: 999 }),
        player('bot-plain', { isBot: true, lives: 999 }),
      ],
    });
    const snapPlain = await k.engine.snapshot('m-plain', 'u1');
    expect(snapPlain.players.find((p) => p.userId === 'u1')?.lives).toBeNull();
    expect(
      snapPlain.players.find((p) => p.userId === 'bot-plain')?.lives,
    ).toBeNull();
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

  it('counts the questions a bank match asked toward every person in it', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      bank: true,
      phase: 'REVEAL',
      phaseSeq: 5,
      itemIdx: 2,
      hostUserId: 'h1',
      players: [player('u1'), player('bot', { isBot: true })],
    });
    k.prisma.quizBankProgress.findUnique.mockResolvedValue({
      seen: { i1: 1 },
    });
    await k.engine.advance('m1', 5);
    const updates = k.prisma.quizBankProgress.update.mock.calls.map(
      (c: any[]) => c[0],
    );
    expect(updates).toEqual([
      {
        where: { userId_quizId: { userId: 'u1', quizId: 'quiz-1' } },
        data: { seen: { i1: 2, i2: 1, i3: 1 } },
      },
      {
        where: { userId_quizId: { userId: 'h1', quizId: 'quiz-1' } },
        data: { seen: { i1: 2, i2: 1, i3: 1 } },
      },
    ]);
    expect(k.realtime.events('match:podium')).toHaveLength(1);
  });

  it('reaches the podium when counting the views fails, and leaves other quizzes alone', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      bank: true,
      phase: 'REVEAL',
      phaseSeq: 5,
      itemIdx: 2,
    });
    k.prisma.quizBankProgress.createMany.mockRejectedValue(new Error('down'));
    await k.engine.advance('m1', 5);
    expect(k.realtime.events('match:podium')).toHaveLength(1);

    const k2 = makeEngine();
    await seedMatch(k2, { phase: 'REVEAL', phaseSeq: 5, itemIdx: 2 });
    await k2.engine.advance('m1', 5);
    expect(k2.prisma.quizBankProgress.update).not.toHaveBeenCalled();
  });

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
      data: { plays: { increment: 2 }, finishes: { increment: 2 } },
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
    expect(k.rooms.setPendingRematch).toHaveBeenCalledWith('room-1', {
      afterMatchId: 'm1',
      quizId: 'quiz-1',
      modeId: 'mode-1',
      difficulty: 'MEDIUM',
      startsAt: expect.any(Number),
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

  it('does nothing once the countdown was cancelled', async () => {
    const k = makeEngine();
    const start = arrange(k, room(), ['u1', 'u2'], ['u1', 'u2']);
    k.rooms.takePendingRematch.mockResolvedValue(false);
    await run(k);
    expect(k.rooms.takePendingRematch).toHaveBeenCalledWith('room-1', 'm1');
    expect(start).not.toHaveBeenCalled();
    expect(cancelled(k)).toEqual([]);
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

describe('MatchEngine.end (host sends the room back to the lobby)', () => {
  it('aborts a running match for everyone and keeps the room open', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phaseSeq: 5,
      players: [player('u1', { score: 30 }), player('u2', { score: 10 })],
    });
    expect(await k.engine.end('m1', 'u1')).toEqual({ phase: 'ABORTED' });
    expect(await phaseOf(k)).toMatchObject({ phase: 'ABORTED', seq: 6 });
    const phases = k.realtime.events('match:phase');
    expect(phases.at(-1)!.payload).toMatchObject({
      phase: 'ABORTED',
      endedBy: 'u1',
    });
    expect(k.prisma.match.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { status: 'ABORTED', endedAt: expect.any(Date) },
    });
    expect(k.prisma.matchPlayer.updateMany).toHaveBeenCalledWith({
      where: { matchId: 'm1', userId: 'u1' },
      data: { finalScore: 30, bestStreak: 0 },
    });
    expect(k.rooms.setCurrentMatch).toHaveBeenCalledWith('room-1', null);
    expect(k.rooms.setStatus).toHaveBeenCalledWith('room-1', 'OPEN');
    expect(k.queue.add).not.toHaveBeenCalled();
  });

  it('turns the pending phase job stale', async () => {
    const k = makeEngine();
    await seedMatch(k, { phaseSeq: 5 });
    await k.engine.end('m1', 'u1');
    await k.engine.advance('m1', 5);
    expect(await phaseOf(k)).toMatchObject({ phase: 'ABORTED', seq: 6 });
  });

  it('is for the host only', async () => {
    const k = makeEngine();
    await seedMatch(k);
    await expect(k.engine.end('m1', 'u2')).rejects.toMatchObject(
      codeOf('NOT_HOST'),
    );
    await expect(k.engine.end('nope', 'u1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION' });
  });

  it.each(['PODIUM', 'ENDED', 'ABORTED'] as const)(
    'is refused once the match is over (%s)',
    async (phase) => {
      const k = makeEngine();
      await seedMatch(k, { phase });
      await expect(k.engine.end('m1', 'u1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(k.prisma.match.update).not.toHaveBeenCalled();
    },
  );

  it('a match the pause timer aborts carries no endedBy', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      phase: 'PAUSED',
      phaseSeq: 7,
      players: [player('u1', { connected: false })],
    });
    await k.engine.advance('m1', 7);
    const last = k.realtime.events('match:phase').at(-1)!.payload as any;
    expect(last.phase).toBe('ABORTED');
    expect(last.endedBy).toBeUndefined();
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

describe('MatchEngine.focus: leaving the app during a question', () => {
  const PARTY = {
    timer: { kind: 'perItem' as const, seconds: 30 },
    party: { enabled: true },
  };
  const left = (k: EngineKit) => k.realtime.events('match:left_app');

  it('throws for an unknown match', async () => {
    const k = makeEngine();
    await expect(
      k.engine.focus('nope', 'u1', { focused: false }),
    ).rejects.toMatchObject(codeOf('MATCH_NOT_FOUND'));
  });

  it('takes the open question away in a scored match and tells the room', async () => {
    const k = makeEngine();
    await seedMatch(k);
    await expect(
      k.engine.focus('m1', 'u1', { focused: false }),
    ).resolves.toEqual({ leftApp: true, forfeited: true });
    expect((await ctxPlayers(k)).u1.lockedOut).toBe(true);
    expect(left(k)).toHaveLength(1);
    expect(left(k)[0].payload).toMatchObject({
      matchId: 'm1',
      itemIdx: 0,
      userId: 'u1',
      forfeited: true,
    });
    await expect(
      k.engine.answer('m1', 'u1', answerDto(0, 5, right(1))),
    ).resolves.toEqual({ status: 'locked' });
    // The other player still has the question.
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION' });
    await expect(
      k.engine.answer('m1', 'u2', answerDto(0, 5, right(1))),
    ).resolves.toMatchObject({ status: 'accepted' });
    expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED' });
  });

  it('says it once: coming back, or leaving again, changes nothing', async () => {
    const k = makeEngine();
    await seedMatch(k);
    await k.engine.focus('m1', 'u1', { focused: false });
    await expect(
      k.engine.focus('m1', 'u1', { focused: true, awayMs: 4000 }),
    ).resolves.toEqual({ leftApp: true, forfeited: true });
    await expect(
      k.engine.focus('m1', 'u1', { focused: false }),
    ).resolves.toEqual({ leftApp: true, forfeited: true });
    expect(left(k)).toHaveLength(1);
  });

  it('closes the question when nobody is left who may answer', async () => {
    const k = makeEngine();
    await seedMatch(k);
    await k.engine.answer('m1', 'u2', answerDto(0, 5, wrong(1)));
    expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION' });
    await k.engine.focus('m1', 'u1', { focused: false });
    expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED', seq: 6 });
  });

  it('leaves a player alone who had already answered', async () => {
    const k = makeEngine();
    await seedMatch(k, { players: [player('u1'), player('u2'), player('u3')] });
    await k.engine.answer('m1', 'u1', answerDto(0, 5, right(1)));
    await expect(
      k.engine.focus('m1', 'u1', { focused: false }),
    ).resolves.toEqual({ leftApp: false, forfeited: false });
    expect((await ctxPlayers(k)).u1.lockedOut).toBe(false);
    expect(left(k)).toHaveLength(0);
  });

  it.each([
    ['ROUND_INTRO', 'the question is not shown yet'],
    ['LOCKED', 'answers are closed'],
    ['REVEAL', 'the answer is on screen'],
  ] as const)('ignores a player who leaves in %s: %s', async (phase, _why) => {
    const k = makeEngine();
    await seedMatch(k, { phase });
    await expect(
      k.engine.focus('m1', 'u1', { focused: false }),
    ).resolves.toEqual({ leftApp: false, forfeited: false });
    expect((await ctxPlayers(k)).u1.lockedOut).toBe(false);
    expect(left(k)).toHaveLength(0);
  });

  it.each([
    ['unknown', 'ghost'],
    ['a spectator', 's1'],
    ['eliminated', 'dead'],
  ])('ignores a user who is %s', async (_l, userId) => {
    const k = makeEngine();
    await seedMatch(k, {
      players: [
        player('u1'),
        player('s1', { role: 'SPECTATOR' }),
        player('dead', { eliminated: true }),
      ],
    });
    await expect(
      k.engine.focus('m1', userId, { focused: false }),
    ).resolves.toEqual({ leftApp: false, forfeited: false });
    expect(left(k)).toHaveLength(0);
  });

  describe('when only the return is heard', () => {
    it('counts an absence that began after the question opened', async () => {
      const k = makeEngine();
      await seedMatch(k, { questionAgoMs: 9000 });
      await expect(
        k.engine.focus('m1', 'u1', { focused: true, awayMs: 4000 }),
      ).resolves.toEqual({ leftApp: true, forfeited: true });
      expect((await ctxPlayers(k)).u1.lockedOut).toBe(true);
    });

    it('does not count one that began before it: the question was never seen', async () => {
      const k = makeEngine();
      await seedMatch(k, { questionAgoMs: 3000 });
      await expect(
        k.engine.focus('m1', 'u1', { focused: true, awayMs: 8000 }),
      ).resolves.toEqual({ leftApp: false, forfeited: false });
      expect((await ctxPlayers(k)).u1.lockedOut).toBe(false);
    });

    it('does not count a return that was never away', async () => {
      const k = makeEngine();
      await seedMatch(k, { questionAgoMs: 9000 });
      await expect(
        k.engine.focus('m1', 'u1', { focused: true }),
      ).resolves.toEqual({ leftApp: false, forfeited: false });
      expect(left(k)).toHaveLength(0);
    });
  });

  it('buzzer: the winner who leaves gives the buzz back', async () => {
    const k = makeEngine();
    await seedMatch(k, { rules: { buzzer: { enabled: true } } });
    await k.engine.buzz('m1', 'u1', 0);
    await k.engine.focus('m1', 'u1', { focused: false });
    expect(await k.state.buzzWinner('m1', 0)).toBeNull();
    expect(k.realtime.events('match:buzz_released')[0].payload).toMatchObject({
      itemIdx: 0,
      lockedOutUserId: 'u1',
    });
    await expect(k.engine.buzz('m1', 'u2', 0)).resolves.toEqual({
      status: 'won',
    });
  });

  it('party: tells the table and leaves the verdict to the host', async () => {
    const k = makeEngine();
    await seedMatch(k, {
      rules: PARTY,
      hostUserId: 'host',
      players: [
        player('host', { role: 'SPECTATOR' }),
        player('u1'),
        player('u2'),
      ],
    });
    await expect(
      k.engine.focus('m1', 'u1', { focused: false }),
    ).resolves.toEqual({ leftApp: true, forfeited: false });
    expect((await ctxPlayers(k)).u1.lockedOut).toBe(false);
    expect(left(k)[0].payload).toMatchObject({
      itemIdx: 0,
      userId: 'u1',
      forfeited: false,
    });
    await expect(
      k.engine.answer('m1', 'u1', answerDto(0, 5, right(1))),
    ).resolves.toMatchObject({ status: 'accepted' });
    // A referee who is not playing has nothing to look up.
    await expect(
      k.engine.focus('m1', 'host', { focused: false }),
    ).resolves.toEqual({ leftApp: false, forfeited: false });
    expect(left(k)).toHaveLength(1);
  });

  it('the snapshot names who left during the current item, and a new item starts clean', async () => {
    const k = makeEngine();
    await seedMatch(k);
    await k.engine.focus('m1', 'u1', { focused: false });
    const during = await k.engine.snapshot('m1', 'u1');
    expect(during.leftApp).toEqual(['u1']);
    expect(during.myLockedOut).toBe(true);
    await seedMatch(k, { itemIdx: 1 });
    expect((await k.engine.snapshot('m1', 'u1')).leftApp).toEqual([]);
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

  it('drops a recap that breaks a content rule instead of showing it', async () => {
    for (const data of [
      { recap: 'ماتش نار، وأحمد كان إله اللعبة', awards: [] },
      { recap: 'Great game', awards: [{ name: 'A', title: 'Zeus' }] },
    ]) {
      const k = makeEngine();
      const ai = k.ai as any;
      ai.isAvailable.mockReturnValue(true);
      ai.generateJson = jest.fn().mockResolvedValue({ data });
      k.prisma.match.findUnique.mockResolvedValue({
        id: 'm1',
        roomId: 'room-1',
        players: [],
        quiz: { title: 'Q', lang: 'ar' },
        room: { lang: 'ar' },
      });
      await k.queue.run('match-recap', {
        name: 'recap',
        data: { matchId: 'm1' },
      });
      expect(ai.generateJson).toHaveBeenCalledTimes(1);
      expect(k.prisma.match.update).not.toHaveBeenCalled();
      expect(k.realtime.events('match:recap')).toEqual([]);
    }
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

describe('MatchEngine party', () => {
  const PARTY = {
    timer: { kind: 'perItem' as const, seconds: 30 },
    party: { enabled: true },
  };
  const HOST = 'host';
  const referee = () => player(HOST, { role: 'SPECTATOR' });
  const seedParty = (k: EngineKit, o: Parameters<typeof seedMatch>[1] = {}) =>
    seedMatch(k, {
      rules: PARTY,
      hostUserId: HOST,
      players: [referee(), player('u1'), player('u2')],
      ...o,
    });
  const finaleDoc = mcqDoc(1, { items: [mcqItem(7)] });
  const candidates = { EASY: { quizId: 'q2', versionId: 'v2', itemIdx: 0 } };
  const pendingFinale = () => ({
    candidates,
    difficulty: null,
    tally: null,
    item: null,
    doc: null,
  });
  const readyFinale = () => ({
    candidates,
    difficulty: 'EASY' as const,
    tally: { EASY: 1, MEDIUM: 0, HARD: 0 },
    item: finaleDoc.items[0],
    doc: finaleDoc,
  });
  const badRequest = (p: Promise<unknown>, detail: string) =>
    expect(p).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'BAD_REQUEST',
        details: [detail],
      }),
    });

  describe('start', () => {
    function arrangeParty(
      k: EngineKit,
      o: { members?: string[]; connected?: string[]; rules?: object } = {},
    ) {
      k.modes.mode.rules = o.rules ?? PARTY;
      k.modes.mode.slug = 'party';
      arrangeStart(k, { members: o.members, connected: o.connected });
      k.prisma.quiz.findMany.mockResolvedValue([]);
    }

    it('seats the host as a non-scoring referee', async () => {
      const k = makeEngine();
      arrangeParty(k);
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'party',
      });
      const players = await ctxPlayers(k);
      expect(players.u1.role).toBe('SPECTATOR');
      expect(players.u2.role).toBe('PLAYER');
      const create = k.prisma.match.create.mock.calls[0][0];
      expect(create.data.players.create.map((p: any) => p.userId)).toEqual([
        'u2',
      ]);
      const started = k.realtime.events('match:started')[0].payload as any;
      expect(started).toMatchObject({ hostUserId: 'u1', finale: false });
      expect(started.players.map((p: any) => p.userId)).toEqual(['u2']);
    });

    it('needs a connected player besides the referee', async () => {
      const k = makeEngine();
      arrangeParty(k, { members: ['u1', 'u2'], connected: ['u1'] });
      await expect(
        k.engine.start('u1', 'room-1', { quizId: 'quiz-1', modeId: 'party' }),
      ).rejects.toMatchObject(codeOf('NO_PLAYERS'));
    });

    it('lets the host play when hostPlays is on', async () => {
      const k = makeEngine();
      arrangeParty(k, {
        rules: { ...PARTY, party: { enabled: true, hostPlays: true } },
      });
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'party',
      });
      expect((await ctxPlayers(k)).u1.role).toBe('PLAYER');
    });

    it('takes the finale from the played quiz’s own items the match did not draw', async () => {
      const k = makeEngine();
      arrangeParty(k);
      k.prisma.quiz.findUnique.mockResolvedValue({ ...QUIZ, categoryId: 'c1' });
      k.prisma.quizVersion.findUnique.mockResolvedValue({
        id: 'v1',
        doc: mcqDoc(5, {
          items: [1, 2, 3, 4, 5].map((n) =>
            mcqItem(n, { difficulty: n > 3 ? 'HARD' : 'EASY' }),
          ),
        }),
      });
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'party',
        itemCount: 3,
      });
      const played = k.prisma.match.create.mock.calls[0][0].data
        .itemOrder as string[];
      const finale = (await k.state.context('m1'))?.finale;
      const own = Object.values(finale?.candidates ?? {});
      expect(own.length).toBeGreaterThan(0);
      for (const c of own) {
        expect(c).toMatchObject({ quizId: 'quiz-1', versionId: 'v1' });
        expect(played).not.toContain(`i${c.itemIdx + 1}`);
      }
      expect(k.prisma.quiz.findMany).not.toHaveBeenCalled();
    });

    it('then looks only in the same category, format and language', async () => {
      const k = makeEngine();
      arrangeParty(k);
      k.prisma.quiz.findUnique.mockResolvedValue({ ...QUIZ, categoryId: 'c1' });
      k.prisma.quiz.findMany.mockResolvedValue([
        { id: 'q2', difficulty: 'EASY', categoryId: 'c1', publishedVersion: 1 },
        { id: 'q3', difficulty: 'HARD', categoryId: 'c1', publishedVersion: 2 },
      ]);
      k.prisma.quizVersion.findMany.mockResolvedValue([
        { id: 'v2', quizId: 'q2', doc: mcqDoc(2) },
        { id: 'v3', quizId: 'q3', doc: mcqDoc(1) },
      ]);
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'party',
      });
      expect(k.prisma.quiz.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { not: 'quiz-1' },
            format: 'MULTIPLE_CHOICE',
            lang: 'ar',
            categoryId: 'c1',
            publishedVersion: { gt: 0 },
          }),
        }),
      );
      const finale = (await k.state.context('m1'))?.finale;
      expect(finale?.candidates).toEqual({
        EASY: { quizId: 'q2', versionId: 'v2', itemIdx: expect.any(Number) },
        HARD: { quizId: 'q3', versionId: 'v3', itemIdx: 0 },
      });
      expect(finale).toMatchObject({ difficulty: null, item: null });
      expect(
        (k.realtime.events('match:started')[0].payload as any).finale,
      ).toBe(true);
    });

    it('has no finale when the quiz is played whole and has no neighbour in its category', async () => {
      const k = makeEngine();
      arrangeParty(k);
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'party',
      });
      expect(k.prisma.quiz.findMany).not.toHaveBeenCalled();
      expect(
        (k.realtime.events('match:started')[0].payload as any).finale,
      ).toBe(false);
    });
  });

  describe('confidence picks', () => {
    it('accepts an unused value during QUESTION and lists what is left', async () => {
      const k = makeEngine();
      await seedParty(k);
      await expect(k.engine.wager('m1', 'u1', 0, 3)).resolves.toEqual({
        ok: true,
        wager: 3,
        remaining: [1, 2],
      });
      expect((await ctxPlayers(k)).u1.wager).toBe(3);
      await expect(k.engine.wager('m1', 'u1', 0, 1)).resolves.toEqual({
        ok: true,
        wager: 1,
        remaining: [2, 3],
      });
    });

    it.each([
      ['zero', {}, 'u1', 0, 0],
      ['above the item count', {}, 'u1', 0, 4],
      ['a fraction', {}, 'u1', 0, 1.5],
      ['the referee', {}, HOST, 0, 2],
      ['another item', {}, 'u1', 1, 2],
      ['ROUND_INTRO', { phase: 'ROUND_INTRO' }, 'u1', 0, 2],
      ['REVEAL', { phase: 'REVEAL' }, 'u1', 0, 2],
      ['the finale item', { itemIdx: 3 }, 'u1', 3, 2],
    ])('refuses %s', async (_l, seed: any, userId, itemIdx, points) => {
      const k = makeEngine();
      await seedParty(k, seed);
      await expect(
        k.engine.wager('m1', userId, itemIdx, points),
      ).resolves.toEqual({ ok: false });
    });

    it('refuses a value already spent unless uniquePicks is off', async () => {
      const k = makeEngine();
      await seedParty(k, {
        itemIdx: 1,
        players: [referee(), player('u1', { picks: { 0: 2 } })],
      });
      await expect(k.engine.wager('m1', 'u1', 1, 2)).resolves.toEqual({
        ok: false,
      });
      await expect(k.engine.wager('m1', 'u1', 1, 3)).resolves.toEqual({
        ok: true,
        wager: 3,
        remaining: [1],
      });
      const k2 = makeEngine();
      await seedParty(k2, {
        itemIdx: 1,
        rules: { ...PARTY, party: { enabled: true, uniquePicks: false } },
        players: [referee(), player('u1', { picks: { 0: 2 } })],
      });
      await expect(k2.engine.wager('m1', 'u1', 1, 2)).resolves.toMatchObject({
        ok: true,
        wager: 2,
      });
    });

    it('refuses once the player has answered', async () => {
      const k = makeEngine();
      await seedParty(k);
      await k.engine.answer('m1', 'u1', answerDto(0, 5, right(1)));
      await expect(k.engine.wager('m1', 'u1', 0, 2)).resolves.toEqual({
        ok: false,
      });
    });
  });

  describe('answers', () => {
    it('pays the pick on a hit and nothing on a miss, records it and clears the bet', async () => {
      const k = makeEngine();
      await seedParty(k);
      await k.engine.wager('m1', 'u1', 0, 3);
      await k.engine.wager('m1', 'u2', 0, 2);
      await expect(
        k.engine.answer('m1', 'u1', answerDto(0, 5, right(1), 'a1')),
      ).resolves.toMatchObject({ status: 'accepted' });
      await k.engine.answer('m1', 'u2', answerDto(0, 5, wrong(1), 'a2'));
      const players = await ctxPlayers(k);
      expect(players.u1).toMatchObject({
        score: 3,
        wager: 0,
        picks: { 0: 3 },
        streak: 0,
        correct: 1,
      });
      expect(players.u2).toMatchObject({ score: 0, picks: { 0: 2 } });
      const stored = await k.state.answers('m1', 0);
      expect(stored.u1).toMatchObject({ points: 3, wager: 3 });
      expect(stored.u2).toMatchObject({ points: 0, wager: 2 });
      expect(k.realtime.events('match:answer_count')[0].payload).toMatchObject({
        answered: 1,
        total: 2,
      });
      expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED' });
    });

    it('spends the lowest unused value when answering without a pick', async () => {
      const k = makeEngine();
      await seedParty(k, {
        itemIdx: 2,
        players: [
          referee(),
          player('u1', { picks: { 0: 1, 1: 2 } }),
          player('u2'),
        ],
      });
      await k.engine.answer('m1', 'u1', answerDto(2, 5, right(3)));
      expect((await ctxPlayers(k)).u1).toMatchObject({
        score: 3,
        picks: { 0: 1, 1: 2, 2: 3 },
      });
      await k.engine.answer('m1', 'u2', answerDto(2, 5, wrong(3)));
      expect((await ctxPlayers(k)).u2).toMatchObject({
        score: 0,
        picks: { 2: 1 },
      });
    });

    it('the referee cannot answer', async () => {
      const k = makeEngine();
      await seedParty(k);
      await expect(
        k.engine.answer('m1', HOST, answerDto(0, 5, right(1))),
      ).resolves.toEqual({ status: 'not_player' });
    });
  });

  describe('reveal', () => {
    it('waits for the host up to reviewSeconds and spends a pick for silence', async () => {
      const k = makeEngine();
      await seedParty(k, {
        phase: 'LOCKED',
        players: [referee(), player('u1'), player('u2', { wager: 2 })],
      });
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'REVEAL', seq: 6 });
      expect(k.queue.add).toHaveBeenCalledWith(
        'match-phase',
        'advance',
        { matchId: 'm1', expectedSeq: 6 },
        expect.objectContaining({ delay: 120_000 }),
      );
      const reveal = k.realtime.events('match:reveal')[0].payload as any;
      expect(reveal.perPlayer).toEqual([
        expect.objectContaining({ userId: 'u1', points: 0, wager: 1 }),
        expect.objectContaining({ userId: 'u2', points: 0, wager: 2 }),
      ]);
      const players = await ctxPlayers(k);
      expect(players.u1.picks).toEqual({ 0: 1 });
      expect(players.u2).toMatchObject({ picks: { 0: 2 }, wager: 0 });
      expect(players.host.picks).toBeUndefined();
    });

    it('does not spend a second pick when a reveal replays', async () => {
      const k = makeEngine();
      await seedParty(k, {
        phase: 'LOCKED',
        players: [referee(), player('u1', { picks: { 0: 1 }, wager: 3 })],
      });
      await k.engine.advance('m1', 5);
      const reveal = k.realtime.events('match:reveal')[0].payload as any;
      expect(reveal.perPlayer[0]).toMatchObject({ userId: 'u1', wager: 1 });
      expect((await ctxPlayers(k)).u1.picks).toEqual({ 0: 1 });
    });

    it('LEADERBOARD also waits for the host', async () => {
      const k = makeEngine();
      await seedParty(k, { doc: mcqDoc(6), phase: 'REVEAL', itemIdx: 4 });
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'LEADERBOARD' });
      expect(k.queue.add).toHaveBeenCalledWith(
        'match-phase',
        'advance',
        { matchId: 'm1', expectedSeq: 6 },
        expect.objectContaining({ delay: 120_000 }),
      );
    });
  });

  describe('match:next', () => {
    it('is for the party host only', async () => {
      const k = makeEngine();
      await seedParty(k);
      await expect(k.engine.next('m1', 'u1')).rejects.toMatchObject(
        codeOf('NOT_HOST'),
      );
      await expect(k.engine.next('nope', HOST)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      const plain = makeEngine();
      await seedMatch(plain);
      await badRequest(plain.engine.next('m1', 'u1'), 'not a party match');
    });

    it.each(['STARTING', 'LOCKED', 'PODIUM', 'ROUND_INTRO'] as const)(
      'refuses in %s',
      async (phase) => {
        const k = makeEngine();
        await seedParty(k, { phase });
        await badRequest(k.engine.next('m1', HOST), 'wrong phase');
      },
    );

    it('closes the answers early and leaves the old timer stale', async () => {
      const k = makeEngine();
      await seedParty(k);
      await expect(k.engine.next('m1', HOST)).resolves.toEqual({
        phase: 'LOCKED',
      });
      expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED', seq: 6 });
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED', seq: 6 });
    });

    it('moves on from REVEAL and LEADERBOARD', async () => {
      const k = makeEngine();
      await seedParty(k, { phase: 'REVEAL', itemIdx: 0 });
      await expect(k.engine.next('m1', HOST)).resolves.toEqual({
        phase: 'ROUND_INTRO',
      });
      expect(await phaseOf(k)).toMatchObject({
        phase: 'ROUND_INTRO',
        itemIdx: 1,
      });
      const k2 = makeEngine();
      await seedParty(k2, { doc: mcqDoc(6), phase: 'LEADERBOARD', itemIdx: 4 });
      await expect(k2.engine.next('m1', HOST)).resolves.toEqual({
        phase: 'ROUND_INTRO',
      });
      expect(await phaseOf(k2)).toMatchObject({ itemIdx: 5 });
    });
  });

  describe('match:override', () => {
    async function revealed(
      k: EngineKit,
      a: { isCorrect: boolean; points: number; wager: number },
      score: number,
      o: Parameters<typeof seedMatch>[1] = {},
    ) {
      await seedParty(k, {
        phase: 'REVEAL',
        players: [
          referee(),
          player('u1', { score, correct: a.isCorrect ? 1 : 0 }),
          player('u2'),
        ],
        ...o,
      });
      await k.state.putAnswer('m1', o.itemIdx ?? 0, 'u1', {
        answerId: 'ans-1',
        payload: { optionId: 'x' },
        serverMs: 500,
        closeness: a.isCorrect ? 1 : 0,
        streakAfter: 0,
        ...a,
      });
    }

    it('flips a wrong answer to correct and pays the stake once', async () => {
      const k = makeEngine();
      await revealed(k, { isCorrect: false, points: 0, wager: 2 }, 0);
      await expect(
        k.engine.override('m1', HOST, {
          itemIdx: 0,
          userId: 'u1',
          isCorrect: true,
        }),
      ).resolves.toEqual({ points: 2, score: 2 });
      expect((await ctxPlayers(k)).u1).toMatchObject({ score: 2, correct: 1 });
      expect((await k.state.answers('m1', 0)).u1).toMatchObject({
        isCorrect: true,
        points: 2,
        closeness: 1,
        overriddenBy: HOST,
      });
      expect(k.prisma.answer.upsert).toHaveBeenCalledWith({
        where: { id: 'ans-1' },
        create: expect.objectContaining({
          id: 'ans-1',
          matchId: 'm1',
          userId: 'u1',
          itemIdx: 0,
          isCorrect: true,
          points: 2,
          latencyMs: 500,
        }),
        update: { isCorrect: true, points: 2 },
      });
      expect(
        k.realtime.events('match:answer_corrected')[0].payload,
      ).toMatchObject({
        itemIdx: 0,
        userId: 'u1',
        isCorrect: true,
        points: 2,
        score: 2,
        byUserId: HOST,
      });
    });

    it('flips a correct answer to wrong, which takes the stake back and charges nothing', async () => {
      const k = makeEngine();
      await revealed(k, { isCorrect: true, points: 3, wager: 3 }, 5);
      await expect(
        k.engine.override('m1', HOST, {
          itemIdx: 0,
          userId: 'u1',
          isCorrect: false,
        }),
      ).resolves.toEqual({ points: 0, score: 2 });
      expect((await ctxPlayers(k)).u1).toMatchObject({ score: 2, correct: 0 });
      expect((await k.state.answers('m1', 0)).u1).toMatchObject({
        isCorrect: false,
        points: 0,
        wager: 3,
      });
    });

    it('is a no-op for the same verdict', async () => {
      const k = makeEngine();
      await revealed(k, { isCorrect: false, points: 0, wager: 2 }, 4);
      await expect(
        k.engine.override('m1', HOST, {
          itemIdx: 0,
          userId: 'u1',
          isCorrect: false,
        }),
      ).resolves.toEqual({ points: 0, score: 4 });
      expect(k.realtime.events('match:answer_corrected')).toHaveLength(0);
      expect(k.prisma.answer.upsert).not.toHaveBeenCalled();
    });

    it('loses a concurrent flip without double-applying', async () => {
      const k = makeEngine();
      await revealed(k, { isCorrect: false, points: 0, wager: 2 }, 4);
      k.redis.client.matchAnswerCas.mockResolvedValueOnce(0);
      await expect(
        k.engine.override('m1', HOST, {
          itemIdx: 0,
          userId: 'u1',
          isCorrect: true,
        }),
      ).resolves.toEqual({ points: 0, score: 4 });
      expect((await ctxPlayers(k)).u1.score).toBe(4);
      expect(k.realtime.events('match:answer_corrected')).toHaveLength(0);
    });

    it('refuses non-hosts, other phases, missing answers, the host itself and plain matches', async () => {
      const k = makeEngine();
      await revealed(k, { isCorrect: false, points: 0, wager: 2 }, 0);
      const dto = { itemIdx: 0, userId: 'u1', isCorrect: true };
      await expect(k.engine.override('m1', 'u2', dto)).rejects.toMatchObject(
        codeOf('NOT_HOST'),
      );
      await badRequest(
        k.engine.override('m1', HOST, { ...dto, itemIdx: 1 }),
        'wrong phase',
      );
      await badRequest(
        k.engine.override('m1', HOST, { ...dto, userId: 'u2' }),
        'no such answer',
      );
      await badRequest(
        k.engine.override('m1', HOST, { ...dto, userId: HOST }),
        'cannot override your own answer',
      );
      const q = makeEngine();
      await seedParty(q);
      await badRequest(q.engine.override('m1', HOST, dto), 'wrong phase');
      const plain = makeEngine();
      await seedMatch(plain, { phase: 'REVEAL' });
      await badRequest(
        plain.engine.override('m1', 'u1', dto),
        'not a party match',
      );
      await expect(k.engine.override('nope', HOST, dto)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('corrects the finale answer against its bet, both ways', async () => {
      const k = makeEngine();
      await revealed(k, { isCorrect: false, points: -10, wager: 10 }, -10, {
        itemIdx: 3,
      });
      await k.state.setFinale('m1', readyFinale());
      await expect(
        k.engine.override('m1', HOST, {
          itemIdx: 3,
          userId: 'u1',
          isCorrect: true,
        }),
      ).resolves.toEqual({ points: 10, score: 10 });
      const k2 = makeEngine();
      await revealed(k2, { isCorrect: true, points: 10, wager: 10 }, 25, {
        itemIdx: 3,
      });
      await k2.state.setFinale('m1', readyFinale());
      await expect(
        k2.engine.override('m1', HOST, {
          itemIdx: 3,
          userId: 'u1',
          isCorrect: false,
        }),
      ).resolves.toEqual({ points: -10, score: 5 });
      expect(
        k2.realtime.events('match:answer_corrected')[0].payload,
      ).toMatchObject({ itemIdx: 3, points: -10, score: 5 });
    });
  });

  describe('finale', () => {
    it('opens the vote after the last reveal, resetting bets', async () => {
      const k = makeEngine();
      await seedParty(k, {
        phase: 'REVEAL',
        itemIdx: 2,
        players: [referee(), player('u1', { wager: 3 }), player('u2')],
      });
      await k.state.setFinale('m1', pendingFinale());
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({
        phase: 'FINALE_VOTE',
        seq: 6,
        itemIdx: 2,
      });
      expect(k.queue.add).toHaveBeenCalledWith(
        'match-phase',
        'advance',
        { matchId: 'm1', expectedSeq: 6 },
        expect.objectContaining({ delay: 15_000 }),
      );
      expect((await ctxPlayers(k)).u1.wager).toBe(0);
      expect(k.realtime.events('match:finale_vote')[0].payload).toMatchObject({
        tally: { EASY: 0, MEDIUM: 0, HARD: 0 },
        voted: 0,
        total: 2,
      });
    });

    it('ends the match after the last reveal when there is no finale', async () => {
      const k = makeEngine();
      await seedParty(k, { phase: 'REVEAL', itemIdx: 2 });
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'PODIUM' });
      expect(k.prisma.matchPlayer.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({ where: { matchId: 'm1', userId: HOST } }),
      );
      const podium = k.realtime.events('match:podium')[0].payload as any;
      expect(Object.keys(podium.xp).sort()).toEqual(['u1', 'u2']);
    });

    it('tallies votes, lets a player change their mind, ignores the referee, and opens the bets once everyone voted', async () => {
      const k = makeEngine();
      await seedParty(k, { phase: 'FINALE_VOTE', itemIdx: 2 });
      await k.state.setFinale('m1', pendingFinale());
      k.prisma.quizVersion.findUnique.mockResolvedValue({ doc: finaleDoc });
      await expect(k.engine.vote('m1', 'u1', 'HARD')).resolves.toEqual({
        ok: true,
      });
      expect(k.realtime.events('match:finale_vote')[0].payload).toMatchObject({
        tally: { EASY: 0, MEDIUM: 0, HARD: 1 },
        voted: 1,
        total: 2,
      });
      await k.engine.vote('m1', 'u1', 'EASY');
      expect(k.realtime.events('match:finale_vote')[1].payload).toMatchObject({
        tally: { EASY: 1, MEDIUM: 0, HARD: 0 },
        voted: 1,
      });
      await expect(k.engine.vote('m1', HOST, 'EASY')).resolves.toEqual({
        ok: false,
      });
      expect(await phaseOf(k)).toMatchObject({ phase: 'FINALE_VOTE' });
      await k.engine.vote('m1', 'u2', 'HARD');
      expect(await phaseOf(k)).toMatchObject({ phase: 'FINALE_WAGER', seq: 6 });
      expect(k.queue.add).toHaveBeenCalledWith(
        'match-phase',
        'advance',
        { matchId: 'm1', expectedSeq: 6 },
        expect.objectContaining({ delay: 20_000 }),
      );
      expect(k.realtime.events('match:finale')[0].payload).toMatchObject({
        difficulty: 'EASY',
        tally: { EASY: 1, MEDIUM: 0, HARD: 1 },
      });
      const finale = (await k.state.context('m1'))?.finale;
      expect(finale?.item?.id).toBe('i7');
      expect(finale?.doc?.items.map((i) => i.id)).toEqual(['i7']);
      await expect(k.engine.vote('m1', 'u1', 'EASY')).resolves.toEqual({
        ok: false,
      });
    });

    it('the vote timeout resolves the majority to the nearest available level', async () => {
      const k = makeEngine();
      await seedParty(k, { phase: 'FINALE_VOTE', itemIdx: 2 });
      await k.state.setFinale('m1', {
        ...pendingFinale(),
        candidates: {
          ...candidates,
          HARD: { quizId: 'q3', versionId: 'v3', itemIdx: 0 },
        },
      });
      await k.state.vote('m1', 'u1', 'HARD');
      await k.state.vote('m1', 'u2', 'HARD');
      k.prisma.quizVersion.findUnique.mockResolvedValue({ doc: finaleDoc });
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'FINALE_WAGER' });
      expect(k.prisma.quizVersion.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'v3' } }),
      );
      expect(k.realtime.events('match:finale')[0].payload).toMatchObject({
        difficulty: 'HARD',
      });
    });

    it('ends the match when the finale item cannot be loaded', async () => {
      const k = makeEngine();
      await seedParty(k, { phase: 'FINALE_VOTE', itemIdx: 2 });
      await k.state.setFinale('m1', pendingFinale());
      k.prisma.quizVersion.findUnique.mockResolvedValue(null);
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'PODIUM' });
    });

    it('takes only the finale bets 0, 10 and 20 and opens the finale question once everyone has bet', async () => {
      const k = makeEngine();
      await seedParty(k, {
        phase: 'FINALE_WAGER',
        itemIdx: 2,
        players: [
          referee(),
          player('u1', { score: 50 }),
          player('u2', { score: -5 }),
        ],
      });
      await k.state.setFinale('m1', readyFinale());
      for (const bad of [51, -1, 2.5, 5, 15, 30])
        await expect(k.engine.wager('m1', 'u1', 2, bad)).resolves.toEqual({
          ok: false,
        });
      await expect(k.engine.wager('m1', HOST, 2, 1)).resolves.toEqual({
        ok: false,
      });
      await expect(k.engine.wager('m1', 'u1', 3, 10)).resolves.toEqual({
        ok: true,
        wager: 10,
      });
      await expect(k.engine.wager('m1', 'u1', 2, 20)).resolves.toEqual({
        ok: true,
        wager: 20,
      });
      expect(await phaseOf(k)).toMatchObject({ phase: 'FINALE_WAGER' });
      await expect(k.engine.wager('m1', 'u2', 2, 4)).resolves.toEqual({
        ok: false,
      });
      await expect(k.engine.wager('m1', 'u2', 2, 10)).resolves.toEqual({
        ok: true,
        wager: 10,
      });
      expect(await phaseOf(k)).toMatchObject({
        phase: 'QUESTION',
        seq: 6,
        itemIdx: 3,
      });
      const item = k.realtime.events('match:item')[0].payload as any;
      expect(item).toMatchObject({
        itemIdx: 3,
        finale: true,
        difficulty: 'EASY',
      });
      expect(item.item.id).toBe('i7');
      expect(item.item.input.correctOptionId).toBeUndefined();
      expect(await k.redis.client.hget('match:m1', 'qSeq')).toBe('6');
      const players = await ctxPlayers(k);
      expect(players.u1.wager).toBe(20);
      expect(players.u2.wager).toBe(10);
    });

    it('the bet timeout also opens the finale question', async () => {
      const k = makeEngine();
      await seedParty(k, { phase: 'FINALE_WAGER', itemIdx: 2 });
      await k.state.setFinale('m1', readyFinale());
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION', itemIdx: 3 });
    });

    it('scores the finale answer against its own quiz and the bet, then ends at the podium', async () => {
      const k = makeEngine();
      await seedParty(k, {
        phase: 'QUESTION',
        itemIdx: 3,
        players: [
          referee(),
          player('u1', { score: 20, wager: 10, picks: { 0: 1, 1: 2, 2: 3 } }),
          player('u2', { score: 1, wager: 4 }),
        ],
      });
      await k.state.setFinale('m1', readyFinale());
      await expect(
        k.engine.answer('m1', 'u1', answerDto(3, 5, right(7), 'f1')),
      ).resolves.toMatchObject({ status: 'accepted' });
      await k.engine.answer('m1', 'u2', answerDto(3, 5, wrong(7), 'f2'));
      const players = await ctxPlayers(k);
      expect(players.u1).toMatchObject({
        score: 30,
        picks: { 0: 1, 1: 2, 2: 3 },
      });
      expect(players.u2).toMatchObject({ score: -3 });
      expect((await k.state.answers('m1', 3)).u1).toMatchObject({
        points: 10,
        wager: 10,
      });
      expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED', seq: 6 });
      await k.engine.advance('m1', 6);
      expect(await phaseOf(k)).toMatchObject({ phase: 'REVEAL', itemIdx: 3 });
      const reveal = k.realtime.events('match:reveal')[0].payload as any;
      expect(reveal).toMatchObject({
        itemIdx: 3,
        correct: { optionId: 'i7o1' },
      });
      expect(k.prisma.answer.createMany).toHaveBeenCalledWith({
        data: expect.arrayContaining([
          expect.objectContaining({ id: 'f1', itemIdx: 3, points: 10 }),
        ]),
        skipDuplicates: true,
      });
      await k.engine.advance('m1', 7);
      expect(await phaseOf(k)).toMatchObject({ phase: 'PODIUM' });
    });
  });

  it('snapshot exposes picks, votes and the finale', async () => {
    const k = makeEngine();
    await seedParty(k, {
      phase: 'FINALE_VOTE',
      itemIdx: 2,
      players: [
        referee(),
        player('u1', { picks: { 0: 3, 1: 1 } }),
        player('u2'),
      ],
    });
    await k.state.setFinale('m1', pendingFinale());
    await k.state.vote('m1', 'u1', 'HARD');
    expect(await k.engine.snapshot('m1', 'u1')).toMatchObject({
      hostUserId: HOST,
      picksUsed: [3, 1],
      myVote: 'HARD',
      finale: {
        tally: { EASY: 0, MEDIUM: 0, HARD: 1 },
        voted: 1,
        total: 2,
        difficulty: null,
      },
    });
    expect(await k.engine.snapshot('m1', 'u2')).toMatchObject({
      picksUsed: [],
      myVote: null,
    });
    const q = makeEngine();
    await seedParty(q, {
      phase: 'QUESTION',
      itemIdx: 3,
      players: [referee(), player('u1', { wager: 7 })],
    });
    await q.state.setFinale('m1', readyFinale());
    const snap = await q.engine.snapshot('m1', 'u1');
    expect(snap).toMatchObject({
      itemIdx: 3,
      myWager: 7,
      finale: { difficulty: 'EASY', tally: { EASY: 1, MEDIUM: 0, HARD: 0 } },
    });
    expect((snap.item as any).id).toBe('i7');
    expect((snap.item as any).input.correctOptionId).toBeUndefined();
    const plain = makeEngine();
    await seedMatch(plain);
    expect(await plain.engine.snapshot('m1', 'u1')).toMatchObject({
      finale: null,
      picksUsed: [],
    });
  });

  it('never promotes the referee', async () => {
    const k = makeEngine();
    await seedParty(k);
    await k.engine.setRole('m1', HOST, 'PLAYER');
    expect((await ctxPlayers(k)).host.role).toBe('SPECTATOR');
    expect(k.realtime.events('match:role_changed')).toHaveLength(0);
  });

  it('a migrated host can pace the match', async () => {
    const k = makeEngine();
    await seedParty(k, {
      phase: 'REVEAL',
      players: [
        player(HOST, { role: 'SPECTATOR', connected: false }),
        player('u1'),
      ],
    });
    k.rooms.migrateHost.mockResolvedValue('u1');
    await k.queue.run('match-phase', {
      name: 'hostcheck',
      data: { matchId: 'm1', userId: HOST },
    });
    await expect(k.engine.next('m1', 'u1')).resolves.toEqual({
      phase: 'ROUND_INTRO',
    });
  });

  it.each([
    ['FINALE_VOTE', 2, 'FINALE_VOTE', 2],
    ['FINALE_WAGER', 2, 'FINALE_VOTE', 2],
    ['QUESTION', 3, 'QUESTION', 3],
    ['LOCKED', 3, 'QUESTION', 3],
    ['REVEAL', 3, 'REVEAL', 3],
    ['REVEAL', 1, 'ROUND_INTRO', 1],
  ] as const)(
    'a pause taken in %s at item %i resumes in %s',
    async (paused, itemIdx, expected, expectedIdx) => {
      const k = makeEngine();
      await seedParty(k, {
        phase: 'PAUSED',
        itemIdx,
        players: [referee(), player('u1', { connected: false })],
      });
      await k.state.setFinale('m1', readyFinale());
      await k.redis.client.hset('match:m1', 'pausedPhase', paused);
      await k.engine.onReconnect('m1', 'u1');
      expect(await phaseOf(k)).toMatchObject({
        phase: expected,
        itemIdx: expectedIdx,
      });
    },
  );

  it('a disconnect remembers the phase it paused in', async () => {
    const k = makeEngine();
    await seedParty(k, {
      phase: 'FINALE_VOTE',
      itemIdx: 2,
      players: [referee(), player('u1')],
    });
    await k.engine.onDisconnect('m1', 'u1');
    expect(await k.state.meta('m1')).toMatchObject({
      phase: 'PAUSED',
      pausedPhase: 'FINALE_VOTE',
    });
  });
});

describe('MatchEngine party table', () => {
  const PARTY = {
    timer: { kind: 'perItem' as const, seconds: 30 },
    party: { enabled: true },
  };
  const TABLE = {
    timer: { kind: 'perItem' as const, seconds: 30 },
    party: { enabled: true, hostPlays: true, flow: 'table' as const },
  };
  const HOST = 'u1';
  const seedTable = (k: EngineKit, o: Parameters<typeof seedMatch>[1] = {}) =>
    seedMatch(k, {
      rules: TABLE,
      hostUserId: HOST,
      players: [player('u1'), player('u2'), player('u3')],
      ...o,
    });
  const finaleDoc = mcqDoc(1, { items: [mcqItem(7)] });
  const candidates = { EASY: { quizId: 'q2', versionId: 'v2', itemIdx: 0 } };
  const pendingFinale = () => ({
    candidates,
    difficulty: null,
    tally: null,
    item: null,
    doc: null,
  });
  const readyFinale = () => ({
    candidates,
    difficulty: 'EASY' as const,
    tally: { EASY: 1, MEDIUM: 0, HARD: 0 },
    item: finaleDoc.items[0],
    doc: finaleDoc,
  });
  const withPick = (
    itemIdx: number,
    payload: unknown,
    wager: number,
    id = 'a',
  ) => ({ ...answerDto(itemIdx, 5, payload, id), wager });
  const sentTo = (k: EngineKit, event: string) =>
    k.realtime.emitted.filter((e) => e.event === event).map((e) => e.to);
  const last = (k: EngineKit, event: string) =>
    k.realtime.events(event).at(-1)?.payload as any;
  const stored = (
    patch: Partial<{
      answerId: string;
      payload: unknown;
      isCorrect: boolean;
      points: number;
      wager: number;
    }> = {},
  ) => ({
    answerId: 'a',
    payload: right(1),
    serverMs: 900,
    isCorrect: true,
    closeness: 1,
    points: 2,
    streakAfter: 0,
    wager: 2,
    ...patch,
  });

  describe('start options', () => {
    function arrangeParty(
      k: EngineKit,
      o: { settings?: Record<string, unknown>; items?: number } = {},
    ) {
      k.modes.mode.rules = PARTY;
      k.modes.mode.slug = 'party';
      arrangeStart(k, { doc: mcqDoc(o.items ?? 5) });
      k.prisma.quiz.findMany.mockResolvedValue([]);
      k.rooms.assertHost.mockResolvedValue({
        id: 'room-1',
        settings: o.settings ?? {},
      });
    }
    const started = (k: EngineKit) =>
      k.realtime.events('match:started')[0].payload as any;

    it('plays the count, the seconds, the flow and the host seat the caller asks for', async () => {
      const k = makeEngine();
      arrangeParty(k);
      k.engine.rng = () => 0;
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'party',
        itemCount: 2,
        itemSeconds: 45,
        partyFlow: 'table',
        hostPlays: true,
      });
      const payload = started(k);
      expect(payload.quiz.itemCount).toBe(2);
      expect(payload.itemTimeMs).toBe(45_000);
      expect(payload.rules.timer).toEqual({ kind: 'perItem', seconds: 45 });
      expect(payload.rules.party).toMatchObject({
        flow: 'table',
        hostPlays: true,
      });
      expect(payload.players.map((p: any) => p.userId)).toEqual(['u1', 'u2']);
      const create = k.prisma.match.create.mock.calls[0][0].data;
      expect(create.itemOrder).toHaveLength(2);
      const authored = ['i1', 'i2', 'i3', 'i4', 'i5'];
      expect(
        [...create.itemOrder].sort(
          (a: string, b: string) => authored.indexOf(a) - authored.indexOf(b),
        ),
      ).toEqual(create.itemOrder);
      expect(create.rules.party.flow).toBe('table');
      expect((await k.state.meta('m1'))?.itemCount).toBe(2);
    });

    it('reads them from the room settings when the call names none, as a rematch does', async () => {
      const k = makeEngine();
      arrangeParty(k, {
        settings: {
          nextItemCount: 3,
          nextItemSeconds: 20,
          nextPartyFlow: 'table',
          nextHostPlays: true,
        },
      });
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'party',
      });
      const payload = started(k);
      expect(payload.quiz.itemCount).toBe(3);
      expect(payload.itemTimeMs).toBe(20_000);
      expect(payload.rules.party).toMatchObject({
        flow: 'table',
        hostPlays: true,
      });
    });

    it('typing chosen by the host reaches every player in the rules, and the call wins over the settings', async () => {
      for (const [setting, call, expected] of [
        ['typing', undefined, 'typing'],
        [undefined, 'typing', 'typing'],
        ['typing', 'choices', undefined],
        [null, undefined, undefined],
      ] as const) {
        const k = makeEngine();
        arrangeParty(k, { settings: { nextAnswerWay: setting } });
        await k.engine.start('u1', 'room-1', {
          quizId: 'quiz-1',
          modeId: 'party',
          answerWay: call,
        });
        expect(started(k).rules.answerWay).toBe(expected);
      }
    });

    it('the call wins over the settings and a count above the quiz plays it whole', async () => {
      const k = makeEngine();
      arrangeParty(k, {
        settings: { nextItemCount: 2, nextPartyFlow: 'table' },
        items: 4,
      });
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'party',
        itemCount: 20,
        partyFlow: 'referee',
      });
      const payload = started(k);
      expect(payload.quiz.itemCount).toBe(4);
      expect(payload.rules.party).not.toHaveProperty('flow');
    });

    it('a match that opts into nothing plays the mode exactly as written', async () => {
      const k = makeEngine();
      arrangeParty(k);
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'party',
      });
      const payload = started(k);
      expect(payload.rules).toEqual(mergeRules(PARTY));
      expect(payload.quiz.itemCount).toBe(5);
      expect(payload.players.map((p: any) => p.userId)).toEqual(['u2']);
    });

    it.each([
      [{ itemCount: 0 }, 'itemCount must be an integer from 1 to 100'],
      [{ itemCount: 2.5 }, 'itemCount must be an integer from 1 to 100'],
      [{ itemSeconds: 500 }, 'itemSeconds must be an integer from 5 to 120'],
      [{ partyFlow: 'loud' }, 'partyFlow must be referee or table'],
      [{ hostPlays: 'yes' }, 'hostPlays must be a boolean'],
      [{ answerWay: 'voice' }, 'answerWay must be choices or typing'],
    ])('refuses %j', async (opts: any, detail) => {
      const k = makeEngine();
      arrangeParty(k);
      await expect(
        k.engine.start('u1', 'room-1', {
          quizId: 'quiz-1',
          modeId: 'party',
          ...opts,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'BAD_REQUEST',
          details: [detail],
        }),
      });
      expect(k.prisma.match.create).not.toHaveBeenCalled();
    });

    it('LIVE5 and Showdown never read the room settings', async () => {
      for (const kind of ['LIVE5', 'SHOWDOWN'] as const) {
        const k = makeEngine();
        k.modes.mode.rules = { timer: { kind: 'perItem', seconds: 10 } };
        arrangeStart(k, { doc: mcqDoc(8) });
        k.rooms.assertHost.mockResolvedValue({
          id: 'room-1',
          settings: {
            nextItemCount: 2,
            nextItemSeconds: 60,
            nextAnswerWay: 'typing',
          },
        });
        await k.engine.start('u1', 'room-1', {
          quizId: 'quiz-1',
          modeId: 'live-5',
          kind,
        });
        const payload = started(k);
        expect(payload.rules).not.toHaveProperty('answerWay');
        expect(payload.quiz.itemCount).toBe(kind === 'LIVE5' ? 5 : 8);
        expect(payload.itemTimeMs).toBe(10_000);
      }
    });

    it('a non-party mode takes the count and the seconds but not the party keys', async () => {
      const k = makeEngine();
      k.modes.mode.rules = { timer: { kind: 'perItem', seconds: 10 } };
      arrangeStart(k, { doc: mcqDoc(6) });
      await k.engine.start('u1', 'room-1', {
        quizId: 'quiz-1',
        modeId: 'speed-run',
        itemCount: 4,
        itemSeconds: 25,
        partyFlow: 'table',
        hostPlays: true,
      });
      const payload = started(k);
      expect(payload.quiz.itemCount).toBe(4);
      expect(payload.itemTimeMs).toBe(25_000);
      expect(payload.rules.party).toEqual(mergeRules().party);
    });
  });

  describe('answers', () => {
    it('takes the value with the answer, scores it and says what is left', async () => {
      const k = makeEngine();
      await seedTable(k);
      await expect(
        k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2')),
      ).resolves.toEqual({
        status: 'accepted',
        serverMs: expect.any(Number),
        wager: 3,
        remaining: [1, 2],
        peers: [],
      });
      await k.engine.answer('m1', 'u3', withPick(0, wrong(1), 2, 'a3'));
      const players = await ctxPlayers(k);
      expect(players.u2).toMatchObject({ score: 3, picks: { 0: 3 }, wager: 0 });
      expect(players.u3).toMatchObject({ score: 0, picks: { 0: 2 } });
      expect((await k.state.answers('m1', 0)).u2).toMatchObject({
        points: 3,
        wager: 3,
      });
    });

    it.each([
      ['zero', 0, {}],
      ['above the item count', 4, {}],
      ['a fraction', 1.5, {}],
      ['a value already spent', 2, { picks: { 1: 2 } }],
    ])('refuses %s and stores nothing', async (_l, value, patch) => {
      const k = makeEngine();
      await seedTable(k, {
        players: [player('u1'), player('u2', patch)],
      });
      const res = await k.engine.answer(
        'm1',
        'u2',
        withPick(0, right(1), value),
      );
      expect(res.status).toBe('bad_wager');
      expect(res.remaining).toEqual(
        value === 2 && 'picks' in patch ? [1, 3] : [1, 2, 3],
      );
      expect(await k.state.answers('m1', 0)).toEqual({});
      expect((await ctxPlayers(k)).u2.score).toBe(0);
    });

    it('a spent value is fine again when uniquePicks is off', async () => {
      const k = makeEngine();
      await seedTable(k, {
        rules: { ...TABLE, party: { ...TABLE.party, uniquePicks: false } },
        players: [player('u1'), player('u2', { picks: { 1: 2 } })],
      });
      await expect(
        k.engine.answer('m1', 'u2', withPick(0, right(1), 2)),
      ).resolves.toMatchObject({ status: 'accepted', wager: 2 });
    });

    it('a retry is a dup that carries the first answer and what the player may see', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u3', withPick(0, wrong(1), 1, 'a3'));
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      await expect(
        k.engine.answer('m1', 'u2', withPick(0, wrong(1), 2, 'a2')),
      ).resolves.toEqual({
        status: 'dup',
        serverMs: expect.any(Number),
        wager: 3,
        remaining: [1, 2],
        peers: [{ userId: 'u3', payload: wrong(1), wager: 1 }],
      });
      expect((await ctxPlayers(k)).u2).toMatchObject({
        score: 3,
        picks: { 0: 3 },
      });
      // Even a retry with a value that could not be played: the answer is in.
      await expect(
        k.engine.answer('m1', 'u2', withPick(0, wrong(1), 9, 'a2')),
      ).resolves.toMatchObject({ status: 'dup', wager: 3 });
    });

    it('sends each answer to the players who have sent theirs, and names who answered to everyone', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      expect(sentTo(k, 'match:peer_answer')).toEqual([]);
      expect(last(k, 'match:answer_count')).toMatchObject({
        answered: 1,
        total: 3,
        userId: 'u2',
      });
      const ack = await k.engine.answer(
        'm1',
        'u3',
        withPick(0, wrong(1), 1, 'a3'),
      );
      expect(ack.peers).toEqual([
        { userId: 'u2', payload: right(1), wager: 3 },
      ]);
      expect(sentTo(k, 'match:peer_answer')).toEqual(['user:u2']);
      expect(last(k, 'match:peer_answer')).toMatchObject({
        matchId: 'm1',
        itemIdx: 0,
        userId: 'u3',
        payload: wrong(1),
        wager: 1,
        seq: expect.any(Number),
      });
      expect(last(k, 'match:peer_answer')).not.toHaveProperty('isCorrect');
    });

    it('a host who referees a table sees every answer as it comes', async () => {
      const k = makeEngine();
      await seedTable(k, {
        rules: { ...TABLE, party: { ...TABLE.party, hostPlays: false } },
        hostUserId: 'host',
        players: [
          player('host', { role: 'SPECTATOR' }),
          player('u2'),
          player('u3'),
        ],
      });
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      expect(sentTo(k, 'match:peer_answer')).toEqual(['user:host']);
    });

    it('above twelve players only the count goes out before answers close', async () => {
      const k = makeEngine();
      await seedTable(k, {
        doc: mcqDoc(3),
        players: Array.from({ length: 13 }, (_, i) => player(`u${i + 1}`)),
      });
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      const ack = await k.engine.answer(
        'm1',
        'u3',
        withPick(0, right(1), 3, 'a3'),
      );
      expect(ack).not.toHaveProperty('peers');
      expect(sentTo(k, 'match:peer_answer')).toEqual([]);
      expect(last(k, 'match:answer_count')).toMatchObject({ userId: 'u3' });
      expect((await k.engine.snapshot('m1', 'u3')) as any).toMatchObject({
        answeredIds: ['u2', 'u3'],
        peerAnswers: [],
      });
    });

    it('a pick placed first with match:wager still counts', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.wager('m1', 'u2', 0, 2);
      await expect(
        k.engine.answer('m1', 'u2', answerDto(0, 5, right(1), 'a2')),
      ).resolves.toMatchObject({
        status: 'accepted',
        wager: 2,
        remaining: [1, 3],
      });
    });

    it('the referee flow takes a value sent with the answer and shows nothing to the others', async () => {
      const k = makeEngine();
      await seedMatch(k, {
        rules: PARTY,
        hostUserId: 'host',
        players: [
          player('host', { role: 'SPECTATOR' }),
          player('u1'),
          player('u2'),
        ],
      });
      await expect(
        k.engine.answer('m1', 'u1', withPick(0, right(1), 3, 'a1')),
      ).resolves.toEqual({
        status: 'accepted',
        serverMs: expect.any(Number),
        wager: 3,
        remaining: [1, 2],
      });
      expect(last(k, 'match:answer_count')).not.toHaveProperty('userId');
      expect(sentTo(k, 'match:peer_answer')).toEqual([]);
      await expect(
        k.engine.answer('m1', 'u2', answerDto(0, 5, right(1), 'a2')),
      ).resolves.toEqual({ status: 'accepted', serverMs: expect.any(Number) });
      expect(k.realtime.events('match:answers')).toHaveLength(0);
    });

    it('the finale answer carries the bet and no list of values', async () => {
      const k = makeEngine();
      await seedTable(k, {
        itemIdx: 3,
        players: [
          player('u1', { wager: 10, score: 20 }),
          player('u2', { wager: 0 }),
        ],
      });
      await k.state.setFinale('m1', readyFinale());
      const ack = await k.engine.answer(
        'm1',
        'u1',
        withPick(3, right(7), 2, 'f1'),
      );
      expect(ack).toEqual({
        status: 'accepted',
        serverMs: expect.any(Number),
        wager: 10,
        peers: [],
      });
      expect((await ctxPlayers(k)).u1.score).toBe(30);
    });
  });

  describe('changing the value after answering', () => {
    const restake = (k: EngineKit, userId: string, points: number, idx = 0) =>
      k.engine.wager('m1', userId, idx, points);

    it('moves a right answer to another unspent value: the score, the picks and the stored answer follow', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      await expect(restake(k, 'u2', 1)).resolves.toEqual({
        ok: true,
        wager: 1,
        remaining: [2, 3],
      });
      expect((await ctxPlayers(k)).u2).toMatchObject({
        score: 1,
        picks: { 0: 1 },
        wager: 0,
        correct: 1,
        answered: 1,
      });
      expect((await k.state.answers('m1', 0)).u2).toMatchObject({
        answerId: 'a2',
        payload: right(1),
        isCorrect: true,
        points: 1,
        wager: 1,
      });
      const snap = (await k.engine.snapshot('m1', 'u2')) as any;
      expect(snap.myAnswer).toMatchObject({ wager: 1 });
      expect(snap.picksUsed).toEqual([1]);
      expect(snap.peerAnswers).toEqual([
        { userId: 'u2', payload: right(1), wager: 1 },
      ]);
      expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION' });
    });

    it('moves a wrong answer too, which still scores nothing', async () => {
      const k = makeEngine();
      await seedTable(k, {
        itemIdx: 1,
        players: [
          player('u1'),
          player('u2'),
          player('u3', { score: 4, picks: { 0: 1 } }),
        ],
      });
      await k.engine.answer('m1', 'u3', withPick(1, wrong(2), 2, 'a3'));
      await expect(restake(k, 'u3', 3, 1)).resolves.toEqual({
        ok: true,
        wager: 3,
        remaining: [2],
      });
      expect((await ctxPlayers(k)).u3).toMatchObject({
        score: 4,
        picks: { 0: 1, 1: 3 },
      });
      expect((await k.state.answers('m1', 1)).u3).toMatchObject({
        isCorrect: false,
        points: 0,
        wager: 3,
      });
    });

    it('the value the answer already carries changes nothing', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 2, 'a2'));
      await k.engine.answer('m1', 'u3', withPick(0, right(1), 3, 'a3'));
      const before = k.realtime.emitted.length;
      await expect(restake(k, 'u2', 2)).resolves.toEqual({
        ok: true,
        wager: 2,
        remaining: [1, 3],
      });
      expect(k.redis.client.matchAnswerCas).not.toHaveBeenCalled();
      expect(k.realtime.emitted).toHaveLength(before);
      expect((await ctxPlayers(k)).u2).toMatchObject({
        score: 2,
        picks: { 0: 2 },
      });
    });

    it.each([
      ['a value spent on another item', 2],
      ['zero', 0],
      ['above the item count', 4],
      ['a fraction', 1.5],
    ])('refuses %s and keeps the answer as it was', async (_l, value) => {
      const k = makeEngine();
      await seedTable(k, {
        players: [
          player('u1'),
          player('u2', { picks: { 1: 2 } }),
          player('u3'),
        ],
      });
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      await expect(restake(k, 'u2', value)).resolves.toEqual({ ok: false });
      expect((await ctxPlayers(k)).u2).toMatchObject({
        score: 3,
        picks: { 0: 3, 1: 2 },
      });
      expect((await k.state.answers('m1', 0)).u2).toMatchObject({
        points: 3,
        wager: 3,
      });
    });

    it('a spent value is fine when uniquePicks is off', async () => {
      const k = makeEngine();
      await seedTable(k, {
        rules: { ...TABLE, party: { ...TABLE.party, uniquePicks: false } },
        players: [
          player('u1'),
          player('u2', { picks: { 1: 2 } }),
          player('u3'),
        ],
      });
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      await expect(restake(k, 'u2', 2)).resolves.toEqual({
        ok: true,
        wager: 2,
        remaining: [1, 3],
      });
      expect((await ctxPlayers(k)).u2).toMatchObject({
        score: 2,
        picks: { 0: 2, 1: 2 },
      });
    });

    it('is closed once answers are', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED' });
      await expect(restake(k, 'u2', 1)).resolves.toEqual({ ok: false });
      await k.engine.advance('m1', 6);
      expect(await phaseOf(k)).toMatchObject({ phase: 'REVEAL' });
      await expect(restake(k, 'u2', 1)).resolves.toEqual({ ok: false });
      expect((await ctxPlayers(k)).u2).toMatchObject({
        score: 3,
        picks: { 0: 3 },
      });
    });

    it('never moves the finale bet', async () => {
      const k = makeEngine();
      await seedTable(k, {
        itemIdx: 3,
        players: [player('u1', { wager: 10, score: 20 }), player('u2')],
      });
      await k.state.setFinale('m1', readyFinale());
      await k.engine.answer('m1', 'u1', answerDto(3, 5, right(7), 'f1'));
      await expect(restake(k, 'u1', 2, 3)).resolves.toEqual({ ok: false });
      expect((await k.state.answers('m1', 3)).u1).toMatchObject({
        points: 10,
        wager: 10,
      });
      expect((await ctxPlayers(k)).u1.score).toBe(30);
    });

    it('tells everyone who already holds the answer, and only them', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      await k.engine.answer('m1', 'u3', withPick(0, wrong(1), 1, 'a3'));
      k.realtime.emitted.length = 0;
      await restake(k, 'u2', 2);
      expect(sentTo(k, 'match:peer_answer')).toEqual(['user:u3']);
      expect(last(k, 'match:peer_answer')).toEqual({
        matchId: 'm1',
        itemIdx: 0,
        userId: 'u2',
        payload: right(1),
        wager: 2,
        seq: expect.any(Number),
        serverNow: expect.any(Number),
      });
      expect(k.realtime.events('match:answers')).toHaveLength(0);
      expect(k.realtime.events('match:answer_count')).toHaveLength(0);
    });

    it('a host who referees hears it too', async () => {
      const k = makeEngine();
      await seedTable(k, {
        rules: { ...TABLE, party: { ...TABLE.party, hostPlays: false } },
        hostUserId: 'host',
        players: [
          player('host', { role: 'SPECTATOR' }),
          player('u2'),
          player('u3'),
        ],
      });
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      k.realtime.emitted.length = 0;
      await restake(k, 'u2', 1);
      expect(sentTo(k, 'match:peer_answer')).toEqual(['user:host']);
    });

    it('above twelve players nobody is told', async () => {
      const k = makeEngine();
      await seedTable(k, {
        players: Array.from({ length: 13 }, (_, i) => player(`u${i + 1}`)),
      });
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      await k.engine.answer('m1', 'u3', withPick(0, right(1), 2, 'a3'));
      k.realtime.emitted.length = 0;
      await expect(restake(k, 'u2', 1)).resolves.toMatchObject({ ok: true });
      expect(sentTo(k, 'match:peer_answer')).toEqual([]);
    });

    it('a change that loses a race tries once more, then gives up', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      k.redis.client.matchAnswerCas.mockResolvedValueOnce(0);
      await expect(restake(k, 'u2', 1)).resolves.toMatchObject({
        ok: true,
        wager: 1,
      });
      expect(k.redis.client.matchAnswerCas).toHaveBeenCalledTimes(2);
      expect((await ctxPlayers(k)).u2).toMatchObject({
        score: 1,
        picks: { 0: 1 },
      });
      k.redis.client.matchAnswerCas
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);
      await expect(restake(k, 'u2', 2)).resolves.toEqual({ ok: false });
      expect((await ctxPlayers(k)).u2).toMatchObject({
        score: 1,
        picks: { 0: 1 },
      });
      expect((await k.state.answers('m1', 0)).u2).toMatchObject({ wager: 1 });
    });

    it('a change that lands as answers close is added to the list everyone holds', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      const cas = k.redis.client.matchAnswerCas.getMockImplementation()!;
      k.redis.client.matchAnswerCas.mockImplementationOnce(
        async (...args: [string, string, string, string]) => {
          await k.redis.client.hset('match:m1', 'phase', 'LOCKED');
          return cas(...args);
        },
      );
      await expect(restake(k, 'u2', 1)).resolves.toMatchObject({ ok: true });
      expect(last(k, 'match:answers')).toMatchObject({
        itemIdx: 0,
        answers: expect.arrayContaining([
          { userId: 'u2', payload: right(1), wager: 1 },
        ]),
      });
    });

    it('the referee flow still refuses once the player has answered', async () => {
      const k = makeEngine();
      await seedMatch(k, {
        rules: PARTY,
        hostUserId: 'host',
        players: [
          player('host', { role: 'SPECTATOR' }),
          player('u1'),
          player('u2'),
        ],
      });
      await k.engine.answer('m1', 'u1', withPick(0, right(1), 3, 'a1'));
      await expect(restake(k, 'u1', 1)).resolves.toEqual({ ok: false });
      expect((await ctxPlayers(k)).u1).toMatchObject({
        score: 3,
        picks: { 0: 3 },
      });
      expect((await k.state.answers('m1', 0)).u1).toMatchObject({ wager: 3 });
    });
  });

  describe('the hold before the answer', () => {
    it('waits in LOCKED for the host once everyone has answered, with every answer shown', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u1', withPick(0, right(1), 1, 'a1'));
      await k.engine.answer('m1', 'u2', withPick(0, wrong(1), 2, 'a2'));
      await k.engine.answer('m1', 'u3', withPick(0, right(1), 3, 'a3'));
      expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED', seq: 6 });
      expect(k.queue.add).toHaveBeenCalledWith(
        'match-phase',
        'advance',
        { matchId: 'm1', expectedSeq: 6 },
        expect.objectContaining({ delay: 120_000 }),
      );
      expect(last(k, 'match:answers')).toMatchObject({
        itemIdx: 0,
        answered: 3,
        total: 3,
        answers: [
          { userId: 'u1', payload: right(1), wager: 1 },
          { userId: 'u2', payload: wrong(1), wager: 2 },
          { userId: 'u3', payload: right(1), wager: 3 },
        ],
      });
      expect(sentTo(k, 'match:answers')).toEqual(['room:room-1']);
    });

    it('the question timer ends in the same hold, silent players listed without an answer', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 2, 'a2'));
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED' });
      expect(last(k, 'match:answers')).toMatchObject({
        answered: 1,
        total: 3,
        answers: [
          { userId: 'u1', payload: null, wager: null },
          { userId: 'u2', payload: right(1), wager: 2 },
          { userId: 'u3', payload: null, wager: null },
        ],
      });
    });

    it('takes an answer that was on its way when answers closed and adds it to the list', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'LOCKED', questionAgoMs: 1000 });
      await expect(
        k.engine.answer('m1', 'u2', withPick(0, right(1), 2, 'a2')),
      ).resolves.toMatchObject({ status: 'accepted' });
      expect(last(k, 'match:answers')).toMatchObject({
        answered: 1,
        answers: expect.arrayContaining([
          { userId: 'u2', payload: right(1), wager: 2 },
        ]),
      });
      expect(await phaseOf(k)).toMatchObject({ phase: 'LOCKED', seq: 5 });
    });

    it('refuses an answer once the others are on screen', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'LOCKED', questionAgoMs: 1000 });
      await k.redis.client.hset(
        'match:m1',
        'phaseStartedAt',
        String(Date.now() - PHASE_MS.LOCKED - 50),
      );
      await expect(
        k.engine.answer('m1', 'u2', withPick(0, right(1), 2, 'a2')),
      ).resolves.toEqual({ status: 'late' });
      expect(await k.state.answers('m1', 0)).toEqual({});
    });

    it('the referee flow keeps accepting through its short LOCKED', async () => {
      const k = makeEngine();
      await seedMatch(k, {
        rules: PARTY,
        hostUserId: 'host',
        phase: 'LOCKED',
        questionAgoMs: 1000,
        players: [player('host', { role: 'SPECTATOR' }), player('u1')],
      });
      await k.redis.client.hset(
        'match:m1',
        'phaseStartedAt',
        String(Date.now() - PHASE_MS.LOCKED - 50),
      );
      await expect(
        k.engine.answer('m1', 'u1', answerDto(0, 5, right(1))),
      ).resolves.toMatchObject({ status: 'accepted' });
    });

    it('the host shows the answer from LOCKED; nobody else can', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'LOCKED' });
      await expect(k.engine.next('m1', 'u2')).rejects.toMatchObject(
        codeOf('NOT_HOST'),
      );
      await expect(k.engine.next('m1', HOST)).resolves.toEqual({
        phase: 'REVEAL',
      });
    });

    it('a second tap meant for the same phase does not skip the next one', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'LOCKED' });
      await expect(k.engine.next('m1', HOST, 5)).resolves.toEqual({
        phase: 'REVEAL',
      });
      await expect(k.engine.next('m1', HOST, 5)).resolves.toEqual({
        phase: 'REVEAL',
      });
      expect(await phaseOf(k)).toMatchObject({ phase: 'REVEAL', seq: 6 });
      await expect(k.engine.next('m1', HOST, 6)).resolves.toEqual({
        phase: 'LEADERBOARD',
      });
    });

    it('a stale tap is still refused to a player who is not the host', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'REVEAL' });
      await expect(k.engine.next('m1', 'u2', 1)).rejects.toMatchObject(
        codeOf('NOT_HOST'),
      );
    });
  });

  describe('judging', () => {
    it('the host corrects their own row', async () => {
      const k = makeEngine();
      await seedTable(k, {
        phase: 'REVEAL',
        players: [player('u1'), player('u2')],
      });
      await k.state.putAnswer(
        'm1',
        0,
        'u1',
        stored({ payload: wrong(1), isCorrect: false, points: 0 }),
      );
      await expect(
        k.engine.override('m1', HOST, {
          itemIdx: 0,
          userId: 'u1',
          isCorrect: true,
        }),
      ).resolves.toEqual({ points: 2, score: 2 });
      expect(last(k, 'match:answer_corrected')).toMatchObject({
        userId: 'u1',
        isCorrect: true,
        points: 2,
        score: 2,
        byUserId: 'u1',
      });
    });

    it('a playing host in the referee flow still cannot', async () => {
      const k = makeEngine();
      await seedMatch(k, {
        rules: { ...PARTY, party: { enabled: true, hostPlays: true } },
        hostUserId: 'u1',
        phase: 'REVEAL',
      });
      await k.state.putAnswer('m1', 0, 'u1', stored());
      await expect(
        k.engine.override('m1', 'u1', {
          itemIdx: 0,
          userId: 'u1',
          isCorrect: false,
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          details: ['cannot override your own answer'],
        }),
      });
    });
  });

  describe('scores after every item', () => {
    it('goes from the reveal to the leaderboard and waits for the host', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'REVEAL', itemIdx: 0 });
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({
        phase: 'LEADERBOARD',
        itemIdx: 0,
      });
      expect(k.queue.add).toHaveBeenCalledWith(
        'match-phase',
        'advance',
        { matchId: 'm1', expectedSeq: 6 },
        expect.objectContaining({ delay: 120_000 }),
      );
      expect(k.realtime.events('match:leaderboard')).toHaveLength(1);
      await k.engine.advance('m1', 6);
      expect(await phaseOf(k)).toMatchObject({
        phase: 'ROUND_INTRO',
        itemIdx: 1,
      });
    });

    it('shows the last item’s scores before the finale vote', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'REVEAL', itemIdx: 2 });
      await k.state.setFinale('m1', pendingFinale());
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({
        phase: 'LEADERBOARD',
        itemIdx: 2,
      });
      await k.engine.advance('m1', 6);
      expect(await phaseOf(k)).toMatchObject({
        phase: 'FINALE_VOTE',
        itemIdx: 2,
      });
    });

    it('without a finale the last reveal ends at the podium', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'REVEAL', itemIdx: 2 });
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'PODIUM' });
    });

    it('a leaderboard with no item after it never asks for one', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'LEADERBOARD', itemIdx: 2 });
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'PODIUM' });
    });

    it('the referee flow still shows it every five items only', async () => {
      const k = makeEngine();
      await seedMatch(k, {
        rules: PARTY,
        hostUserId: 'host',
        doc: mcqDoc(6),
        phase: 'REVEAL',
        itemIdx: 0,
        players: [player('host', { role: 'SPECTATOR' }), player('u1')],
      });
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({
        phase: 'ROUND_INTRO',
        itemIdx: 1,
      });
    });
  });

  describe('finale', () => {
    it('a vote names who cast it and for what', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'FINALE_VOTE', itemIdx: 2 });
      await k.state.setFinale('m1', pendingFinale());
      await k.engine.vote('m1', 'u2', 'HARD');
      expect(last(k, 'match:finale_vote')).toMatchObject({
        tally: { EASY: 0, MEDIUM: 0, HARD: 1 },
        voted: 1,
        total: 3,
        userId: 'u2',
        difficulty: 'HARD',
      });
    });

    it('counts the bets as they come, then puts them on the table and waits for the host', async () => {
      const k = makeEngine();
      await seedTable(k, {
        phase: 'FINALE_WAGER',
        itemIdx: 2,
        players: [
          player('u1', { score: 9 }),
          player('u2', { score: 30 }),
          player('u3', { score: -4 }),
        ],
      });
      await k.state.setFinale('m1', readyFinale());
      await k.engine.wager('m1', 'u1', 2, 10);
      expect(last(k, 'match:finale_wagers')).toEqual(
        expect.objectContaining({ wagered: 1, total: 3, userId: 'u1' }),
      );
      expect(last(k, 'match:finale_wagers')).not.toHaveProperty('wagers');
      await k.engine.wager('m1', 'u1', 2, 20);
      expect(last(k, 'match:finale_wagers')).toMatchObject({ wagered: 1 });
      await k.engine.wager('m1', 'u2', 2, 10);
      expect(await phaseOf(k)).toMatchObject({ phase: 'FINALE_WAGER', seq: 5 });
      await expect(k.engine.wager('m1', 'u3', 2, 0)).resolves.toEqual({
        ok: true,
        wager: 0,
      });
      expect(await phaseOf(k)).toMatchObject({
        phase: 'FINALE_WAGER',
        seq: 6,
        itemIdx: 2,
      });
      expect(k.queue.add).toHaveBeenLastCalledWith(
        'match-phase',
        'advance',
        { matchId: 'm1', expectedSeq: 6 },
        expect.objectContaining({ delay: 120_000 }),
      );
      expect(last(k, 'match:finale_wagers')).toMatchObject({
        wagered: 3,
        total: 3,
        wagers: [
          { userId: 'u2', wager: 10, score: 30 },
          { userId: 'u1', wager: 20, score: 9 },
          { userId: 'u3', wager: 0, score: -4 },
        ],
      });
      await expect(k.engine.wager('m1', 'u1', 2, 0)).resolves.toEqual({
        ok: false,
      });
      expect((await ctxPlayers(k)).u1.wager).toBe(20);
      await expect(k.engine.next('m1', HOST, 6)).resolves.toEqual({
        phase: 'QUESTION',
      });
      expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION', itemIdx: 3 });
    });

    it('when the bet timer runs out the table shows what is in, the rest play for nothing', async () => {
      const k = makeEngine();
      await seedTable(k, {
        phase: 'FINALE_WAGER',
        itemIdx: 2,
        players: [player('u1', { score: 9 }), player('u2', { score: 30 })],
      });
      await k.state.setFinale('m1', readyFinale());
      await k.engine.wager('m1', 'u1', 2, 10);
      await k.engine.advance('m1', 5);
      expect(await phaseOf(k)).toMatchObject({ phase: 'FINALE_WAGER', seq: 6 });
      expect(last(k, 'match:finale_wagers')).toMatchObject({
        wagered: 1,
        total: 2,
        wagers: [
          { userId: 'u2', wager: 0, score: 30 },
          { userId: 'u1', wager: 10, score: 9 },
        ],
      });
      await k.engine.advance('m1', 6);
      expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION', itemIdx: 3 });
    });

    it('a bet that slips in while the table goes out is added to it', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'FINALE_WAGER', itemIdx: 2 });
      await k.state.setFinale('m1', readyFinale());
      jest
        .spyOn(k.state, 'wagersShown')
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      await k.engine.wager('m1', 'u2', 2, 20);
      const events = k.realtime.events('match:finale_wagers');
      expect(events).toHaveLength(2);
      expect((events[1].payload as any).wagers).toEqual(
        expect.arrayContaining([{ userId: 'u2', wager: 20, score: 0 }]),
      );
    });

    it('a new vote round clears the table', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'REVEAL', itemIdx: 2 });
      await k.state.setFinale('m1', pendingFinale());
      await k.state.showWagers('m1');
      await k.state.markWagered('m1', 'u1');
      await k.engine.advance('m1', 5);
      await k.engine.advance('m1', 6);
      expect(await phaseOf(k)).toMatchObject({ phase: 'FINALE_VOTE' });
      expect(await k.state.wagersShown('m1')).toBe(false);
      expect(await k.state.wagered('m1')).toEqual([]);
    });

    it('the referee flow opens the question as soon as the bets are in', async () => {
      const k = makeEngine();
      await seedMatch(k, {
        rules: PARTY,
        hostUserId: 'host',
        phase: 'FINALE_WAGER',
        itemIdx: 2,
        players: [player('host', { role: 'SPECTATOR' }), player('u1')],
      });
      await k.state.setFinale('m1', readyFinale());
      await k.engine.wager('m1', 'u1', 2, 10);
      expect(await phaseOf(k)).toMatchObject({ phase: 'QUESTION', itemIdx: 3 });
      expect(k.realtime.events('match:finale_wagers')).toHaveLength(0);
    });

    it('a silent finale row shows the bet that was riding on it', async () => {
      const k = makeEngine();
      await seedTable(k, {
        phase: 'LOCKED',
        itemIdx: 3,
        players: [player('u1', { wager: 6 }), player('u2', { wager: 0 })],
      });
      await k.state.setFinale('m1', readyFinale());
      await k.engine.advance('m1', 5);
      expect(last(k, 'match:reveal').perPlayer).toEqual([
        expect.objectContaining({ userId: 'u1', payload: null, wager: 6 }),
        expect.objectContaining({ userId: 'u2', payload: null, wager: 0 }),
      ]);
    });

    it('a player who bet and sent no answer loses the bet, once', async () => {
      const k = makeEngine();
      await seedTable(k, {
        phase: 'LOCKED',
        itemIdx: 3,
        players: [
          player('u1', { score: 15, wager: 10 }),
          player('u2', { score: 8, wager: 0 }),
          // Already charged before a pause: the replayed reveal takes nothing.
          player('u3', { score: 0, wager: 20, finaleForfeit: 20 }),
        ],
      });
      await k.state.setFinale('m1', readyFinale());
      await k.engine.advance('m1', 5);
      expect(last(k, 'match:reveal').perPlayer).toEqual([
        expect.objectContaining({ userId: 'u1', wager: 10, points: -10 }),
        expect.objectContaining({ userId: 'u2', wager: 0, points: 0 }),
        expect.objectContaining({ userId: 'u3', wager: 20, points: -20 }),
      ]);
      const players = await ctxPlayers(k);
      expect(players.u1).toMatchObject({ score: 5, finaleForfeit: 10 });
      expect(players.u2.score).toBe(8);
      expect(players.u2.finaleForfeit).toBeUndefined();
      expect(players.u3.score).toBe(0);
    });

    it('the referee flow takes a silent finale bet too', async () => {
      const k = makeEngine();
      await seedMatch(k, {
        rules: PARTY,
        hostUserId: 'host',
        phase: 'LOCKED',
        itemIdx: 3,
        players: [
          player('host', { role: 'SPECTATOR' }),
          player('u1', { score: 15, wager: 20 }),
        ],
      });
      await k.state.setFinale('m1', readyFinale());
      await k.engine.advance('m1', 5);
      expect(last(k, 'match:reveal').perPlayer).toEqual([
        expect.objectContaining({ userId: 'u1', wager: 20, points: -20 }),
      ]);
      expect((await ctxPlayers(k)).u1.score).toBe(-5);
    });
  });

  describe('snapshot', () => {
    it('before answering a player learns who answered, not what, and never a verdict', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      const waiting = (await k.engine.snapshot('m1', 'u1')) as any;
      expect(waiting).toMatchObject({
        answeredIds: ['u2'],
        peerAnswers: [],
        lastReveal: null,
        myPicks: [],
        myAnswer: null,
      });
      const sent = (await k.engine.snapshot('m1', 'u2')) as any;
      expect(sent.peerAnswers).toEqual([
        { userId: 'u2', payload: right(1), wager: 3 },
      ]);
      expect(sent.myAnswer).toEqual({
        answerId: 'a2',
        payload: right(1),
        serverMs: expect.any(Number),
        wager: 3,
      });
      expect(sent.myPicks).toEqual([{ itemIdx: 0, pick: 3, isCorrect: null }]);
      expect(typeof sent.seq).toBe('number');
    });

    it('counts the players the item waits for, as the live count does', async () => {
      const k = makeEngine();
      await seedTable(k, {
        players: [
          player('u1'),
          player('u2'),
          player('u3', { connected: false }),
        ],
      });
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      expect(k.realtime.events('match:answer_count')[0].payload).toMatchObject({
        total: 2,
      });
      expect((await k.engine.snapshot('m1', 'u1')) as any).toMatchObject({
        answered: 1,
        total: 2,
      });
    });

    it('a snapshot without a user gets no answers while the question is open', async () => {
      const k = makeEngine();
      await seedTable(k);
      await k.engine.answer('m1', 'u2', withPick(0, right(1), 3, 'a2'));
      expect((await k.engine.snapshot('m1')) as any).toMatchObject({
        answeredIds: ['u2'],
        peerAnswers: [],
        myPicks: [],
      });
    });

    it('once answers close everyone gets them', async () => {
      const k = makeEngine();
      await seedTable(k, { phase: 'LOCKED' });
      await k.state.putAnswer('m1', 0, 'u2', stored({ answerId: 'a2' }));
      expect((await k.engine.snapshot('m1', 'u3')) as any).toMatchObject({
        peerAnswers: [{ userId: 'u2', payload: right(1), wager: 2 }],
        lastReveal: null,
      });
    });

    it.each(['REVEAL', 'LEADERBOARD', 'PODIUM'] as const)(
      'in %s it carries the last reveal with every row and the values spent so far',
      async (phase) => {
        const k = makeEngine();
        await seedTable(k, {
          phase,
          itemIdx: 1,
          players: [
            player('u1', { picks: { 0: 3, 1: 2 }, score: 5 }),
            player('u2', { picks: { 0: 1, 1: 3 }, score: -2 }),
            player('u3', { picks: { 0: 2, 1: 1 } }),
          ],
        });
        await k.state.putAnswer(
          'm1',
          0,
          'u1',
          stored({ answerId: 'p1', points: 3, wager: 3 }),
        );
        await k.state.putAnswer(
          'm1',
          1,
          'u1',
          stored({ answerId: 'a1', payload: right(2), points: 2, wager: 2 }),
        );
        await k.state.putAnswer(
          'm1',
          1,
          'u2',
          stored({
            answerId: 'a2',
            payload: wrong(2),
            isCorrect: false,
            points: -3,
            wager: 3,
          }),
        );
        const snap = (await k.engine.snapshot('m1', 'u1')) as any;
        expect(snap.lastReveal).toEqual({
          itemIdx: 1,
          correct: { optionId: 'i2o1' },
          explanation: null,
          perPlayer: [
            expect.objectContaining({
              userId: 'u1',
              isCorrect: true,
              points: 2,
              wager: 2,
            }),
            expect.objectContaining({
              userId: 'u2',
              isCorrect: false,
              points: -3,
              wager: 3,
            }),
            expect.objectContaining({
              userId: 'u3',
              payload: null,
              points: 0,
              wager: 1,
            }),
          ],
        });
        expect(snap.myPicks).toEqual([
          { itemIdx: 0, pick: 3, isCorrect: true },
          { itemIdx: 1, pick: 2, isCorrect: true },
        ]);
        expect(((await k.engine.snapshot('m1', 'u3')) as any).myPicks).toEqual([
          { itemIdx: 0, pick: 2, isCorrect: null },
          { itemIdx: 1, pick: 1, isCorrect: null },
        ]);
        if (phase === 'REVEAL') expect(snap.myAnswer.isCorrect).toBe(true);
      },
    );

    it('a correction shows in the values spent', async () => {
      const k = makeEngine();
      await seedTable(k, {
        phase: 'REVEAL',
        players: [player('u1'), player('u2', { picks: { 0: 2 }, score: 2 })],
      });
      await k.state.putAnswer('m1', 0, 'u2', stored({ answerId: 'a2' }));
      await k.engine.override('m1', HOST, {
        itemIdx: 0,
        userId: 'u2',
        isCorrect: false,
      });
      expect(((await k.engine.snapshot('m1', 'u2')) as any).myPicks).toEqual([
        { itemIdx: 0, pick: 2, isCorrect: false },
      ]);
    });

    it('lists the votes by player and the bets once they are on the table', async () => {
      const k = makeEngine();
      await seedTable(k, {
        phase: 'FINALE_WAGER',
        itemIdx: 2,
        players: [
          player('u1', { score: 9, wager: 4 }),
          player('u2', { score: 30 }),
        ],
      });
      await k.state.setFinale('m1', readyFinale());
      await k.state.vote('m1', 'u1', 'EASY');
      await k.state.markWagered('m1', 'u1');
      expect(
        ((await k.engine.snapshot('m1', 'u2')) as any).finale,
      ).toMatchObject({ votes: { u1: 'EASY' }, wagered: 1, wagers: null });
      await k.state.showWagers('m1');
      expect(
        ((await k.engine.snapshot('m1', 'u2')) as any).finale,
      ).toMatchObject({
        wagered: 1,
        wagers: [
          { userId: 'u2', wager: 0, score: 30 },
          { userId: 'u1', wager: 4, score: 9 },
        ],
      });
    });

    it('the referee flow snapshot has none of it and keeps the stored answer whole', async () => {
      const k = makeEngine();
      await seedMatch(k, {
        rules: PARTY,
        hostUserId: 'host',
        players: [player('host', { role: 'SPECTATOR' }), player('u1')],
      });
      await k.engine.answer('m1', 'u1', answerDto(0, 5, right(1), 'a1'));
      const snap = (await k.engine.snapshot('m1', 'u1')) as any;
      for (const key of [
        'answeredIds',
        'total',
        'peerAnswers',
        'lastReveal',
        'myPicks',
      ])
        expect(snap).not.toHaveProperty(key);
      expect(snap.myAnswer).toMatchObject({ isCorrect: true, points: 1 });
    });
  });

  it.each([
    ['LOCKED', 1, 'LOCKED', 1],
    ['REVEAL', 1, 'REVEAL', 1],
    ['LEADERBOARD', 1, 'LEADERBOARD', 1],
    ['QUESTION', 1, 'ROUND_INTRO', 1],
    ['LOCKED', 3, 'LOCKED', 3],
    ['REVEAL', 3, 'REVEAL', 3],
    ['FINALE_WAGER', 2, 'FINALE_VOTE', 2],
  ] as const)(
    'a pause taken in %s at item %i resumes in %s',
    async (paused, itemIdx, expected, expectedIdx) => {
      const k = makeEngine();
      await seedTable(k, {
        phase: 'PAUSED',
        itemIdx,
        players: [player('u1', { connected: false }), player('u2')],
      });
      await k.state.setFinale('m1', readyFinale());
      await k.redis.client.hset('match:m1', 'pausedPhase', paused);
      await k.engine.onReconnect('m1', 'u1');
      expect(await phaseOf(k)).toMatchObject({
        phase: expected,
        itemIdx: expectedIdx,
      });
    },
  );

  it('follows the room to its new host at once', async () => {
    const k = makeEngine();
    await seedTable(k, { phase: 'LOCKED' });
    await k.engine.setHost('m1', 'u2');
    await expect(k.engine.next('m1', 'u1')).rejects.toMatchObject(
      codeOf('NOT_HOST'),
    );
    await expect(k.engine.next('m1', 'u2')).resolves.toEqual({
      phase: 'REVEAL',
    });
    await expect(k.engine.setHost('gone', 'u2')).resolves.toBeUndefined();
    expect(await k.state.meta('gone')).toBeNull();
  });
});
