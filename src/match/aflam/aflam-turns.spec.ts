import { quranIndex } from '../../content-policy/quran-corpus';
import type { AflamTurnSummary } from './aflam.types';
import {
  ActorCandidate,
  AflamSeat,
  GUESS_MAX_LENGTH,
  IDLE_TURNS_LIMIT,
  aflamAwards,
  aflamStandings,
  aflamTeams,
  aflamXp,
  assignTeams,
  cleanText,
  guessProblem,
  hintOf,
  isAflamKind,
  isAflamOrigin,
  isAflamTeam,
  isIdleRun,
  judgeGuess,
  leaderOf,
  membersOf,
  nextActor,
  opponentOf,
  partIn,
  rankOf,
  scoresOf,
  smallerTeam,
  teamOfTurn,
  teamSizes,
  teamsCanPlay,
  titleProblem,
  winnerOf,
} from './aflam-turns';

const seat = (
  userId: string,
  team: number | null,
  patch: Partial<ActorCandidate> = {},
): ActorCandidate => ({
  userId,
  role: 'PLAYER',
  team,
  connected: true,
  answered: 0,
  ...patch,
});

describe('teams', () => {
  it('knows a side from anything else', () => {
    expect([0, 1].every(isAflamTeam)).toBe(true);
    for (const v of [2, -1, '0', null, undefined, true])
      expect(isAflamTeam(v)).toBe(false);
  });

  it('keeps the sides players chose and fills the smaller team in seat order', () => {
    expect(assignTeams(['a', 'b', 'c', 'd'], {})).toEqual({
      a: 0,
      b: 1,
      c: 0,
      d: 1,
    });
    expect(assignTeams(['a', 'b', 'c', 'd'], { a: 1, b: 1 })).toEqual({
      a: 1,
      b: 1,
      c: 0,
      d: 0,
    });
    expect(assignTeams(['a', 'b', 'c', 'd', 'e'], { c: 0, e: 0 })).toEqual({
      c: 0,
      e: 0,
      a: 1,
      b: 1,
      d: 0,
    });
  });

  it('ignores a side that is not a side, and players who left', () => {
    expect(assignTeams(['a', 'b'], { a: 7, b: '1', gone: 1 })).toEqual({
      a: 0,
      b: 1,
    });
  });

  it('counts sides, names the smaller one and says when both can play', () => {
    const teams = assignTeams(['a', 'b', 'c'], { a: 0, b: 0, c: 0 });
    expect(teamSizes(teams)).toEqual([3, 0]);
    expect(smallerTeam(teams)).toBe(1);
    expect(smallerTeam({})).toBe(0);
    expect(teamsCanPlay(teams)).toBe(false);
    expect(teamsCanPlay(assignTeams(['a', 'b', 'c'], {}))).toBe(false);
    expect(teamsCanPlay(assignTeams(['a', 'b', 'c', 'd'], {}))).toBe(true);
  });

  it('alternates the sides from the one that starts', () => {
    expect([0, 1, 2, 3].map((t) => teamOfTurn(t, 0))).toEqual([0, 1, 0, 1]);
    expect([0, 1, 2, 3].map((t) => teamOfTurn(t, 1))).toEqual([1, 0, 1, 0]);
    expect(opponentOf(0)).toBe(1);
    expect(opponentOf(1)).toBe(0);
  });
});

describe('nextActor', () => {
  const order = ['a', 'b', 'c', 'd'];

  it('takes the first seat of the side when nobody has acted', () => {
    const players = [seat('d', 1), seat('c', 0), seat('b', 1), seat('a', 0)];
    expect(nextActor(order, players, 0)).toBe('a');
    expect(nextActor(order, players, 1)).toBe('b');
  });

  it('rotates: the teammate who has acted least goes next', () => {
    const players = [
      seat('a', 0, { answered: 1 }),
      seat('c', 0),
      seat('b', 1, { answered: 2 }),
      seat('d', 1, { answered: 1 }),
    ];
    expect(nextActor(order, players, 0)).toBe('c');
    expect(nextActor(order, players, 1)).toBe('d');
  });

  it('passes over a player who dropped, a spectator and the other side', () => {
    const players = [
      seat('a', 0, { connected: false }),
      seat('c', 0, { role: 'SPECTATOR' }),
      seat('e', 0, { answered: 3 }),
      seat('b', 1),
    ];
    expect(nextActor(order, players, 0)).toBe('e');
  });

  it('seats a player the order does not know after the others', () => {
    const players = [seat('late', 0), seat('c', 0)];
    expect(nextActor(order, players, 0)).toBe('c');
  });

  it('is null when nobody of the side is connected', () => {
    expect(nextActor(order, [seat('a', 0, { connected: false })], 0)).toBe(
      null,
    );
    expect(nextActor(order, [], 1)).toBe(null);
  });
});

describe('scores and the win rule', () => {
  it('adds the actors points per side and leaves spectators out', () => {
    expect(
      scoresOf([
        { role: 'PLAYER', team: 0, score: 2 },
        { role: 'PLAYER', team: 0, score: 1 },
        { role: 'PLAYER', team: 1, score: 4 },
        { role: 'SPECTATOR', team: 1, score: 9 },
        { role: 'PLAYER', team: null, score: 9 },
      ]),
    ).toEqual([3, 4]);
  });

  it('has no winner before a side holds the target', () => {
    expect(winnerOf([2, 1], 6, 3)).toBe(null);
    expect(winnerOf([0, 0], 0, 3)).toBe(null);
  });

  it('waits for the other side to have its turn', () => {
    expect(winnerOf([3, 2], 5, 3)).toBe(null);
    expect(winnerOf([3, 2], 6, 3)).toBe(0);
    expect(winnerOf([2, 3], 6, 3)).toBe(1);
  });

  it('plays on while the sides are level at or past the target', () => {
    expect(winnerOf([3, 3], 6, 3)).toBe(null);
    expect(winnerOf([4, 3], 7, 3)).toBe(null);
    expect(winnerOf([4, 4], 8, 3)).toBe(null);
    expect(winnerOf([4, 5], 10, 3)).toBe(1);
  });

  it('ranks the winning side first', () => {
    expect(rankOf(0, 0)).toBe(1);
    expect(rankOf(1, 0)).toBe(2);
    expect(rankOf(null, 0)).toBe(2);
    expect(rankOf(1, null)).toBe(1);
  });
});

describe('titles and guesses', () => {
  const index = quranIndex();

  it('cleans what a player typed', () => {
    expect(cleanText('  اللمبي \n  ٨   جيجا ')).toBe('اللمبي ٨ جيجا');
    expect(cleanText(undefined)).toBe('');
    expect(cleanText(42)).toBe('');
  });

  it('tells guessers the kind, the origin and the number of words', () => {
    expect(
      hintOf({
        title: 'صعيدي في الجامعة الأمريكية',
        kind: 'film',
        origin: 'arab',
      }),
    ).toEqual({ kind: 'film', origin: 'arab', words: 4 });
    expect(hintOf({ title: ' Titanic ', kind: 'film', origin: null })).toEqual({
      kind: 'film',
      origin: null,
      words: 1,
    });
  });

  it('accepts a guess whatever its hamzas, taa marbuta, tashkil or article', () => {
    const title = { title: 'الإرهاب والكباب' };
    for (const guess of [
      'الإرهاب والكباب',
      'الارهاب والكباب',
      'ارهاب والكباب',
      'الإِرهاب  والكباب!',
    ])
      expect(judgeGuess(guess, title)).toBe(true);
    expect(judgeGuess('مدرسه المشاغبين', { title: 'مدرسة المشاغبين' })).toBe(
      true,
    );
  });

  it('forgives one typo in a long enough guess and no more', () => {
    const title = { title: 'الناظر صلاح الدين' };
    expect(judgeGuess('الناظر صلاح الدبن', title)).toBe(true);
    expect(judgeGuess('الناظر صلاح', title)).toBe(false);
    expect(judgeGuess('', title)).toBe(false);
    expect(judgeGuess('كده', { title: 'كدة' })).toBe(true);
    expect(judgeGuess('كدا', { title: 'كدة' })).toBe(false);
  });

  it('accepts an alias, such as the English name of a foreign film', () => {
    const title = { title: 'العراب', aliases: ['The Godfather'] };
    expect(judgeGuess('godfather', title)).toBe(true);
    expect(judgeGuess('the godfather', title)).toBe(true);
    expect(judgeGuess('الأب الروحي', title)).toBe(false);
  });

  it('refuses a typed title that is too short, too long or against the content rules', () => {
    expect(titleProblem('الكيف', index)).toBe(null);
    expect(titleProblem('ا', index)).toBe('length');
    expect(titleProblem('ك'.repeat(61), index)).toBe('length');
    expect(titleProblem('رحلة إلى إسرائيل', index)).toBe('policy');
  });

  it('refuses an empty, an endless or a forbidden guess', () => {
    expect(guessProblem('اللمبي', index)).toBe(null);
    expect(guessProblem('', index)).toBe('length');
    expect(guessProblem('ك'.repeat(GUESS_MAX_LENGTH + 1), index)).toBe(
      'length',
    );
    expect(guessProblem('إسرائيل', index)).toBe('policy');
  });
});

describe('xp and awards', () => {
  it('pays for playing, for winning and per title got across, up to the cap', () => {
    expect(aflamXp({ won: false, titles: 0 })).toBe(20);
    expect(aflamXp({ won: true, titles: 0 })).toBe(50);
    expect(aflamXp({ won: true, titles: 3 })).toBe(65);
    expect(aflamXp({ won: false, titles: -2 })).toBe(20);
    expect(aflamXp({ won: true, titles: 40 })).toBe(100);
  });

  const players = [
    { userId: 'a', name: 'Amal', score: 2 },
    { userId: 'b', name: 'Badr', score: 3 },
    { userId: 'c', name: 'Caro', score: 0 },
  ];
  const turn = (patch: Partial<AflamTurnSummary>): AflamTurnSummary => ({
    turnIdx: 0,
    team: 0,
    actorUserId: 'a',
    title: 'الكيف',
    source: 'list',
    outcome: 'guessed',
    guessedBy: null,
    ms: 60_000,
    ...patch,
  });

  it('names the best actor, the quickest scene and the sharpest eye', () => {
    expect(
      aflamAwards(players, [
        turn({ actorUserId: 'a', ms: 40_000, guessedBy: 'c' }),
        turn({ actorUserId: 'b', ms: 9_000, guessedBy: 'c' }),
        turn({ actorUserId: 'b', ms: 5_000, outcome: 'timeout' }),
        turn({ actorUserId: 'a', ms: 70_000, guessedBy: 'b' }),
      ]),
    ).toEqual([
      { key: 'best_actor', userId: 'b', name: 'Badr', value: 3 },
      { key: 'quick_scene', userId: 'b', name: 'Badr', value: 9_000 },
      { key: 'sharp_eye', userId: 'c', name: 'Caro', value: 2 },
    ]);
  });

  it('gives nothing when nothing was guessed', () => {
    expect(
      aflamAwards(
        players.map((p) => ({ ...p, score: 0 })),
        [
          turn({ outcome: 'passed' }),
          turn({ outcome: 'forfeit', actorUserId: null }),
        ],
      ),
    ).toEqual([]);
  });

  it('names a quick scene without a namer, and a player it does not know', () => {
    expect(
      aflamAwards([], [turn({ actorUserId: 'ghost', guessedBy: null })]),
    ).toEqual([
      { key: 'quick_scene', userId: 'ghost', name: '', value: 60_000 },
    ]);
  });
});

describe('parts, standings and idle games', () => {
  const who = (
    userId: string,
    team: number | null,
    role: 'PLAYER' | 'SPECTATOR' = 'PLAYER',
  ) => ({ userId, team, role });
  const turn = { team: 0 as const, actorUserId: 'a' };

  it('knows a kind and an origin from anything else', () => {
    expect(['film', 'play', 'series'].every(isAflamKind)).toBe(true);
    expect([undefined, 'opera', 0].some(isAflamKind)).toBe(false);
    expect(['arab', 'foreign'].every(isAflamOrigin)).toBe(true);
    expect([null, 'mars'].some(isAflamOrigin)).toBe(false);
  });

  it('says what each member does in a turn', () => {
    expect(partIn(who('a', 0), turn)).toBe('actor');
    expect(partIn(who('b', 0), turn)).toBe('guesser');
    expect(partIn(who('c', 1), turn)).toBe('picker');
    expect(partIn(who('s', 1, 'SPECTATOR'), turn)).toBe('watcher');
    expect(partIn(who('n', null), turn)).toBe('watcher');
    // A demoted actor only watches.
    expect(partIn(who('a', 0, 'SPECTATOR'), turn)).toBe('watcher');
    expect(partIn(who('b', 0), { team: 0, actorUserId: null })).toBe('guesser');
  });

  it('lists the players of a side', () => {
    const all = [
      who('a', 0),
      who('b', 1),
      who('c', 0),
      who('s', 0, 'SPECTATOR'),
      who('n', null),
    ];
    expect(membersOf(all, 0)).toEqual(['a', 'c']);
    expect(membersOf(all, 1)).toEqual(['b']);
  });

  const seatOf = (
    userId: string,
    team: number | null,
    score: number,
    role: 'PLAYER' | 'SPECTATOR' = 'PLAYER',
  ): AflamSeat => ({
    userId,
    name: userId,
    avatarUrl: null,
    role,
    team,
    score,
    streak: 0,
    eliminated: false,
    isBot: false,
  });
  const seats = [
    seatOf('a', 0, 1),
    seatOf('b', 1, 2),
    seatOf('c', 0, 0),
    seatOf('d', 1, 1),
    seatOf('s', null, 0, 'SPECTATOR'),
  ];

  it('names the side ahead, or none when level', () => {
    expect(leaderOf([2, 1])).toBe(0);
    expect(leaderOf([1, 4])).toBe(1);
    expect(leaderOf([3, 3])).toBe(null);
  });

  it('lists both sides in their own order with their points', () => {
    expect(aflamTeams(seats)).toEqual([
      { team: 0, score: 1, members: ['a', 'c'] },
      { team: 1, score: 3, members: ['b', 'd'] },
    ]);
    expect(aflamTeams([])).toEqual([
      { team: 0, score: 0, members: [] },
      { team: 1, score: 0, members: [] },
    ]);
  });

  it('ranks players by side: the winner, or the side ahead while playing', () => {
    const rows = (winner: 0 | 1 | null, from = seats) =>
      aflamStandings(from, winner).map((s) => [s.userId, s.rank, s.score]);
    expect(rows(null)).toEqual([
      ['b', 1, 2],
      ['d', 1, 1],
      ['a', 2, 1],
      ['c', 2, 0],
    ]);
    // The winner leads the list even when the rule gave it fewer points on screen.
    expect(rows(0)).toEqual([
      ['a', 1, 1],
      ['c', 1, 0],
      ['b', 2, 2],
      ['d', 2, 1],
    ]);
    const level = seats.map((s) => ({ ...s, score: 1 }));
    expect(rows(null, level).map((r) => r[1])).toEqual([1, 1, 1, 1]);
    expect(aflamStandings(seats, null)[0]).not.toHaveProperty('role');
  });

  const idle = { source: 'auto', outcome: 'timeout' } as const;

  it('calls a run of untouched turns idle, and nothing shorter', () => {
    const run = (n: number) => Array.from({ length: n }, () => idle);
    expect(isIdleRun(run(IDLE_TURNS_LIMIT - 1))).toBe(false);
    expect(isIdleRun(run(IDLE_TURNS_LIMIT))).toBe(true);
    expect(isIdleRun(run(2), 2)).toBe(true);
    expect(
      isIdleRun([...run(3), { source: null, outcome: 'forfeit' }, ...run(2)]),
    ).toBe(true);
  });

  it('does not call a turn idle that anyone touched', () => {
    const touched = [
      { source: 'list', outcome: 'timeout' },
      { source: 'typed', outcome: 'timeout' },
      { source: 'auto', outcome: 'passed' },
      { source: 'auto', outcome: 'guessed' },
    ] as const;
    for (const t of touched)
      expect(isIdleRun([idle, idle, t, idle, idle, idle])).toBe(false);
    // Only the last turns count.
    expect(isIdleRun([touched[0], idle, idle], 2)).toBe(true);
  });
});
