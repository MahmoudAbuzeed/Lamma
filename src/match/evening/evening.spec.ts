import { addPlaces, pickGames, placesOf, type EveningPlayer } from './evening';

const p = (userId: string, score: number): EveningPlayer => ({
  userId,
  name: userId.toUpperCase(),
  avatarUrl: null,
  score,
});

describe('the night of four games', () => {
  describe('places', () => {
    it('pays 5, 3, 2 and then 1, whatever the scores were', () => {
      expect(
        placesOf([p('a', 10), p('b', 4000), p('c', 90), p('d', 7), p('e', 1)]),
      ).toEqual([
        { userId: 'b', score: 4000, place: 1, points: 5 },
        { userId: 'c', score: 90, place: 2, points: 3 },
        { userId: 'a', score: 10, place: 3, points: 2 },
        { userId: 'd', score: 7, place: 4, points: 1 },
        { userId: 'e', score: 1, place: 5, points: 1 },
      ]);
    });

    it('gives players level on score the same place, and skips the next', () => {
      const places = placesOf([p('a', 5), p('b', 5), p('c', 2)]);
      expect(places.map((x) => [x.userId, x.place, x.points])).toEqual([
        ['a', 1, 5],
        ['b', 1, 5],
        ['c', 3, 2],
      ]);
    });

    it('pays nothing for nothing, a first place included', () => {
      expect(placesOf([p('a', 0), p('b', 0)]).map((x) => x.points)).toEqual([
        0, 0,
      ]);
      expect(placesOf([])).toEqual([]);
    });
  });

  describe('table', () => {
    it('adds game after game and ranks on points, then on games won', () => {
      const one = [p('a', 9), p('b', 5), p('c', 1)];
      let table = addPlaces([], one, placesOf(one));
      expect(table.map((r) => [r.userId, r.points, r.wins, r.place])).toEqual([
        ['a', 5, 1, 1],
        ['b', 3, 0, 2],
        ['c', 2, 0, 3],
      ]);
      const two = [p('a', 0), p('b', 3), p('c', 8)];
      table = addPlaces(table, two, placesOf(two));
      // c: 2 + 5 with a game won; b: 3 + 3; a: 5 + 0.
      expect(table.map((r) => [r.userId, r.points, r.place])).toEqual([
        ['c', 7, 1],
        ['b', 6, 2],
        ['a', 5, 3],
      ]);
    });

    it('parts players level on points by games won, or shares the place', () => {
      const row = (userId: string, points: number, wins: number) => ({
        userId,
        name: userId,
        avatarUrl: null,
        points,
        wins,
        place: 0,
      });
      const table = addPlaces(
        [row('a', 6, 0), row('b', 6, 1), row('c', 6, 1)],
        [],
        [],
      );
      expect(table.map((r) => [r.userId, r.place])).toEqual([
        ['b', 1],
        ['c', 1],
        ['a', 3],
      ]);
    });

    it('keeps who left and adds who came late', () => {
      const one = [p('a', 9), p('b', 5)];
      const two = [p('b', 2), p('z', 3)];
      const table = addPlaces(
        addPlaces([], one, placesOf(one)),
        two,
        placesOf(two),
      );
      expect(table.map((r) => [r.userId, r.points])).toEqual([
        ['b', 6],
        ['a', 5],
        ['z', 5],
      ]);
    });
  });

  describe('the games', () => {
    const all = [
      'where-is-it',
      'hidden-picture',
      'quick-eye',
      'spot-the-difference',
      'memory-pairs',
      'draw-and-guess',
    ] as const;

    it('are four different ones, and drawing never opens the night', () => {
      let seed = 7;
      const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let i = 0; i < 200; i++) {
        const games = pickGames([...all], rng);
        expect(new Set(games).size).toBe(4);
        expect(games[0]).not.toBe('draw-and-guess');
      }
    });

    it('come round again when fewer are on', () => {
      expect(pickGames(['quick-eye', 'memory-pairs'], () => 0.5)).toEqual([
        'quick-eye',
        'memory-pairs',
        'quick-eye',
        'memory-pairs',
      ]);
      expect(pickGames([], Math.random)).toEqual([]);
    });
  });
});
