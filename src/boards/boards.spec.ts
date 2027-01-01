import { existsSync } from 'fs';
import { resolve } from 'path';
import { checkContent } from '../content-policy/content-policy';
import { quranIndex } from '../content-policy/quran-corpus';
import { repoRoot } from '../common/utils/repo-root';
import { BOARD_TARGETS } from '../mode/mode-rules';
import {
  DIFFERENCES,
  DIFF_SOLO_MS,
  diffAttribution,
  diffPhotos,
  diffPoints,
  hitSpot,
  pickPhotos,
  type DiffPhoto,
} from './differences';
import {
  allTaken,
  canOpen,
  dealMemory,
  faceOf,
  memoryPairs,
  memoryPoints,
  openCard,
  tableView,
} from './memory';
import {
  CARD_SIZE,
  DECK_SIZE,
  EYE_FREEZE_MS,
  EYE_SOLO_DEALS,
  dealEye,
  dealEyeRun,
  eyeDeck,
  eyeSymbols,
  scoreEyeRun,
} from './quick-eye';

/** A repeatable generator. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

const hits = (text: string) => {
  const res = checkContent({ title: text }, quranIndex());
  return [...res.blocked, ...res.review];
};

describe('Quick Eye', () => {
  const deck = eyeDeck();

  it('any two cards of the deck share exactly one picture', () => {
    expect(deck).toHaveLength(DECK_SIZE);
    for (const card of deck) expect(new Set(card).size).toBe(CARD_SIZE);
    for (let a = 0; a < deck.length; a++)
      for (let b = a + 1; b < deck.length; b++)
        expect(deck[a].filter((s) => deck[b].includes(s))).toHaveLength(1);
  });

  it('has a picture for every place in the deck, each with a name', () => {
    const symbols = eyeSymbols();
    expect(symbols).toHaveLength(DECK_SIZE);
    expect(new Set(symbols.map((s) => s.art)).size).toBe(DECK_SIZE);
    for (const s of symbols) expect(s.name).toBeTruthy();
  });

  it('deals two cards that share what it says, never the same twice running', () => {
    const rng = seeded(7);
    let last: string | undefined;
    for (let i = 0; i < 400; i++) {
      const d = dealEye(rng, last);
      const both = d.cards[0].filter((s) => d.cards[1].includes(s));
      expect(both).toEqual([d.shared]);
      expect(d.shared).not.toBe(last);
      last = d.shared;
    }
  });

  describe('a minute alone', () => {
    const deals = dealEyeRun(seeded(3));
    const right = (i: number, at: number) => ({ symbol: deals[i].shared, at });
    const wrong = (i: number, at: number) => ({
      symbol: deals[i].cards[0].find((s) => s !== deals[i].shared)!,
      at,
    });

    it('is dealt more than anyone can finish', () => {
      expect(deals).toHaveLength(EYE_SOLO_DEALS);
    });

    it('counts the right taps in order', () => {
      const taps = [right(0, 900), right(1, 1800), right(2, 2600)];
      expect(scoreEyeRun(deals, taps)).toEqual({ score: 3, misses: 0 });
    });

    it('a wrong tap freezes: what is tapped meanwhile does not count', () => {
      const taps = [
        wrong(0, 1000),
        right(0, 1000 + EYE_FREEZE_MS - 100),
        right(0, 1000 + EYE_FREEZE_MS + 100),
      ];
      expect(scoreEyeRun(deals, taps)).toEqual({ score: 1, misses: 1 });
    });

    it('drops taps after the minute, out of order, and faster than a person', () => {
      expect(scoreEyeRun(deals, [right(0, 61_000)]).score).toBe(0);
      expect(scoreEyeRun(deals, [right(0, 5000), right(1, 4000)]).score).toBe(
        1,
      );
      const bot = deals.map((_, i) => right(i, 300 + i * 20));
      expect(scoreEyeRun(deals, bot).score).toBeLessThan(10);
    });
  });
});

describe('Memory', () => {
  const pairs = memoryPairs();

  it('has pairs to spare, each picture and riddle once, all of them clean', () => {
    expect(pairs.length).toBeGreaterThanOrEqual(
      BOARD_TARGETS['memory-pairs'].LONG * 4,
    );
    for (const key of ['id', 'art', 'clue'] as const)
      expect(new Set(pairs.map((p) => p[key])).size).toBe(pairs.length);
    for (const p of pairs) {
      expect(p.clue.length).toBeLessThanOrEqual(40);
      // The riddle does not say its answer.
      expect(p.clue.split(' ')).not.toContain(p.name);
      expect(hits(p.clue)).toEqual([]);
    }
  });

  it('deals each pair as a picture and a riddle', () => {
    const t = dealMemory(8, seeded(5));
    expect(t.cards).toHaveLength(16);
    const byPair = new Map<string, string[]>();
    for (const c of t.cards)
      byPair.set(c.pair, [...(byPair.get(c.pair) ?? []), c.kind].sort());
    expect([...byPair.values()]).toEqual(
      Array.from({ length: 8 }, () => ['clue', 'picture']),
    );
  });

  it('shows nothing of a closed card', () => {
    const t = dealMemory(8, seeded(5));
    expect(tableView(t).cards.every((c) => c.face === null)).toBe(true);
    const one = openCard(t, 4, 'u1').table;
    expect(tableView(one).cards.flatMap((c, i) => (c.face ? [i] : []))).toEqual(
      [4],
    );
    expect(tableView(one).cards[4].face).toEqual(faceOf(t.cards[4]));
  });

  it('two of a pair stay open for who found them; two that are not close', () => {
    const t = dealMemory(2, seeded(9));
    const mate = t.cards.findIndex((c, i) => i && c.pair === t.cards[0].pair);
    const other = t.cards.findIndex((c) => c.pair !== t.cards[0].pair);
    const first = openCard(t, 0, 'u1');
    expect(first.pair).toBeNull();
    expect(canOpen(first.table, 0)).toBe(false);
    const hit = openCard(first.table, mate, 'u1');
    expect(hit.pair).toBe(true);
    expect(hit.table.taken).toEqual({ [t.cards[0].pair]: 'u1' });
    expect(canOpen({ ...hit.table, open: [] }, mate)).toBe(false);
    expect(allTaken(hit.table)).toBe(false);
    const miss = openCard(first.table, other, 'u1');
    expect(miss.pair).toBe(false);
    expect(miss.table.taken).toEqual({});
  });

  it('refuses a card that is not on the table', () => {
    const t = dealMemory(2, seeded(9));
    for (const c of [-1, 4, 1.5, '1', undefined, null])
      expect(canOpen(t, c)).toBe(false);
  });

  it('a table cleared alone is worth more in fewer turns and less time', () => {
    expect(memoryPoints(8, 8, 30_000)).toBe(940);
    expect(memoryPoints(8, 14, 30_000)).toBeLessThan(940);
    expect(memoryPoints(8, 60, 600_000)).toBe(100);
  });
});

describe('Spot the difference', () => {
  const photo = {
    width: 1200,
    height: 800,
    spots: [
      { x: 0.2, y: 0.2, r: 0.03 },
      { x: 0.3, y: 0.2, r: 0.03 },
      { x: 0.8, y: 0.9, r: 0.1 },
    ],
  };

  it('a tap finds the change under it, the nearest of two', () => {
    expect(hitSpot(photo, { x: 0.2, y: 0.21 })).toBe(0);
    expect(hitSpot(photo, { x: 0.26, y: 0.2 })).toBe(1);
    expect(hitSpot(photo, { x: 0.5, y: 0.5 })).toBeNull();
  });

  it('measures by the width, so a tall distance is not stretched', () => {
    // 0.1 of the height is 0.067 of the width: on the edge of a small change's reach.
    expect(hitSpot(photo, { x: 0.2, y: 0.3 })).toBe(0);
    expect(hitSpot(photo, { x: 0.2, y: 0.32 })).toBeNull();
  });

  it('a match gets the photos fewest of its players have met, easy to hard', () => {
    const photos = Array.from({ length: 9 }, (_, i) => ({
      id: `p${i}`,
      level: (3 - (i % 3)) as 1 | 2 | 3,
    })) as DiffPhoto[];
    const seen = new Map(photos.slice(0, 6).map((p) => [p.id, 2]));
    const picked = pickPhotos(3, seen, seeded(1), photos);
    expect(picked.map((p) => p.id).sort()).toEqual(['p6', 'p7', 'p8']);
    expect(picked.map((p) => p.level)).toEqual([1, 2, 3]);
  });

  it('points: each change, then the seconds left once all are found', () => {
    expect(diffPoints(3, 10_000)).toBe(300);
    expect(diffPoints(DIFFERENCES, 40_000)).toBe(500 + 250);
    expect(diffPoints(DIFFERENCES, DIFF_SOLO_MS)).toBe(500);
  });

  describe('the photos that ship', () => {
    const photos = [...diffPhotos(), ...diffPhotos('market')];
    const root = repoRoot(__dirname);

    it('are enough for the longest game', () => {
      expect(photos.length).toBeGreaterThanOrEqual(
        BOARD_TARGETS['spot-the-difference'].LONG * 2,
      );
      expect(new Set(photos.map((p) => p.id)).size).toBe(photos.length);
      for (const level of [1, 2, 3])
        expect(photos.some((p) => p.level === level)).toBe(true);
    });

    it.each(photos.map((p) => [p.id, p] as const))(
      '%s has five changes, far enough apart to tell one tap from another',
      (_, p) => {
        expect(p.spots).toHaveLength(DIFFERENCES);
        p.spots.forEach((s, i) => {
          expect(s.x).toBeGreaterThan(0);
          expect(s.x).toBeLessThan(1);
          expect(s.y).toBeGreaterThan(0);
          expect(s.y).toBeLessThan(1);
          // A tap in the middle of a change finds that change.
          expect(hitSpot(p, s)).toBe(i);
        });
      },
    );

    it.each(photos.map((p) => [p.id, p] as const))(
      '%s may be edited, says so, and is in git',
      (_, p) => {
        expect(p.license).toMatch(/^(CC0|Public domain|CC BY [234]\.0)$/);
        if (p.license.startsWith('CC BY')) expect(p.author).toBeTruthy();
        expect(diffAttribution(p)).toMatch(/edited$/);
        expect(p.source).toMatch(/^https:\/\/commons\.wikimedia\.org\//);
        for (const id of [p.media.a, p.media.b])
          for (const r of ['800', 'thumb'] as const) {
            expect(
              existsSync(resolve(root, 'content/media', id, `${r}.webp`)),
            ).toBe(true);
            expect(p.bytes[id][r]).toBeGreaterThan(0);
          }
      },
    );
  });
});
