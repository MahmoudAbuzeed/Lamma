import { AFLAM_MS, PHASE_MS } from '../match.types';
import {
  EngineKit,
  jobIds,
  makeEngine,
  phaseOf,
} from '../../../test/kit/engine';
import { aflamTitles } from './aflam-titles';
import { IDLE_TURNS_LIMIT, RESHUFFLE_LIMIT } from './aflam-turns';

const AFLAM_RULES = {
  timer: { kind: 'none', seconds: 300 },
  hints: 'never',
  team: { enabled: true, size: 4 },
  aflam: { enabled: true },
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
    settings?: Record<string, unknown>;
  } = {},
): EngineKit {
  const k = makeEngine({ flags: { aflam: true, ...o.flags } });
  k.modes.mode.rules = AFLAM_RULES;
  k.modes.mode.slug = 'aflam';
  k.modes.mode.applicableFormats = [];
  const members = o.members ?? FOUR;
  k.rooms.assertHost.mockResolvedValue({
    id: 'room-1',
    settings: { videoEnabled: true, ...o.settings },
  });
  k.rooms.connectedSet.mockResolvedValue(new Set(o.connected ?? members));
  k.rooms.teamsOf.mockResolvedValue(o.teams ?? SIDES);
  k.prisma.roomMember.findMany.mockResolvedValue(members.map(member));
  k.prisma.match.create.mockResolvedValue({ id: 'm1' });
  // Team 0 acts first, and every draw of titles is the same.
  k.engine.rng = () => 0;
  return k;
}

const start = (k: EngineKit, opts: Record<string, unknown> = {}) =>
  k.engine.start('u1', 'room-1', { modeId: 'aflam', ...opts });

async function tick(k: EngineKit) {
  const { seq } = await phaseOf(k);
  await k.engine.advance('m1', seq!);
}

const lastOf = (k: EngineKit, event: string, to?: string) =>
  k.realtime
    .events(event)
    .filter((e) => !to || e.to === to)
    .at(-1)?.payload as any;

const phase = (k: EngineKit) => lastOf(k, 'match:phase');

const playersOf = async (k: EngineKit) =>
  Object.fromEntries((await k.state.players('m1')).map((p) => [p.userId, p]));

/** The other side names the first title on offer. */
async function pickFirst(k: EngineKit) {
  const { turnIdx, pickingTeam } = phase(k).aflam;
  const picker = pickingTeam === 0 ? 'u1' : 'u3';
  const offered = lastOf(k, 'match:aflam_suggestions', `user:${picker}`);
  return k.engine.aflam.pick('m1', picker, {
    turnIdx,
    titleId: offered.titles[0].id,
  });
}

/** Plays the next turn from STARTING or AFLAM_RESULT to its AFLAM_RESULT. */
async function playTurn(
  k: EngineKit,
  how: 'guessed' | 'timeout' | 'passed' | 'untouched',
) {
  await tick(k);
  const { turnIdx, actorUserId } = phase(k).aflam;
  if (how === 'untouched') await tick(k);
  else await pickFirst(k);
  if (how === 'guessed')
    await k.engine.aflam.correct('m1', actorUserId, { turnIdx });
  else if (how === 'passed')
    await k.engine.aflam.pass('m1', actorUserId, { turnIdx });
  else await tick(k);
  return { turnIdx, actorUserId };
}

/** Starts a match and brings it to the first turn's AFLAM_ACT. */
async function toAct(k: EngineKit, opts: Record<string, unknown> = {}) {
  await start(k, opts);
  await tick(k);
  await pickFirst(k);
  return lastOf(k, 'match:aflam_secret', 'user:u1') as {
    turnIdx: number;
    title: string;
  };
}

afterEach(() => jest.restoreAllMocks());

describe('Aflam: start', () => {
  it('is refused while its switch is off, also when the flag row is missing', async () => {
    const off = arrange({ flags: { aflam: false } });
    await expect(start(off)).rejects.toMatchObject(codeOf('AFLAM_OFF'));
    const missing = makeEngine();
    missing.modes.mode.rules = AFLAM_RULES;
    await expect(start(missing)).rejects.toMatchObject(codeOf('AFLAM_OFF'));
    expect(off.prisma.match.create).not.toHaveBeenCalled();
  });

  it('needs a room with video on', async () => {
    await expect(
      start(arrange({ settings: { videoEnabled: false } })),
    ).rejects.toMatchObject(codeOf('AFLAM_NEEDS_VIDEO'));
    await expect(
      start(arrange({ flags: { video_rooms: false } })),
    ).rejects.toMatchObject(codeOf('AFLAM_NEEDS_VIDEO'));
  });

  it('needs two players who are here on each side', async () => {
    await expect(
      start(arrange({ members: ['u1', 'u2', 'u3'], teams: {} })),
    ).rejects.toMatchObject(codeOf('AFLAM_TEAMS'));
    await expect(
      start(arrange({ teams: { u1: 0, u2: 0, u3: 0, u4: 1 } })),
    ).rejects.toMatchObject(codeOf('AFLAM_TEAMS'));
    await expect(
      start(arrange({ connected: ['u1', 'u2', 'u3'] })),
    ).rejects.toMatchObject(codeOf('AFLAM_TEAMS'));
  });

  it('refuses options out of range and an unknown level', async () => {
    for (const opts of [
      { targetScore: 2 },
      { targetScore: 31 },
      { actSeconds: 10 },
      { difficulty: 'IMPOSSIBLE' },
    ])
      await expect(start(arrange(), opts)).rejects.toMatchObject(
        codeOf('BAD_REQUEST'),
      );
  });

  it('is a room match only', async () => {
    await expect(start(arrange(), { kind: 'SHOWDOWN' })).rejects.toMatchObject(
      codeOf('MODE_NOT_APPLICABLE'),
    );
  });

  it('a mode that plays a quiz still needs one', async () => {
    const k = makeEngine();
    await expect(
      k.engine.start('u1', 'room-1', { modeId: 'classic' }),
    ).rejects.toMatchObject(codeOf('BAD_REQUEST'));
  });

  it('creates a match with no quiz, keeps the sides chosen in the lobby and enters STARTING', async () => {
    const k = arrange();
    await expect(start(k)).resolves.toEqual({ matchId: 'm1' });
    const data = k.prisma.match.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      roomId: 'room-1',
      quizVersion: 0,
      kind: 'ROOM',
      difficulty: 'MEDIUM',
      itemOrder: [],
      status: 'RUNNING',
    });
    expect(data.quizId).toBeUndefined();
    expect(data.rules.aflam).toMatchObject({ enabled: true, targetScore: 10 });
    expect(data.players.create).toEqual([
      { userId: 'u1', team: 0 },
      { userId: 'u2', team: 0 },
      { userId: 'u3', team: 1 },
      { userId: 'u4', team: 1 },
    ]);
    const started = lastOf(k, 'match:started');
    expect(started).toMatchObject({
      quiz: null,
      mode: { slug: 'aflam' },
      hostUserId: 'u1',
      itemTimeMs: 120_000,
      aflam: { firstTeam: 0, targetScore: 10, scores: [0, 0] },
    });
    expect(started.teams).toEqual([
      { team: 0, score: 0, members: ['u1', 'u2'] },
      { team: 1, score: 0, members: ['u3', 'u4'] },
    ]);
    expect(await phaseOf(k)).toMatchObject({ phase: 'STARTING', itemIdx: -1 });
    expect(jobIds(k)).toContain('m1-1');
    expect(k.queue.add.mock.calls[0][3].delay).toBe(PHASE_MS.STARTING);
    expect(k.rooms.saveTeams).toHaveBeenCalledWith('room-1', SIDES);
    expect(k.rooms.setCurrentMatch).toHaveBeenCalledWith('room-1', 'm1');
    expect(k.rooms.setStatus).toHaveBeenCalledWith('room-1', 'IN_MATCH');
    expect(k.realtime.events('match:pending')).toHaveLength(4);
  });

  it('puts the players who chose no side on the smaller one, those who are here first', async () => {
    const k = arrange({
      members: ['u1', 'u2', 'u3', 'u4', 'u5'],
      connected: ['u1', 'u2', 'u4', 'u5'],
      teams: { u1: 0 },
    });
    await start(k);
    const players = await playersOf(k);
    expect(
      Object.fromEntries(FOUR.concat('u5').map((u) => [u, players[u].team])),
    ).toEqual({ u1: 0, u2: 1, u4: 0, u5: 1, u3: 0 });
    expect(players.u3.connected).toBe(false);
  });

  it('plays the target and the stage time of the call, else of the room, else of the mode', async () => {
    const fromRoom = arrange({
      settings: { nextTargetScore: 5, nextActSeconds: 60 },
    });
    await start(fromRoom);
    expect(lastOf(fromRoom, 'match:started').rules.aflam).toMatchObject({
      targetScore: 5,
      actSeconds: 60,
    });
    const fromCall = arrange({ settings: { nextTargetScore: 5 } });
    await start(fromCall, { targetScore: 3, actSeconds: 30, startingMs: 10 });
    expect(lastOf(fromCall, 'match:started').rules.aflam).toMatchObject({
      targetScore: 3,
      actSeconds: 30,
    });
    expect(fromCall.queue.add.mock.calls[0][3].delay).toBe(10);
  });

  it('draws titles of the level the host chose', async () => {
    const k = arrange();
    await start(k, { difficulty: 'HARD' });
    await tick(k);
    const { titles } = lastOf(k, 'match:aflam_suggestions', 'user:u3');
    for (const t of titles)
      expect(aflamTitles().byId(t.id)?.level).toBe('HARD');
  });
});

describe('Aflam: naming the title', () => {
  it('opens a turn for the first side and offers six titles to the other side only', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    expect(await phaseOf(k)).toMatchObject({ phase: 'AFLAM_PICK', itemIdx: 0 });
    expect(phase(k)).toMatchObject({
      phase: 'AFLAM_PICK',
      itemIdx: 0,
      aflam: {
        turnIdx: 0,
        team: 0,
        actorUserId: 'u1',
        pickingTeam: 1,
        scores: [0, 0],
        targetScore: 10,
      },
    });
    const offers = k.realtime.events('match:aflam_suggestions');
    expect(offers.map((e) => e.to).sort()).toEqual(['user:u3', 'user:u4']);
    const offer = offers[0].payload as any;
    expect(offer.titles).toHaveLength(6);
    expect(offer.reshufflesLeft).toBe(RESHUFFLE_LIMIT);
    expect(Object.keys(offer.titles[0]).sort()).toEqual([
      'id',
      'kind',
      'origin',
      'title',
    ]);
    const timer = k.queue.add.mock.calls.at(-1)!;
    expect(timer[3].delay).toBe(45_000);
  });

  it('a pick from the list puts the actor on stage, silent, and tells the title to those who may know it', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    const offered = lastOf(k, 'match:aflam_suggestions', 'user:u3').titles[0];
    await expect(pickFirst(k)).resolves.toEqual({ status: 'picked' });
    expect(await phaseOf(k)).toMatchObject({ phase: 'AFLAM_ACT', itemIdx: 0 });
    expect(phase(k).aflam).toMatchObject({
      turnIdx: 0,
      actorUserId: 'u1',
      prepMs: AFLAM_MS.PREP,
      hint: {
        kind: offered.kind,
        origin: offered.origin,
        words: offered.title.split(' ').length,
      },
    });
    expect(phase(k).endsAt - phase(k).startedAt).toBe(AFLAM_MS.PREP + 120_000);
    const secrets = k.realtime.events('match:aflam_secret');
    expect(secrets.map((e) => e.to).sort()).toEqual([
      'user:u1',
      'user:u3',
      'user:u4',
    ]);
    expect(secrets[0].payload).toMatchObject({
      turnIdx: 0,
      title: offered.title,
      pickedBy: 'u3',
      source: 'list',
    });
    expect(k.rooms.silence).toHaveBeenCalledWith(
      'room-1',
      'u1',
      (AFLAM_MS.PREP + 120_000) / 1000 + 8 + 30,
    );
    expect(await k.redis.client.smembers('room:room-1:aflam:used')).toEqual([
      offered.id,
    ]);
  });

  it('never sends the title to the room or to a guesser before the result', async () => {
    const k = arrange();
    const { title } = await toAct(k);
    await k.engine.aflam.guess('m1', 'u2', { turnIdx: 0, text: 'مش عارف' });
    const leaked = k.realtime.emitted.filter(
      (e) =>
        (e.to === 'room:room-1' || e.to === 'user:u2') &&
        JSON.stringify(e.payload).includes(title),
    );
    expect(leaked).toEqual([]);
    const seen = await k.engine.snapshot('m1', 'u2');
    expect(JSON.stringify(seen)).not.toContain(title);
  });

  it('hears only the other side, and only for a title on offer', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    const titleId = lastOf(k, 'match:aflam_suggestions', 'user:u3').titles[0]
      .id;
    await expect(
      k.engine.aflam.pick('m1', 'u2', { turnIdx: 0, titleId }),
    ).resolves.toEqual({ status: 'not_picker' });
    await expect(
      k.engine.aflam.pick('m1', 'stranger', { turnIdx: 0, titleId }),
    ).resolves.toEqual({ status: 'not_picker' });
    await expect(
      k.engine.aflam.pick('m1', 'u3', { turnIdx: 0, titleId: 'af999999' }),
    ).resolves.toEqual({ status: 'refused', reason: 'unknown_title' });
    await expect(
      k.engine.aflam.pick('m1', 'u3', { turnIdx: 1, titleId }),
    ).resolves.toEqual({ status: 'late' });
    expect((await phaseOf(k)).phase).toBe('AFLAM_PICK');
    await expect(
      k.engine.aflam.pick('m1', 'u4', { turnIdx: 0, titleId }),
    ).resolves.toEqual({ status: 'picked' });
    await expect(
      k.engine.aflam.pick('m1', 'u3', { turnIdx: 0, titleId }),
    ).resolves.toEqual({ status: 'late' });
  });

  it('keeps the first of two picks sent together', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    const [a, b] = lastOf(k, 'match:aflam_suggestions', 'user:u3').titles;
    const results = await Promise.all([
      k.engine.aflam.pick('m1', 'u3', { turnIdx: 0, titleId: a.id }),
      k.engine.aflam.pick('m1', 'u4', { turnIdx: 0, titleId: b.id }),
    ]);
    expect(results.filter((r) => r.status === 'picked')).toHaveLength(1);
    const secrets = k.realtime.events('match:aflam_secret');
    expect(new Set(secrets.map((e) => (e.payload as any).title)).size).toBe(1);
    expect(
      k.realtime
        .events('match:phase')
        .filter((e) => (e.payload as any).phase === 'AFLAM_ACT'),
    ).toHaveLength(1);
  });

  it('takes a typed title with what the picker says of it', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    await expect(
      k.engine.aflam.pick('m1', 'u3', {
        turnIdx: 0,
        title: '  حكاية   من الحارة ',
        kind: 'series',
        origin: 'arab',
      }),
    ).resolves.toEqual({ status: 'picked' });
    expect(lastOf(k, 'match:aflam_secret', 'user:u1')).toMatchObject({
      title: 'حكاية من الحارة',
      kind: 'series',
      origin: 'arab',
      pickedBy: 'u3',
      source: 'typed',
    });
    expect(phase(k).aflam.hint).toEqual({
      kind: 'series',
      origin: 'arab',
      words: 3,
    });
    expect(await k.redis.client.smembers('room:room-1:aflam:used')).toEqual([]);
  });

  it('a typed title is a film of unknown origin unless told, and one the list knows brings its spellings', async () => {
    const plain = arrange();
    await start(plain);
    await tick(plain);
    await plain.engine.aflam.pick('m1', 'u3', {
      turnIdx: 0,
      title: 'فيلم من خيالي',
      kind: 'opera',
      origin: 'mars',
    });
    expect(phase(plain).aflam.hint).toEqual({
      kind: 'film',
      origin: null,
      words: 3,
    });

    const known = arrange();
    const listed = aflamTitles().byId('af001')!;
    await start(known);
    await tick(known);
    await known.engine.aflam.pick('m1', 'u3', {
      turnIdx: 0,
      title: listed.title,
    });
    expect(lastOf(known, 'match:aflam_secret', 'user:u1')).toMatchObject({
      title: listed.title,
      kind: listed.kind,
      origin: listed.origin,
      source: 'typed',
    });
    expect(await known.redis.client.smembers('room:room-1:aflam:used')).toEqual(
      ['af001'],
    );
  });

  it('refuses a typed title that is too short, too long or against the content rules', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    const pick = (title: string) =>
      k.engine.aflam.pick('m1', 'u3', { turnIdx: 0, title });
    await expect(pick(' ا ')).resolves.toEqual({
      status: 'refused',
      reason: 'length',
    });
    await expect(pick('ف'.repeat(61))).resolves.toEqual({
      status: 'refused',
      reason: 'length',
    });
    await expect(pick('رحلة إلى إسرائيل')).resolves.toEqual({
      status: 'refused',
      reason: 'policy',
    });
    expect((await phaseOf(k)).phase).toBe('AFLAM_PICK');
  });

  it('offers other titles on request, three times a turn, to the other side only', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    const first = lastOf(k, 'match:aflam_suggestions', 'user:u3').titles.map(
      (t: any) => t.id,
    );
    const seen = new Set<string>(first);
    for (let n = 1; n <= RESHUFFLE_LIMIT; n++) {
      const res = (await k.engine.aflam.suggest('m1', 'u4', 0)) as any;
      expect(res.status).toBe('ok');
      expect(res.reshufflesLeft).toBe(RESHUFFLE_LIMIT - n);
      expect(res.titles).toHaveLength(6);
      for (const t of res.titles) {
        expect(seen.has(t.id)).toBe(false);
        seen.add(t.id);
      }
      expect(lastOf(k, 'match:aflam_suggestions', 'user:u3').titles).toEqual(
        res.titles,
      );
    }
    await expect(k.engine.aflam.suggest('m1', 'u3', 0)).resolves.toEqual({
      status: 'limit',
    });
    await expect(k.engine.aflam.suggest('m1', 'u1', 0)).resolves.toEqual({
      status: 'not_picker',
    });
    await expect(k.engine.aflam.suggest('m1', 'u3', 4)).resolves.toEqual({
      status: 'late',
    });
    // A title shuffled away can no longer be picked.
    await expect(
      k.engine.aflam.pick('m1', 'u3', { turnIdx: 0, titleId: first[0] }),
    ).resolves.toEqual({ status: 'refused', reason: 'unknown_title' });
  });

  it('names a title itself when nobody does in time', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    const offered = lastOf(k, 'match:aflam_suggestions', 'user:u3').titles;
    await tick(k);
    expect((await phaseOf(k)).phase).toBe('AFLAM_ACT');
    const secret = lastOf(k, 'match:aflam_secret', 'user:u1');
    expect(secret).toMatchObject({ pickedBy: null, source: 'auto' });
    expect(offered.map((t: any) => t.title)).toContain(secret.title);
  });

  it('sends a teammate on stage when the actor dropped before the title was named', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    expect(phase(k).aflam.actorUserId).toBe('u1');
    await k.state.updatePlayer('m1', 'u1', { connected: false });
    await pickFirst(k);
    expect(phase(k)).toMatchObject({
      phase: 'AFLAM_ACT',
      aflam: { actorUserId: 'u2' },
    });
    expect(k.rooms.silence.mock.calls[0][1]).toBe('u2');
    expect(lastOf(k, 'match:aflam_secret', 'user:u2')).toBeDefined();
    expect((await k.engine.snapshot('m1', 'u2')).aflam.myPart).toBe('actor');
  });

  it('gives the turn up when the whole side has dropped by the time the title is named', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    await k.state.updatePlayer('m1', 'u1', { connected: false });
    await k.state.updatePlayer('m1', 'u2', { connected: false });
    await pickFirst(k);
    expect(phase(k)).toMatchObject({
      phase: 'AFLAM_RESULT',
      aflam: { outcome: 'forfeit', actorUserId: null, scores: [0, 0] },
    });
    expect(k.rooms.silence).not.toHaveBeenCalled();
  });
});

describe('Aflam: on stage', () => {
  it('shows a wrong typed guess to the room and goes on', async () => {
    const k = arrange();
    await toAct(k);
    await expect(
      k.engine.aflam.guess('m1', 'u2', { turnIdx: 0, text: '  مش   ده ' }),
    ).resolves.toEqual({ status: 'wrong' });
    const shown = k.realtime.events('match:aflam_guessed');
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({
      to: 'room:room-1',
      payload: { matchId: 'm1', turnIdx: 0, userId: 'u2', text: 'مش ده' },
    });
    expect((await phaseOf(k)).phase).toBe('AFLAM_ACT');
  });

  it('a right typed guess ends the turn with a point for the side, on its actor', async () => {
    const k = arrange();
    const { title } = await toAct(k);
    await expect(
      k.engine.aflam.guess('m1', 'u2', { turnIdx: 0, text: title }),
    ).resolves.toEqual({ status: 'correct' });
    expect(phase(k)).toMatchObject({
      phase: 'AFLAM_RESULT',
      itemIdx: 0,
      aflam: {
        turnIdx: 0,
        team: 0,
        actorUserId: 'u1',
        pickingTeam: 1,
        scores: [1, 0],
        title,
        source: 'list',
        pickedBy: 'u3',
        outcome: 'guessed',
        guessedBy: 'u2',
      },
    });
    expect(phase(k).endsAt - phase(k).startedAt).toBe(8000);
    const players = await playersOf(k);
    expect(players.u1).toMatchObject({ score: 1, correct: 1, answered: 1 });
    expect(players.u2).toMatchObject({ score: 0, answered: 0 });
    expect(k.rooms.unsilence).toHaveBeenCalledWith('room-1', 'u1');
    expect(k.prisma.aflamTurn.upsert).toHaveBeenCalledTimes(1);
    expect(k.prisma.aflamTurn.upsert.mock.calls[0][0]).toMatchObject({
      where: { matchId_turnIdx: { matchId: 'm1', turnIdx: 0 } },
      create: {
        matchId: 'm1',
        turnIdx: 0,
        team: 0,
        actorId: 'u1',
        pickedById: 'u3',
        title,
        source: 'list',
        outcome: 'guessed',
        guessedById: 'u2',
      },
    });
    await expect(
      k.engine.aflam.guess('m1', 'u2', { turnIdx: 0, text: title }),
    ).resolves.toEqual({ status: 'late' });
  });

  it('forgives hamzas, tashkil and one slip of the finger', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    await k.engine.aflam.pick('m1', 'u3', {
      turnIdx: 0,
      title: 'إسماعيلية رايح جاي',
    });
    await expect(
      k.engine.aflam.guess('m1', 'u2', {
        turnIdx: 0,
        text: 'اسماعيليه رايح جاى',
      }),
    ).resolves.toEqual({ status: 'correct' });
  });

  it('takes the English name of a foreign film from the list', async () => {
    const foreign = aflamTitles().suggest({
      level: 'EASY',
      n: 600,
      rng: () => 0,
    });
    const film = foreign.find((t) => t.aliases?.length)!;
    const k = arrange();
    await start(k);
    await tick(k);
    await k.engine.aflam.pick('m1', 'u3', { turnIdx: 0, title: film.title });
    await expect(
      k.engine.aflam.guess('m1', 'u2', {
        turnIdx: 0,
        text: film.aliases![0].toUpperCase(),
      }),
    ).resolves.toEqual({ status: 'correct' });
  });

  it('takes a guess only from the actor’s teammates, in words the room may read', async () => {
    const k = arrange();
    const { title } = await toAct(k);
    const guess = (userId: string, text: string, turnIdx = 0) =>
      k.engine.aflam.guess('m1', userId, { turnIdx, text });
    for (const userId of ['u1', 'u3', 'stranger'])
      await expect(guess(userId, title)).resolves.toEqual({
        status: 'not_guesser',
      });
    await expect(guess('u2', '   ')).resolves.toEqual({
      status: 'refused',
      reason: 'length',
    });
    await expect(guess('u2', 'ن'.repeat(81))).resolves.toEqual({
      status: 'refused',
      reason: 'length',
    });
    await expect(guess('u2', 'فيلم عن إسرائيل')).resolves.toEqual({
      status: 'refused',
      reason: 'policy',
    });
    await expect(guess('u2', title, 3)).resolves.toEqual({ status: 'late' });
    expect(k.realtime.events('match:aflam_guessed')).toHaveLength(0);
    expect((await phaseOf(k)).phase).toBe('AFLAM_ACT');
  });

  it('the actor confirms a title said aloud, and may name who said it', async () => {
    const k = arrange();
    await toAct(k);
    await expect(
      k.engine.aflam.correct('m1', 'u2', { turnIdx: 0 }),
    ).resolves.toEqual({ status: 'not_actor' });
    await expect(
      k.engine.aflam.correct('m1', 'u1', { turnIdx: 0, userId: 'u2' }),
    ).resolves.toEqual({ status: 'ok' });
    expect(phase(k).aflam).toMatchObject({
      outcome: 'guessed',
      guessedBy: 'u2',
      scores: [1, 0],
    });
    await expect(
      k.engine.aflam.correct('m1', 'u1', { turnIdx: 0 }),
    ).resolves.toEqual({ status: 'late' });
    expect((await playersOf(k)).u1.score).toBe(1);
  });

  it('credits nobody when the actor names someone who was not guessing', async () => {
    for (const named of ['u3', 'u1', 'nobody', undefined]) {
      const k = arrange();
      await toAct(k);
      await k.engine.aflam.correct('m1', 'u1', { turnIdx: 0, userId: named });
      expect(phase(k).aflam).toMatchObject({
        outcome: 'guessed',
        guessedBy: null,
      });
    }
  });

  it('a pass and the end of the time are no point, and both count as a turn on stage', async () => {
    const passed = arrange();
    await toAct(passed);
    await expect(
      passed.engine.aflam.pass('m1', 'u2', { turnIdx: 0 }),
    ).resolves.toEqual({ status: 'not_actor' });
    await expect(
      passed.engine.aflam.pass('m1', 'u1', { turnIdx: 0 }),
    ).resolves.toEqual({ status: 'ok' });
    expect(phase(passed).aflam).toMatchObject({
      outcome: 'passed',
      scores: [0, 0],
    });
    expect((await playersOf(passed)).u1).toMatchObject({
      score: 0,
      answered: 1,
    });
    await expect(
      passed.engine.aflam.pass('m1', 'u1', { turnIdx: 0 }),
    ).resolves.toEqual({ status: 'late' });

    const timed = arrange();
    const { title } = await toAct(timed);
    await tick(timed);
    expect(phase(timed).aflam).toMatchObject({
      outcome: 'timeout',
      title,
      guessedBy: null,
      scores: [0, 0],
    });
    expect((await playersOf(timed)).u1).toMatchObject({
      score: 0,
      answered: 1,
    });
    expect(timed.rooms.unsilence).toHaveBeenCalledWith('room-1', 'u1');
  });

  it('scores once when a typed guess, the actor’s tap and the timer arrive together', async () => {
    const k = arrange();
    const { title } = await toAct(k);
    const { seq } = await phaseOf(k);
    const [guess, tap] = await Promise.all([
      k.engine.aflam.guess('m1', 'u2', { turnIdx: 0, text: title }),
      k.engine.aflam.correct('m1', 'u1', { turnIdx: 0 }),
      k.engine.advance('m1', seq!),
    ]);
    expect(
      [guess.status === 'correct', tap.status === 'ok'].filter(Boolean).length,
    ).toBeLessThanOrEqual(1);
    const results = k.realtime
      .events('match:phase')
      .filter((e) => (e.payload as any).phase === 'AFLAM_RESULT');
    expect(results).toHaveLength(1);
    const scored = (results[0].payload as any).aflam.outcome === 'guessed';
    expect((await playersOf(k)).u1).toMatchObject({
      score: scored ? 1 : 0,
      answered: 1,
    });
    expect(k.prisma.aflamTurn.upsert).toHaveBeenCalledTimes(1);
  });

  it('measures the time on stage from the end of the reading time', async () => {
    const k = arrange();
    await toAct(k);
    const startedAt = phase(k).startedAt as number;
    jest.spyOn(Date, 'now').mockReturnValue(startedAt + AFLAM_MS.PREP + 12_345);
    await k.engine.aflam.correct('m1', 'u1', { turnIdx: 0 });
    expect(phase(k).aflam.ms).toBe(12_345);
    expect(k.prisma.aflamTurn.upsert.mock.calls[0][0].create.ms).toBe(12_345);
  });

  it('gives the turn up when the actor stays away past the grace time', async () => {
    const k = arrange();
    await toAct(k);
    const { seq } = await phaseOf(k);
    await k.engine.onDisconnect('m1', 'u1');
    const job = k.queue.add.mock.calls.find((c) => c[1] === 'aflamcheck')!;
    expect(job[2]).toEqual({ matchId: 'm1', userId: 'u1', expectedSeq: seq });
    expect(job[3]).toMatchObject({
      delay: AFLAM_MS.ACTOR_GRACE,
      jobId: `m1-aflamcheck-${seq}`,
    });
    await k.queue.run('match-phase', { name: 'aflamcheck', data: job[2] });
    expect(phase(k).aflam).toMatchObject({
      outcome: 'forfeit',
      actorUserId: 'u1',
      scores: [0, 0],
    });
    expect((await playersOf(k)).u1.answered).toBe(0);
    expect(k.rooms.unsilence).toHaveBeenCalledWith('room-1', 'u1');
  });

  it('leaves the turn alone when the actor is back, or when someone else dropped', async () => {
    const k = arrange();
    await toAct(k);
    const { seq } = await phaseOf(k);
    await k.engine.onDisconnect('m1', 'u2');
    expect(k.queue.add.mock.calls.some((c) => c[1] === 'aflamcheck')).toBe(
      false,
    );
    await k.engine.onDisconnect('m1', 'u1');
    await k.engine.onReconnect('m1', 'u1');
    await k.engine.aflam.actorCheck({
      matchId: 'm1',
      userId: 'u1',
      expectedSeq: seq!,
    });
    expect((await phaseOf(k)).phase).toBe('AFLAM_ACT');
    // A check queued for a turn that is over does nothing either.
    await k.engine.onDisconnect('m1', 'u1');
    await k.engine.aflam.actorCheck({
      matchId: 'm1',
      userId: 'u1',
      expectedSeq: seq! - 1,
    });
    await k.engine.aflam.actorCheck({
      matchId: 'gone',
      userId: 'u1',
      expectedSeq: seq!,
    });
    expect((await phaseOf(k)).phase).toBe('AFLAM_ACT');
  });
});

describe('Aflam: the host corrects a result', () => {
  it('takes a point back while the result shows, and shows the result again', async () => {
    const k = arrange();
    const { title } = await toAct(k);
    await k.engine.aflam.correct('m1', 'u1', { turnIdx: 0, userId: 'u2' });
    const before = (await phaseOf(k)).seq!;
    await expect(
      k.engine.aflam.override('m1', 'u1', { turnIdx: 0, guessed: false }),
    ).resolves.toEqual({ status: 'ok', scores: [0, 0] });
    expect((await phaseOf(k)).seq).toBe(before + 1);
    expect(phase(k)).toMatchObject({
      phase: 'AFLAM_RESULT',
      aflam: {
        title,
        outcome: 'timeout',
        guessedBy: null,
        scores: [0, 0],
        corrected: true,
        overriddenBy: 'u1',
      },
    });
    expect((await playersOf(k)).u1).toMatchObject({
      score: 0,
      correct: 0,
      answered: 1,
    });
    expect(k.prisma.aflamTurn.upsert).toHaveBeenCalledTimes(2);
    expect(k.prisma.aflamTurn.upsert.mock.calls[1][0].update).toMatchObject({
      outcome: 'timeout',
      guessedById: null,
    });
    // The result's timer of before the correction is stale.
    await k.engine.advance('m1', before);
    expect((await phaseOf(k)).phase).toBe('AFLAM_RESULT');
  });

  it('gives a point the clock or a pass denied, keeping the time on stage', async () => {
    const k = arrange();
    await toAct(k);
    await tick(k);
    const ms = phase(k).aflam.ms;
    await expect(
      k.engine.aflam.override('m1', 'u1', { turnIdx: 0, guessed: true }),
    ).resolves.toEqual({ status: 'ok', scores: [1, 0] });
    expect(phase(k).aflam).toMatchObject({
      outcome: 'guessed',
      scores: [1, 0],
      corrected: true,
      ms,
    });
    expect((await playersOf(k)).u1).toMatchObject({ score: 1, answered: 1 });
    expect(k.rooms.unsilence).toHaveBeenCalledTimes(1);
    await expect(
      k.engine.aflam.override('m1', 'u1', { turnIdx: 0, guessed: true }),
    ).resolves.toEqual({ status: 'unchanged', scores: [1, 0] });
  });

  it('is the host’s alone, for a turn that was played and whose result still shows', async () => {
    const k = arrange();
    await toAct(k);
    await expect(
      k.engine.aflam.override('m1', 'u2', { turnIdx: 0, guessed: true }),
    ).rejects.toMatchObject(codeOf('NOT_HOST'));
    await expect(
      k.engine.aflam.override('m1', 'u1', { turnIdx: 0, guessed: true }),
    ).resolves.toEqual({ status: 'late', scores: [0, 0] });
    await tick(k);
    await expect(
      k.engine.aflam.override('m1', 'u1', {
        turnIdx: 0,
        guessed: 'yes' as never,
      }),
    ).rejects.toMatchObject(codeOf('BAD_REQUEST'));
    await expect(
      k.engine.aflam.override('gone', 'u1', { turnIdx: 0, guessed: true }),
    ).rejects.toMatchObject(codeOf('MATCH_NOT_FOUND'));

    const forfeit = arrange();
    await start(forfeit);
    await forfeit.state.updatePlayer('m1', 'u1', { connected: false });
    await forfeit.state.updatePlayer('m1', 'u2', { connected: false });
    await tick(forfeit);
    expect(phase(forfeit).aflam.outcome).toBe('forfeit');
    await expect(
      forfeit.engine.aflam.override('m1', 'u1', { turnIdx: 0, guessed: true }),
    ).rejects.toMatchObject(codeOf('BAD_REQUEST'));
  });

  it('applies one of two corrections sent together', async () => {
    const k = arrange();
    await toAct(k);
    await tick(k);
    const results = await Promise.all([
      k.engine.aflam.override('m1', 'u1', { turnIdx: 0, guessed: true }),
      k.engine.aflam.override('m1', 'u1', { turnIdx: 0, guessed: true }),
    ]);
    expect(results.filter((r) => r.status === 'ok')).toHaveLength(1);
    expect((await playersOf(k)).u1.score).toBe(1);
  });
});

describe('Aflam: turns and the win', () => {
  it('alternates the sides and sends every player on stage in turn', async () => {
    const k = arrange();
    await start(k);
    const seen: Array<[number, string]> = [];
    for (let n = 0; n < 6; n++) {
      const { actorUserId } = await playTurn(k, 'timeout');
      seen.push([phase(k).aflam.team, actorUserId]);
    }
    expect(seen).toEqual([
      [0, 'u1'],
      [1, 'u3'],
      [0, 'u2'],
      [1, 'u4'],
      [0, 'u1'],
      [1, 'u3'],
    ]);
    expect(phase(k)).toMatchObject({ itemIdx: 5, roundIdx: 2 });
  });

  it('passes over a player who is away, and gives a turn up when the side is', async () => {
    const k = arrange();
    await start(k);
    await k.state.updatePlayer('m1', 'u1', { connected: false });
    expect((await playTurn(k, 'timeout')).actorUserId).toBe('u2');
    await k.state.updatePlayer('m1', 'u3', { connected: false });
    await k.state.updatePlayer('m1', 'u4', { connected: false });
    await tick(k);
    expect(phase(k)).toMatchObject({
      phase: 'AFLAM_RESULT',
      itemIdx: 1,
      aflam: {
        turnIdx: 1,
        team: 1,
        actorUserId: null,
        outcome: 'forfeit',
        title: null,
        source: null,
        ms: 0,
      },
    });
    expect(
      k.prisma.aflamTurn.upsert.mock.calls.at(-1)![0].create,
    ).toMatchObject({
      turnIdx: 1,
      actorId: null,
      title: null,
      outcome: 'forfeit',
    });
    // The side that is here plays on, with a title the server names.
    await tick(k);
    expect(phase(k)).toMatchObject({
      phase: 'AFLAM_PICK',
      aflam: { turnIdx: 2, team: 0, actorUserId: 'u2' },
    });
    await tick(k);
    expect(phase(k).phase).toBe('AFLAM_ACT');
    expect(lastOf(k, 'match:aflam_secret', 'user:u2').source).toBe('auto');
  });

  it('does not offer a title the room has played', async () => {
    const k = arrange();
    await start(k);
    const played: string[] = [];
    for (let n = 0; n < 4; n++) {
      await tick(k);
      const picker = phase(k).aflam.pickingTeam === 0 ? 'u1' : 'u3';
      const { titles } = lastOf(k, 'match:aflam_suggestions', `user:${picker}`);
      for (const t of titles) expect(played).not.toContain(t.title);
      await pickFirst(k);
      played.push(titles[0].title);
      await tick(k);
    }
    expect(new Set(played).size).toBe(4);
  });

  it('ends when a side holds the target after both have had as many turns', async () => {
    const k = arrange();
    await start(k, { targetScore: 3 });
    // 1-0, 1-0, 2-0, 2-0, 3-0: the other side still has its fifth turn to play.
    for (const how of ['guessed', 'timeout', 'guessed', 'timeout', 'guessed'])
      await playTurn(k, how as 'guessed');
    expect(phase(k).aflam.scores).toEqual([3, 0]);
    await tick(k);
    expect(phase(k)).toMatchObject({
      phase: 'AFLAM_PICK',
      aflam: { turnIdx: 5, team: 1 },
    });
    await pickFirst(k);
    await tick(k);
    await tick(k);
    expect((await phaseOf(k)).phase).toBe('PODIUM');
    expect(lastOf(k, 'match:podium').aflam).toMatchObject({
      winnerTeam: 0,
      scores: [3, 0],
    });
  });

  it('plays one more turn each while the sides are level on the target', async () => {
    const k = arrange();
    await start(k, { targetScore: 3 });
    for (let n = 0; n < 6; n++) await playTurn(k, 'guessed');
    expect(phase(k).aflam.scores).toEqual([3, 3]);
    await playTurn(k, 'timeout');
    await playTurn(k, 'guessed');
    expect(phase(k).aflam.scores).toEqual([3, 4]);
    await tick(k);
    expect((await phaseOf(k)).phase).toBe('PODIUM');
    expect(lastOf(k, 'match:podium').aflam.winnerTeam).toBe(1);
  });

  it('the podium ranks by side, pays XP, closes the match and runs the finish hooks', async () => {
    const k = arrange();
    const hook = jest.fn().mockResolvedValue(undefined);
    k.engine.onFinish(hook);
    await start(k, { targetScore: 3 });
    for (const how of [
      'guessed',
      'timeout',
      'guessed',
      'guessed',
      'guessed',
      'passed',
    ])
      await playTurn(k, how as 'guessed');
    await tick(k);
    const podium = lastOf(k, 'match:podium');
    expect(
      podium.standings.map((s: any) => [s.userId, s.rank, s.score]),
    ).toEqual([
      ['u1', 1, 2],
      ['u2', 1, 1],
      ['u4', 2, 1],
      ['u3', 2, 0],
    ]);
    expect(podium.teams).toEqual([
      { team: 0, score: 3, members: ['u1', 'u2'] },
      { team: 1, score: 1, members: ['u3', 'u4'] },
    ]);
    expect(podium.xp).toEqual({ u1: 60, u2: 55, u4: 25, u3: 20 });
    expect(podium.recapPending).toBe(false);
    expect(podium.aflam.turns).toHaveLength(6);
    expect(podium.aflam.turns[0]).toMatchObject({
      turnIdx: 0,
      team: 0,
      actorUserId: 'u1',
      outcome: 'guessed',
      source: 'list',
    });
    expect(podium.awards.map((a: any) => a.key)).toContain('best_actor');
    expect(k.prisma.matchPlayer.updateMany).toHaveBeenCalledWith({
      where: { matchId: 'm1', userId: 'u1' },
      data: { team: 0, finalScore: 2, finalRank: 1, xpAwarded: 60 },
    });
    expect(k.prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u3' },
      data: { xp: { increment: 20 } },
    });
    expect(k.prisma.match.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { status: 'FINISHED', endedAt: expect.any(Date) },
    });
    expect(k.prisma.quiz.update).not.toHaveBeenCalled();
    expect(k.rooms.setCurrentMatch).toHaveBeenLastCalledWith('room-1', null);
    expect(k.rooms.setStatus).toHaveBeenLastCalledWith('room-1', 'OPEN');
    expect(hook).toHaveBeenCalledWith('m1', [
      { userId: 'u1', score: 2, rank: 1, xp: 60 },
      { userId: 'u2', score: 1, rank: 1, xp: 55 },
      { userId: 'u4', score: 1, rank: 2, xp: 25 },
      { userId: 'u3', score: 0, rank: 2, xp: 20 },
    ]);
    // No rematch and no recap are queued for a match without a quiz.
    expect(k.queue.add.mock.calls.map((c) => c[1])).not.toEqual(
      expect.arrayContaining(['rematch', 'recap']),
    );
    await tick(k);
    expect((await phaseOf(k)).phase).toBe('ENDED');
    expect((await k.engine.snapshot('m1', 'u3')).aflam.winnerTeam).toBe(0);
  });

  it('stops by itself after six turns in a row that nobody touched', async () => {
    const k = arrange();
    await start(k);
    await playTurn(k, 'passed');
    for (let n = 0; n < IDLE_TURNS_LIMIT - 1; n++)
      await playTurn(k, 'untouched');
    await tick(k);
    expect((await phaseOf(k)).phase).toBe('AFLAM_PICK');
    await tick(k);
    await tick(k);
    await tick(k);
    expect((await phaseOf(k)).phase).toBe('ABORTED');
    expect(k.prisma.match.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { status: 'ABORTED', endedAt: expect.any(Date) },
    });
    expect(k.rooms.setStatus).toHaveBeenLastCalledWith('room-1', 'OPEN');
  });

  it('refreshes the match keys and the room’s pointer at every turn', async () => {
    const k = arrange();
    await start(k);
    k.redis.client.expire.mockClear();
    k.rooms.setCurrentMatch.mockClear();
    await tick(k);
    const touched = k.redis.client.expire.mock.calls.map((c) => c[0]);
    for (const key of [
      'match:m1',
      'match:m1:ctx',
      'match:m1:players',
      'match:m1:seq',
      'match:m1:aflam',
    ])
      expect(touched).toContain(key);
    expect(k.rooms.setCurrentMatch).toHaveBeenCalledWith('room-1', 'm1');
  });
});

describe('Aflam: pauses, the microphone and late players', () => {
  it('gives the microphone back when the match pauses or is ended', async () => {
    const paused = arrange();
    await toAct(paused);
    paused.rooms.silencedIn.mockResolvedValue('u1');
    for (const u of FOUR) await paused.engine.onDisconnect('m1', u);
    expect((await phaseOf(paused)).phase).toBe('PAUSED');
    expect(paused.rooms.unsilence).toHaveBeenCalledWith('room-1', 'u1');

    const ended = arrange();
    await toAct(ended);
    ended.rooms.silencedIn.mockResolvedValue('u1');
    await ended.engine.end('m1', 'u1');
    expect((await phaseOf(ended)).phase).toBe('ABORTED');
    expect(ended.rooms.unsilence).toHaveBeenCalledWith('room-1', 'u1');
  });

  it('plays an interrupted turn again from the naming of a title', async () => {
    const k = arrange();
    const first = await toAct(k);
    for (const u of FOUR) await k.engine.onDisconnect('m1', u);
    await k.engine.onReconnect('m1', 'u2');
    // A countdown first: the others are a moment behind.
    expect(phase(k)).toMatchObject({
      phase: 'STARTING',
      itemIdx: 0,
      aflam: { resumed: true, scores: [0, 0], targetScore: 10 },
    });
    expect(phase(k).endsAt - phase(k).startedAt).toBe(AFLAM_MS.RESUME);
    for (const u of ['u1', 'u3', 'u4']) await k.engine.onReconnect('m1', u);
    expect((await phaseOf(k)).phase).toBe('STARTING');
    await tick(k);
    expect(phase(k)).toMatchObject({
      phase: 'AFLAM_PICK',
      itemIdx: 0,
      aflam: { turnIdx: 0, team: 0, actorUserId: 'u1' },
    });
    // The title the room saw is not offered again, and the turn takes a new pick.
    const offer = lastOf(k, 'match:aflam_suggestions', 'user:u3');
    expect(offer.reshufflesLeft).toBe(RESHUFFLE_LIMIT);
    expect(offer.titles.map((t: any) => t.title)).not.toContain(first.title);
    await expect(pickFirst(k)).resolves.toEqual({ status: 'picked' });
    expect(lastOf(k, 'match:aflam_secret', 'user:u1').title).not.toBe(
      first.title,
    );
    expect((await playersOf(k)).u1.answered).toBe(0);
  });

  it('goes on to the next turn when the pause came while a result showed', async () => {
    const k = arrange();
    await start(k);
    await playTurn(k, 'guessed');
    for (const u of FOUR) await k.engine.onDisconnect('m1', u);
    for (const u of FOUR) await k.engine.onReconnect('m1', u);
    expect(phase(k)).toMatchObject({
      phase: 'STARTING',
      aflam: { resumed: true, scores: [1, 0] },
    });
    await tick(k);
    expect(phase(k)).toMatchObject({
      phase: 'AFLAM_PICK',
      aflam: { turnIdx: 1, team: 1, scores: [1, 0] },
    });
  });

  it('goes to the podium when the pause came on the result that decided the match', async () => {
    const k = arrange();
    await start(k, { targetScore: 3 });
    for (const how of [
      'guessed',
      'timeout',
      'guessed',
      'timeout',
      'guessed',
      'timeout',
    ])
      await playTurn(k, how as 'guessed');
    for (const u of FOUR) await k.engine.onDisconnect('m1', u);
    await k.engine.onReconnect('m1', 'u4');
    await tick(k);
    expect((await phaseOf(k)).phase).toBe('PODIUM');
    expect(lastOf(k, 'match:podium').aflam.winnerTeam).toBe(0);
  });

  it('starts the first turn when the pause came before it', async () => {
    const k = arrange();
    await start(k);
    for (const u of FOUR) await k.engine.onDisconnect('m1', u);
    for (const u of FOUR) await k.engine.onReconnect('m1', u);
    await tick(k);
    expect(phase(k)).toMatchObject({
      phase: 'AFLAM_PICK',
      aflam: { turnIdx: 0 },
    });
  });

  it('seats a player who comes late on the smaller side, at the end of the order', async () => {
    const k = arrange({
      members: [...FOUR, 'u5'],
      teams: { ...SIDES, u5: 0 },
    });
    await start(k);
    k.prisma.user.findUnique.mockResolvedValue({
      name: 'Late',
      avatarUrl: null,
    });
    await k.engine.addParticipant('m1', 'u6', true);
    expect((await playersOf(k)).u6).toMatchObject({ role: 'PLAYER', team: 1 });
    expect(lastOf(k, 'match:player_joined')).toMatchObject({
      userId: 'u6',
      team: 1,
    });
    expect(k.prisma.matchPlayer.upsert.mock.calls[0][0].create).toMatchObject({
      userId: 'u6',
      team: 1,
    });
    await k.engine.addParticipant('m1', 'u7', false);
    expect((await playersOf(k)).u7).toMatchObject({
      role: 'SPECTATOR',
      team: null,
    });
    await k.engine.setRole('m1', 'u7', 'PLAYER');
    expect((await playersOf(k)).u7).toMatchObject({ role: 'PLAYER', team: 0 });
    expect(lastOf(k, 'match:role_changed')).toMatchObject({
      userId: 'u7',
      role: 'PLAYER',
      team: 0,
    });
    // They act after everyone who was seated at the start.
    const order: string[] = [];
    for (let n = 0; n < 7; n++)
      order.push((await playTurn(k, 'timeout')).actorUserId);
    expect(order).toEqual(['u1', 'u3', 'u2', 'u4', 'u5', 'u6', 'u7']);
  });
});

describe('Aflam: the snapshot', () => {
  it('before the first turn it carries the sides and no turn', async () => {
    const k = arrange();
    await start(k);
    const snap = await k.engine.snapshot('m1', 'u3');
    expect(snap).toMatchObject({
      matchId: 'm1',
      phase: 'STARTING',
      quizId: null,
      item: null,
      itemTimeMs: 120_000,
      aflam: {
        firstTeam: 0,
        targetScore: 10,
        scores: [0, 0],
        winnerTeam: null,
        myTeam: 1,
        myPart: null,
        turn: null,
        secret: null,
        suggestions: null,
        result: null,
        turns: [],
      },
    });
    expect(snap.teams).toEqual([
      { team: 0, score: 0, members: ['u1', 'u2'] },
      { team: 1, score: 0, members: ['u3', 'u4'] },
    ]);
    expect(snap.players.find((p) => p.userId === 'u3')).toMatchObject({
      team: 1,
      role: 'PLAYER',
      lives: null,
    });
  });

  it('shows the titles on offer to the other side alone', async () => {
    const k = arrange();
    await start(k);
    await tick(k);
    const picker = (await k.engine.snapshot('m1', 'u4')).aflam;
    expect(picker).toMatchObject({
      myPart: 'picker',
      turn: { turnIdx: 0, team: 0, actorUserId: 'u1', pickingTeam: 1 },
    });
    expect(picker.suggestions?.titles).toHaveLength(6);
    expect(picker.suggestions?.reshufflesLeft).toBe(RESHUFFLE_LIMIT);
    for (const userId of ['u1', 'u2', undefined])
      expect((await k.engine.snapshot('m1', userId)).aflam.suggestions).toBe(
        null,
      );
  });

  it('shows the title on stage to the side that named it and to the actor', async () => {
    const k = arrange();
    const { title } = await toAct(k);
    const parts: Record<string, string> = {};
    for (const userId of FOUR) {
      const { aflam } = await k.engine.snapshot('m1', userId);
      parts[userId] = aflam.myPart!;
      expect(aflam.prepMs).toBe(AFLAM_MS.PREP);
      expect(aflam.hint).toMatchObject({ kind: expect.any(String) });
      expect(aflam.secret?.title ?? null).toBe(userId === 'u2' ? null : title);
    }
    expect(parts).toEqual({
      u1: 'actor',
      u2: 'guesser',
      u3: 'picker',
      u4: 'picker',
    });
    const watcher = (await k.engine.snapshot('m1', 'someone')).aflam;
    expect(watcher).toMatchObject({
      myPart: 'watcher',
      myTeam: null,
      secret: null,
    });
    expect((await k.engine.snapshot('m1')).aflam.secret).toBe(null);
  });

  it('shows the result to everyone, and the finished turns after it', async () => {
    const k = arrange();
    const { title } = await toAct(k);
    await k.engine.aflam.correct('m1', 'u1', { turnIdx: 0, userId: 'u2' });
    const { aflam, standings } = await k.engine.snapshot('m1', 'u2');
    expect(aflam).toMatchObject({
      scores: [1, 0],
      secret: null,
      hint: null,
      result: { title, outcome: 'guessed', guessedBy: 'u2', source: 'list' },
    });
    expect(aflam.turns).toEqual([
      expect.objectContaining({ turnIdx: 0, title, outcome: 'guessed' }),
    ]);
    expect(standings[0]).toMatchObject({ userId: 'u1', rank: 1, score: 1 });
    expect(standings.at(-1)).toMatchObject({ rank: 2 });
  });

  it('leaves the hint out when the mode plays without hints', async () => {
    const k = arrange();
    k.modes.mode.rules = {
      ...AFLAM_RULES,
      aflam: { enabled: true, hints: false },
    };
    await toAct(k);
    expect(phase(k).aflam.hint).toBe(null);
    expect((await k.engine.snapshot('m1', 'u2')).aflam.hint).toBe(null);
  });
});

describe('Aflam: actions on another match', () => {
  it('answers MATCH_NOT_FOUND for a match that is not Aflam', async () => {
    const k = makeEngine();
    for (const call of [
      () => k.engine.aflam.suggest('nope', 'u1', 0),
      () => k.engine.aflam.pick('nope', 'u1', { turnIdx: 0, titleId: 'af001' }),
      () => k.engine.aflam.guess('nope', 'u1', { turnIdx: 0, text: 'x' }),
      () => k.engine.aflam.correct('nope', 'u1', { turnIdx: 0 }),
      () => k.engine.aflam.pass('nope', 'u1', { turnIdx: 0 }),
    ])
      await expect(call()).rejects.toMatchObject(codeOf('MATCH_NOT_FOUND'));
  });
});
