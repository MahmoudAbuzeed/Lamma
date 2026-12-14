import { quranIndex } from '../../content-policy/quran-corpus';
import {
  TEAM_NAME_MAX,
  bySeat,
  captainOf,
  cleanTeamName,
  compareTeams,
  isTeamSide,
  nextCaptain,
  pickTeamAnswer,
  rankOfTeam,
  shuffleSides,
  sidesCanPlay,
  suggestionKey,
  teamAwards,
  teamInfo,
  teamNameProblem,
  teamStandings,
  teamTable,
  winnerOf,
  type CaptainCandidate,
  type TeamSeat,
} from './team-play';
import type { TeamState } from './team-play.types';

const state = (team: 0 | 1, patch: Partial<TeamState> = {}): TeamState => ({
  team,
  name: null,
  captainId: null,
  score: 0,
  streak: 0,
  bestStreak: 0,
  correct: 0,
  answered: 0,
  ms: 0,
  ...patch,
});

const seat = (
  userId: string,
  team: number | null,
  patch: Partial<TeamSeat> = {},
): TeamSeat => ({
  userId,
  name: `name-${userId}`,
  avatarUrl: null,
  role: 'PLAYER',
  team,
  streak: 0,
  eliminated: false,
  isBot: false,
  ...patch,
});

const candidate = (
  userId: string,
  team: number | null,
  patch: Partial<CaptainCandidate> = {},
): CaptainCandidate => ({
  userId,
  role: 'PLAYER',
  team,
  connected: true,
  lockedOut: false,
  ...patch,
});

describe('sides', () => {
  it('knows a side from anything else', () => {
    expect([0, 1].map(isTeamSide)).toEqual([true, true]);
    expect([2, -1, '0', null, undefined, 0.5].map(isTeamSide)).toEqual(
      Array(6).fill(false),
    );
  });

  it('can play when each side has somebody', () => {
    expect(sidesCanPlay({ a: 0, b: 1 })).toBe(true);
    expect(sidesCanPlay({ a: 0, b: 0 })).toBe(false);
    expect(sidesCanPlay({})).toBe(false);
  });

  it('deals every player a side, level or one apart, and draws who gets the odd one', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const low = shuffleSides(ids, () => 0);
    const high = shuffleSides(ids, () => 0.999);
    for (const dealt of [low, high]) {
      expect(Object.keys(dealt).sort()).toEqual(ids);
      const zero = Object.values(dealt).filter((t) => t === 0).length;
      expect(Math.abs(zero - (ids.length - zero))).toBe(1);
    }
    const size = (d: Record<string, number>, t: number) =>
      Object.values(d).filter((x) => x === t).length;
    expect(size(low, 0)).toBe(3);
    expect(size(high, 1)).toBe(3);
    expect(shuffleSides([], () => 0)).toEqual({});
    const even = shuffleSides(['a', 'b', 'c', 'd']);
    expect(size(even, 0)).toBe(2);
  });

  it('shuffles the order it deals in', () => {
    const ids = ['a', 'b', 'c', 'd'];
    // rng 0 swaps each seat with the first, so the deal is not the seat order.
    expect(shuffleSides(ids, () => 0)).not.toEqual({ a: 0, b: 1, c: 0, d: 1 });
  });
});

describe('captain', () => {
  const order = ['a', 'b', 'c', 'd'];
  const teams = { a: 0, b: 0, c: 1, d: 1 } as const;

  it('is the first member of a side unless the side chose another', () => {
    expect(captainOf(order, teams, 0)).toBe('a');
    expect(captainOf(order, teams, 1)).toBe('c');
    expect(captainOf(order, teams, 0, 'b')).toBe('b');
    // A choice who moved to the other side, or left, is no choice.
    expect(captainOf(order, teams, 0, 'c')).toBe('a');
    expect(captainOf(order, teams, 0, 'gone')).toBe('a');
    expect(captainOf(order, {}, 0)).toBe(null);
  });

  it('prefers a member who is here, and still names one when nobody is', () => {
    expect(captainOf(order, teams, 0, null, new Set(['b']))).toBe('b');
    expect(captainOf(order, teams, 0, 'a', new Set(['b']))).toBe('b');
    expect(captainOf(order, teams, 0, 'b', new Set(['a', 'b']))).toBe('b');
    expect(captainOf(order, teams, 0, 'b', new Set())).toBe('b');
  });

  it('describes both sides for the lobby', () => {
    expect(
      teamInfo(order, teams, { names: ['النسور', ''], captains: [null, 'd'] }),
    ).toEqual([
      { team: 0, name: 'النسور', color: 'red', captainId: 'a' },
      { team: 1, name: null, color: 'blue', captainId: 'd' },
    ]);
    expect(teamInfo([], {}, {})).toEqual([
      { team: 0, name: null, color: 'red', captainId: null },
      { team: 1, name: null, color: 'blue', captainId: null },
    ]);
  });

  it('passes to the next teammate in seat order who can still answer', () => {
    const players = [
      candidate('a', 0),
      candidate('b', 0, { connected: false }),
      candidate('e', 0, { lockedOut: true }),
      candidate('f', 0, { role: 'SPECTATOR' }),
      candidate('late', 0),
      candidate('g', 0),
      candidate('c', 1),
    ];
    const seats = ['a', 'b', 'e', 'f', 'g'];
    // `late` has no seat yet, so it comes after everyone who has one.
    expect(nextCaptain(seats, players, 0, 'a')).toBe('g');
    expect(nextCaptain(seats, players, 0, 'g')).toBe('a');
    expect(nextCaptain(seats, players, 1, 'c')).toBe(null);
    expect(
      nextCaptain(
        seats,
        players.filter((p) => p.userId !== 'g'),
        0,
        'a',
      ),
    ).toBe('late');
  });
});

describe('the answer a silent team is held to', () => {
  const s = (payload: unknown, ms: number) => ({ payload, ms });

  it('groups equal proposals: typed text as the matcher folds it, the rest as sent', () => {
    expect(suggestionKey({ text: 'القاهره' })).toBe(
      suggestionKey({ text: ' القاهرة ' }),
    );
    expect(suggestionKey({ text: 'Cairo' })).not.toBe(
      suggestionKey({ text: 'Giza' }),
    );
    expect(suggestionKey({ optionId: 'o1' })).toBe(
      suggestionKey({ optionId: 'o1' }),
    );
    expect(suggestionKey({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(
      suggestionKey({ a: [2, { c: 2, d: 1 }], b: 1 }),
    );
    expect(suggestionKey({ order: ['a', 'b'] })).not.toBe(
      suggestionKey({ order: ['b', 'a'] }),
    );
    expect(suggestionKey(null)).toBe(suggestionKey(undefined));
    expect(suggestionKey({ a: undefined })).toBe('{"a":null}');
  });

  it('is what most members proposed, sent by whoever proposed it first', () => {
    const pick = pickTeamAnswer(
      {
        a: s({ optionId: 'x' }, 900),
        b: s({ optionId: 'y' }, 4000),
        c: s({ optionId: 'y' }, 2000),
      },
      'a',
    );
    expect(pick).toEqual({
      userId: 'c',
      payload: { optionId: 'y' },
      ms: 2000,
      votes: 2,
    });
  });

  it('goes with the captain when answers are level, and in their name', () => {
    const level = {
      a: s({ optionId: 'x' }, 5000),
      b: s({ optionId: 'y' }, 1000),
    };
    expect(pickTeamAnswer(level, 'a')).toMatchObject({ userId: 'a', votes: 1 });
    expect(pickTeamAnswer(level, 'b')).toMatchObject({ userId: 'b' });
    // The captain is in the larger group: the answer goes out in their name.
    expect(
      pickTeamAnswer(
        {
          a: s({ optionId: 'y' }, 5000),
          b: s({ optionId: 'y' }, 1000),
          c: s({ optionId: 'x' }, 10),
        },
        'a',
      ),
    ).toMatchObject({ userId: 'a', ms: 5000, votes: 2 });
  });

  it('goes with the earliest when answers are level and the captain proposed none', () => {
    const level = {
      b: s({ optionId: 'y' }, 3000),
      c: s({ optionId: 'x' }, 1000),
      d: s({ optionId: 'z' }, 2000),
    };
    expect(pickTeamAnswer(level, 'a')).toMatchObject({ userId: 'c' });
    expect(pickTeamAnswer(level, null)).toMatchObject({ userId: 'c' });
  });

  it('is nothing when nobody proposed', () => {
    expect(pickTeamAnswer({}, 'a')).toBe(null);
  });
});

describe('the team table', () => {
  it('ranks on points, then best streak, then right answers, then speed', () => {
    const base = { score: 100, bestStreak: 2, correct: 3, ms: 9000 };
    const a = state(0, base);
    expect(compareTeams(a, state(1, { ...base, score: 90 }))).toBeLessThan(0);
    expect(
      compareTeams(a, state(1, { ...base, bestStreak: 3 })),
    ).toBeGreaterThan(0);
    expect(compareTeams(a, state(1, { ...base, correct: 2 }))).toBeLessThan(0);
    expect(compareTeams(a, state(1, { ...base, ms: 8000 }))).toBeGreaterThan(0);
    expect(compareTeams(a, state(1, base))).toBe(0);
  });

  it('gives 1 and 2, or 1 to both when nothing separates them', () => {
    const ahead = [state(0, { score: 10 }), state(1, { score: 30 })];
    expect(rankOfTeam(0, ahead)).toBe(2);
    expect(rankOfTeam(1, ahead)).toBe(1);
    expect(winnerOf(ahead)).toBe(1);
    const level = [state(0, { score: 10 }), state(1, { score: 10 })];
    expect([rankOfTeam(0, level), rankOfTeam(1, level)]).toEqual([1, 1]);
    expect(winnerOf(level)).toBe(null);
    expect(rankOfTeam(0, [])).toBe(1);
    expect(rankOfTeam(0, [state(1)])).toBe(2);
    expect(winnerOf([])).toBe(null);
  });

  it('seats players in the order they sat down, the unseated last', () => {
    const ids = (list: Array<{ userId: string }>) => list.map((p) => p.userId);
    const players = ['late', 'c', 'a', 'b'].map((userId) => ({ userId }));
    expect(ids(bySeat(['a', 'b', 'c'], players))).toEqual([
      'a',
      'b',
      'c',
      'late',
    ]);
    expect(ids(bySeat([], players))).toEqual(['late', 'c', 'a', 'b']);
    // The list handed in is left as it was.
    expect(ids(players)).toEqual(['late', 'c', 'a', 'b']);
  });

  it('lists both sides in their own order with their players', () => {
    const players = [
      seat('a', 0),
      seat('b', 1),
      seat('c', 0),
      seat('s', 0, { role: 'SPECTATOR' }),
      seat('n', null),
    ];
    const table = teamTable(
      [
        state(1, { name: 'الصقور', captainId: 'b', score: 300, streak: 2 }),
        state(0, { captainId: 'a', score: 100 }),
      ],
      players,
    );
    expect(table).toEqual([
      {
        team: 0,
        name: null,
        color: 'red',
        captainId: 'a',
        score: 100,
        rank: 2,
        streak: 0,
        members: ['a', 'c'],
      },
      {
        team: 1,
        name: 'الصقور',
        color: 'blue',
        captainId: 'b',
        score: 300,
        rank: 1,
        streak: 2,
        members: ['b'],
      },
    ]);
    expect(teamTable([], players).map((t) => [t.score, t.rank])).toEqual([
      [0, 1],
      [0, 1],
    ]);
  });

  it('gives each member the points, rank and streak of the team', () => {
    const players = [
      seat('a', 0, { streak: 9 }),
      seat('b', 1, { isBot: true }),
      seat('c', 0, { eliminated: true }),
      seat('s', 1, { role: 'SPECTATOR' }),
      seat('n', null),
    ];
    const table = teamTable(
      [state(0, { score: 100, streak: 1 }), state(1, { score: 300 })],
      players,
    );
    const standings = teamStandings(players, table);
    expect(
      standings.map((x) => [x.userId, x.score, x.rank, x.team, x.streak]),
    ).toEqual([
      ['b', 300, 1, 1, 0],
      ['a', 100, 2, 0, 1],
      ['c', 100, 2, 0, 1],
      ['n', 0, 2, null, 0],
    ]);
    expect(standings[0]).toMatchObject({
      name: 'name-b',
      avatarUrl: null,
      isBot: true,
      eliminated: false,
    });
    expect(standings[2].eliminated).toBe(true);
  });

  it('keeps level teams in side order', () => {
    const players = [seat('b', 1), seat('a', 0)];
    const table = teamTable([state(0), state(1)], players);
    expect(teamStandings(players, table).map((x) => x.userId)).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('team names', () => {
  it('are stored with one space between words', () => {
    expect(cleanTeamName('  النسور   الذهبية ')).toBe('النسور الذهبية');
    expect(cleanTeamName(null)).toBe('');
    expect(cleanTeamName(7)).toBe('');
  });

  it('are refused when empty, too long or against the content rules', () => {
    const index = quranIndex();
    expect(teamNameProblem('النسور', index)).toBe(null);
    expect(teamNameProblem('Night Owls', index)).toBe(null);
    expect(teamNameProblem('', index)).toBe('length');
    expect(teamNameProblem('x'.repeat(TEAM_NAME_MAX), index)).toBe(null);
    expect(teamNameProblem('x'.repeat(TEAM_NAME_MAX + 1), index)).toBe(
      'length',
    );
    expect(teamNameProblem('إسرائيل', index)).toBe('policy');
  });
});

describe('awards', () => {
  const players = [
    { userId: 'a', name: 'A', team: 0 },
    { userId: 'b', name: 'B', team: 0 },
    { userId: 'c', name: 'C', team: 1 },
    { userId: 'n', name: 'N', team: null },
  ];
  const sug = (userId: string, isCorrect: boolean) => ({ userId, isCorrect });

  it('names who proposed the most right answers, who was right unheard, and the most accurate', () => {
    const awards = teamAwards(players, [
      {
        suggestions: [sug('a', true), sug('b', false), sug('c', true)],
        answers: { 0: true, 1: true },
      },
      {
        suggestions: [sug('a', true), sug('b', true), sug('c', false)],
        answers: { 0: false, 1: false },
      },
      {
        suggestions: [sug('a', false), sug('b', true), sug('c', true)],
        // Team 1 gave no answer at all: a right proposal there went unheard.
        answers: { 0: true },
      },
      {
        suggestions: [sug('b', true), sug('gone', true)],
        answers: { 0: true },
      },
    ]);
    expect(awards).toEqual([
      { key: 'team_brain', userId: 'b', name: 'B', value: 3 },
      { key: 'unheard', userId: 'a', name: 'A', value: 1 },
      { key: 'sharpshooter', userId: 'b', name: 'B', value: 75 },
    ]);
  });

  it('names level players in seat order', () => {
    const both = [sug('b', true), sug('a', true)];
    const awards = teamAwards(
      players,
      [1, 2, 3].map(() => ({ suggestions: both, answers: { 0: false } })),
    );
    expect(awards.map((a) => [a.key, a.userId])).toEqual([
      ['team_brain', 'a'],
      ['unheard', 'a'],
      ['sharpshooter', 'a'],
    ]);
  });

  it('gives none below their bars', () => {
    expect(
      teamAwards(players, [
        { suggestions: [sug('a', true)], answers: { 0: true } },
        { suggestions: [sug('a', false), sug('n', true)], answers: {} },
      ]),
    ).toEqual([]);
    expect(teamAwards(players, [])).toEqual([]);
  });
});
