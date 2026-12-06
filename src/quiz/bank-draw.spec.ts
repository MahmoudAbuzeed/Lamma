import {
  asSeenMap,
  BANK_MAX_VIEWS,
  BANK_MIN_ROUND,
  bankPool,
  bankProgress,
  drawFromBank,
  LEVEL_FALLBACK,
  levelQuota,
  liveSeen,
  markSeen,
  mergeSeen,
  matchRound,
  pruneSeen,
  roundDocument,
  roundKeys,
  type BankItem,
  type SeenMap,
} from './bank-draw';
import type { QuizDocument } from './quiz-document';

/** A repeatable stream of numbers in [0, 1). */
function seeded(seed = 1): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** `n` questions: 40% easy, 40% medium, 20% hard. */
function poolOf(n: number): BankItem[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `q${i}`,
    level: i % 5 < 2 ? 'EASY' : i % 5 < 4 ? 'MEDIUM' : 'HARD',
  }));
}

const levelsOf = (pool: BankItem[], ids: string[]) =>
  ids.map((id) => pool.find((p) => p.id === id)!.level);

describe('levelQuota', () => {
  it.each([
    [10, { EASY: 4, MEDIUM: 4, HARD: 2 }],
    [5, { EASY: 2, MEDIUM: 2, HARD: 1 }],
    [20, { EASY: 8, MEDIUM: 8, HARD: 4 }],
    [7, { EASY: 3, MEDIUM: 3, HARD: 1 }],
    [1, { EASY: 1, MEDIUM: 0, HARD: 0 }],
    [0, { EASY: 0, MEDIUM: 0, HARD: 0 }],
  ])('splits a round of %i', (count, want) => {
    expect(levelQuota(count)).toEqual(want);
  });
});

describe('bankPool', () => {
  it('lists the questions with their level, without bonus items', () => {
    const doc = {
      items: [
        { id: 'a', difficulty: 'EASY' },
        { id: 'b' },
        { id: 'c', difficulty: 'EXPERT' },
        { id: 'd', difficulty: 'HARD', extra: true },
      ],
    } as unknown as QuizDocument;
    expect(bankPool(doc, 'MEDIUM')).toEqual([
      { id: 'a', level: 'EASY' },
      { id: 'b', level: 'MEDIUM' },
      { id: 'c', level: 'HARD' },
    ]);
  });
});

describe('asSeenMap', () => {
  it('keeps whole counts from 1 up to the limit and drops the rest', () => {
    expect(
      asSeenMap({ a: 1, b: 9, c: 0, d: -2, e: 1.5, f: 'x', g: null }),
    ).toEqual({ a: 1, b: BANK_MAX_VIEWS });
  });

  it.each([null, undefined, 'text', 7, [1, 2]])(
    'reads %p as nothing seen',
    (value) => {
      expect(asSeenMap(value)).toEqual({});
    },
  );
});

describe('drawFromBank', () => {
  it('deals a round of the asked size and split, easy first', () => {
    const pool = poolOf(300);
    const ids = drawFromBank(pool, {}, 10, seeded());
    expect(new Set(ids).size).toBe(10);
    expect(levelsOf(pool, ids)).toEqual([
      'EASY',
      'EASY',
      'EASY',
      'EASY',
      'MEDIUM',
      'MEDIUM',
      'MEDIUM',
      'MEDIUM',
      'HARD',
      'HARD',
    ]);
  });

  it('deals different rounds from one pool', () => {
    const pool = poolOf(300);
    const a = drawFromBank(pool, {}, 10, seeded(1));
    const b = drawFromBank(pool, {}, 10, seeded(2));
    expect(a).not.toEqual(b);
  });

  it('goes through the whole pool before any question returns', () => {
    const pool = poolOf(300);
    const rng = seeded(7);
    let seen: SeenMap = {};
    for (let round = 0; round < 30; round++) {
      const ids = drawFromBank(pool, seen, 10, rng);
      expect(ids).toHaveLength(10);
      for (const id of ids) expect(seen[id]).toBeUndefined();
      seen = markSeen(seen, ids);
    }
    expect(Object.keys(seen)).toHaveLength(300);
    expect(new Set(Object.values(seen))).toEqual(new Set([1]));
  });

  it('never deals a question more than the limit, then has nothing left', () => {
    const pool = poolOf(40);
    const rng = seeded(3);
    let seen: SeenMap = {};
    let rounds = 0;
    for (;;) {
      const ids = drawFromBank(pool, seen, 10, rng);
      if (!ids.length) break;
      seen = markSeen(seen, ids);
      rounds += 1;
      expect(rounds).toBeLessThan(100);
    }
    expect(rounds).toBe((40 * BANK_MAX_VIEWS) / 10);
    expect(Object.values(seen).every((v) => v === BANK_MAX_VIEWS)).toBe(true);
  });

  it('takes what is left of the unseen first and fills the round from the next tier', () => {
    const pool = poolOf(40);
    const seen: SeenMap = {};
    for (const item of pool.slice(3)) seen[item.id] = 1;
    const ids = drawFromBank(pool, seen, 10, seeded());
    expect(ids).toHaveLength(10);
    for (const id of ['q0', 'q1', 'q2']) expect(ids).toContain(id);
    // q0 and q1 are easy, q2 medium: the next tier owes 2 easy, 3 medium, 2 hard.
    expect(levelsOf(pool, ids).filter((l) => l === 'EASY')).toHaveLength(4);
    expect(levelsOf(pool, ids).filter((l) => l === 'MEDIUM')).toHaveLength(4);
    expect(levelsOf(pool, ids).filter((l) => l === 'HARD')).toHaveLength(2);
  });

  it('fills a level that ran dry from the others', () => {
    const pool: BankItem[] = Array.from({ length: 40 }, (_, i) => ({
      id: `q${i}`,
      level: i === 0 ? 'HARD' : i % 2 ? 'EASY' : 'MEDIUM',
    }));
    const ids = drawFromBank(pool, {}, 10, seeded());
    expect(ids).toHaveLength(10);
    const levels = levelsOf(pool, ids);
    expect(levels.filter((l) => l === 'HARD')).toHaveLength(1);
    expect(levels.filter((l) => l === 'EASY').length).toBeGreaterThanOrEqual(4);
    expect(levels.filter((l) => l === 'MEDIUM').length).toBeGreaterThanOrEqual(
      4,
    );
  });

  it('cuts what later tiers owe when an earlier one overdrew a level', () => {
    const pool: BankItem[] = [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `e${i}`,
        level: 'EASY' as const,
      })),
      ...poolOf(40),
    ];
    const seen: SeenMap = {};
    for (const item of pool.slice(6)) seen[item.id] = 1;
    const ids = drawFromBank(pool, seen, 10, seeded());
    expect(ids).toHaveLength(10);
    expect(ids.filter((id) => id.startsWith('e'))).toHaveLength(6);
    const rest = levelsOf(
      pool,
      ids.filter((id) => !id.startsWith('e')),
    );
    expect(rest.filter((l) => l === 'EASY')).toHaveLength(0);
    expect(rest.filter((l) => l === 'HARD').length).toBeGreaterThanOrEqual(1);
  });

  it('deals a short last round, and none below the minimum', () => {
    const pool = poolOf(40);
    const seen: SeenMap = {};
    for (const item of pool) seen[item.id] = BANK_MAX_VIEWS;
    for (const item of pool.slice(0, 4)) seen[item.id] = BANK_MAX_VIEWS - 1;
    expect(drawFromBank(pool, seen, 10, seeded()).sort()).toEqual(
      ['q0', 'q1', 'q2', 'q3'].sort(),
    );
    seen.q0 = BANK_MAX_VIEWS;
    seen.q1 = BANK_MAX_VIEWS;
    expect(BANK_MIN_ROUND).toBe(3);
    expect(drawFromBank(pool, seen, 10, seeded())).toEqual([]);
  });

  it('deals a round smaller than the minimum when asked for one', () => {
    expect(drawFromBank(poolOf(40), {}, 1, seeded())).toHaveLength(1);
    expect(drawFromBank(poolOf(40), {}, 0, seeded())).toHaveLength(1);
  });

  it('draws with Math.random by default', () => {
    expect(drawFromBank(poolOf(40), {}, 10)).toHaveLength(10);
  });
});

describe('drawFromBank with a level', () => {
  it('deals that level only while it has fresh questions', () => {
    const pool = poolOf(300);
    for (const level of ['EASY', 'MEDIUM', 'HARD'] as const) {
      const ids = drawFromBank(pool, {}, 10, seeded(), { level });
      expect(ids).toHaveLength(10);
      expect(new Set(levelsOf(pool, ids))).toEqual(new Set([level]));
    }
  });

  it('fills from the nearest level when its fresh questions run out', () => {
    // 4 hard, 16 medium, 20 easy.
    const pool: BankItem[] = Array.from({ length: 40 }, (_, i) => ({
      id: `q${i}`,
      level: i < 4 ? 'HARD' : i < 20 ? 'MEDIUM' : 'EASY',
    }));
    const hard = levelsOf(
      pool,
      drawFromBank(pool, {}, 10, seeded(), { level: 'HARD' }),
    );
    expect(hard.filter((l) => l === 'HARD')).toHaveLength(4);
    expect(hard.filter((l) => l === 'MEDIUM')).toHaveLength(6);
    expect(hard).not.toContain('EASY');

    const fewMedium: BankItem[] = pool.map((p, i) =>
      i >= 4 && i < 18 ? { ...p, level: 'HARD' } : p,
    );
    const medium = levelsOf(
      fewMedium,
      drawFromBank(fewMedium, {}, 10, seeded(), { level: 'MEDIUM' }),
    );
    expect(medium.filter((l) => l === 'MEDIUM')).toHaveLength(2);
    expect(medium.filter((l) => l === 'EASY')).toHaveLength(8);
  });

  it('deals a fresh question of a neighbouring level before a seen one of its own', () => {
    const pool = poolOf(50);
    const seen: SeenMap = {};
    for (const item of pool) if (item.level === 'HARD') seen[item.id] = 1;
    const ids = drawFromBank(pool, seen, 10, seeded(), { level: 'HARD' });
    expect(ids).toHaveLength(10);
    for (const id of ids) expect(seen[id]).toBeUndefined();
    expect(new Set(levelsOf(pool, ids))).toEqual(new Set(['MEDIUM']));
  });

  it('returns to its own level once the whole pool was dealt', () => {
    const pool = poolOf(50);
    const seen: SeenMap = Object.fromEntries(pool.map((p) => [p.id, 1]));
    const ids = drawFromBank(pool, seen, 10, seeded(), { level: 'HARD' });
    expect(new Set(levelsOf(pool, ids))).toEqual(new Set(['HARD']));
  });

  it('asks the fill-ins easy to hard', () => {
    const pool: BankItem[] = Array.from({ length: 30 }, (_, i) => ({
      id: `q${i}`,
      level: i < 2 ? 'HARD' : i < 4 ? 'MEDIUM' : 'EASY',
    }));
    const levels = levelsOf(
      pool,
      drawFromBank(pool, {}, 10, seeded(), { level: 'HARD' }),
    );
    expect(levels).toEqual([
      'EASY',
      'EASY',
      'EASY',
      'EASY',
      'EASY',
      'EASY',
      'MEDIUM',
      'MEDIUM',
      'HARD',
      'HARD',
    ]);
  });

  it('keeps the view limit and the minimum round', () => {
    const pool = poolOf(20);
    const seen: SeenMap = Object.fromEntries(
      pool.map((p) => [p.id, BANK_MAX_VIEWS]),
    );
    expect(drawFromBank(pool, seen, 10, seeded(), { level: 'EASY' })).toEqual(
      [],
    );
  });

  it('falls back on every level, nearest first', () => {
    for (const [level, order] of Object.entries(LEVEL_FALLBACK)) {
      expect(order[0]).toBe(level);
      expect(new Set(order)).toEqual(new Set(['EASY', 'MEDIUM', 'HARD']));
    }
    expect(LEVEL_FALLBACK.HARD[1]).toBe('MEDIUM');
    expect(LEVEL_FALLBACK.EASY[1]).toBe('MEDIUM');
  });
});

describe('mergeSeen and liveSeen', () => {
  it('takes each question at the most any player saw it', () => {
    expect(mergeSeen([{ a: 1, b: 3 }, { a: 2, c: 1 }, {}])).toEqual({
      a: 2,
      b: 3,
      c: 1,
    });
    expect(mergeSeen([])).toEqual({});
  });

  it('keeps every question drawable for a live match, seen ones last', () => {
    const pool = poolOf(20);
    const seen: SeenMap = Object.fromEntries(
      pool.map((p) => [p.id, BANK_MAX_VIEWS]),
    );
    seen.q0 = 1;
    const live = liveSeen(seen);
    expect(live.q0).toBe(1);
    expect(live.q1).toBe(BANK_MAX_VIEWS - 1);
    expect(drawFromBank(pool, live, 10, seeded())).toHaveLength(10);
    expect(seen.q1).toBe(BANK_MAX_VIEWS);
  });
});

describe('markSeen and pruneSeen', () => {
  it('adds a view per id, up to the limit, and leaves the input alone', () => {
    const before: SeenMap = { a: 1, b: BANK_MAX_VIEWS };
    expect(markSeen(before, ['a', 'b', 'c'])).toEqual({
      a: 2,
      b: BANK_MAX_VIEWS,
      c: 1,
    });
    expect(before).toEqual({ a: 1, b: BANK_MAX_VIEWS });
  });

  it('forgets questions a newer pool no longer has', () => {
    expect(pruneSeen({ a: 1, gone: 2, c: 3 }, ['a', 'b', 'c'])).toEqual({
      a: 1,
      c: 3,
    });
  });
});

describe('bankProgress', () => {
  it('counts rounds on a fresh pool', () => {
    expect(bankProgress(300, {}, 10)).toEqual({
      total: 300,
      seen: 0,
      roundsLeft: 90,
      finished: false,
    });
  });

  it('counts a short last round only when it reaches the minimum', () => {
    // 915 views: 91 full rounds and 5 questions left for one more.
    expect(bankProgress(305, {}, 10).roundsLeft).toBe(92);
    // 912 views: the 2 left over are no round.
    expect(bankProgress(304, {}, 10).roundsLeft).toBe(91);
  });

  it('agrees with the draw, round for round, until the bank is finished', () => {
    const pool = poolOf(47);
    const rng = seeded(11);
    let seen: SeenMap = {};
    for (;;) {
      const progress = bankProgress(pool.length, seen, 10);
      const ids = drawFromBank(pool, seen, 10, rng);
      expect(progress.finished).toBe(ids.length === 0);
      if (!ids.length) {
        expect(progress.roundsLeft).toBe(0);
        break;
      }
      seen = markSeen(seen, ids);
      expect(bankProgress(pool.length, seen, 10).roundsLeft).toBe(
        progress.roundsLeft - 1,
      );
    }
    expect(bankProgress(pool.length, seen, 10).seen).toBe(47);
  });

  it('is finished when too few questions are left for a round', () => {
    const seen: SeenMap = {};
    for (let i = 0; i < 40; i++) seen[`q${i}`] = BANK_MAX_VIEWS;
    seen.q0 = 1;
    expect(bankProgress(40, seen, 10)).toEqual({
      total: 40,
      seen: 40,
      roundsLeft: 0,
      finished: true,
    });
  });

  it('never reports more seen than the pool holds', () => {
    // Ids of an older pool stay in the map until the next draw prunes them.
    const seen: SeenMap = { a: 1, b: 1, c: 1, d: 1 };
    expect(bankProgress(3, seen, 10)).toMatchObject({ total: 4, seen: 4 });
  });
});

describe('roundDocument and roundKeys', () => {
  const doc = {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: {},
    items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
  } as unknown as QuizDocument;

  it('keeps the round, in its order', () => {
    expect(roundDocument(doc, ['c', 'a', 'gone']).items).toEqual([
      { id: 'c' },
      { id: 'a' },
    ]);
    expect(doc.items).toHaveLength(3);
  });

  it('keeps the pictures of the round only', () => {
    const withMedia = {
      ...doc,
      items: [
        { id: 'a', prompt: { kind: 'image', mediaId: 'p1' } },
        { id: 'b', prompt: { kind: 'image', mediaId: 'p2' } },
        {
          id: 'c',
          prompt: { kind: 'text' },
          input: { kind: 'mcq', options: [{ id: 'o', mediaId: 'p3' }] },
        },
      ],
      media: [
        { id: 'p1', assetId: 'x1', kind: 'IMAGE' },
        { id: 'p2', assetId: 'x2', kind: 'IMAGE' },
        { id: 'p3', assetId: 'x3', kind: 'IMAGE' },
      ],
    } as unknown as QuizDocument;
    expect(
      roundDocument(withMedia, ['c', 'a']).media?.map((m) => m.id),
    ).toEqual(['p1', 'p3']);
    expect(roundDocument(doc, ['a']).media).toBeUndefined();
  });

  it('sends the keys of the round only', () => {
    const keys = { salt: 's', items: { a: ['ha'], b: ['hb'], c: ['hc'] } };
    expect(roundKeys(keys, ['c', 'a'])).toEqual({
      salt: 's',
      items: { c: ['hc'], a: ['ha'] },
    });
    expect(roundKeys(null, ['a'])).toBeNull();
    expect(roundKeys({ salt: 's' }, ['a'])).toEqual({ salt: 's', items: {} });
  });
});

describe('matchRound', () => {
  const state = {
    drawId: 'd2',
    drawVersion: 3,
    drawItemIds: ['a', 'b', 'c'],
    prevVersion: 3,
    prevItemIds: ['x', 'y', 'z'],
  };

  it('finds the round the player holds, whatever they answered of it', () => {
    expect(matchRound(state, 3, ['b'])).toEqual({
      kind: 'open',
      drawId: 'd2',
      itemIds: ['a', 'b', 'c'],
    });
    expect(matchRound(state, 3, [])).toMatchObject({ kind: 'open' });
  });

  it('finds the round before it for a play sent twice', () => {
    expect(matchRound(state, 3, ['z', 'x'])).toEqual({
      kind: 'prev',
      itemIds: ['x', 'y', 'z'],
    });
    expect(
      matchRound({ ...state, drawId: null, drawItemIds: [] }, 3, []),
    ).toMatchObject({ kind: 'prev' });
  });

  it('places nothing across versions or rounds', () => {
    expect(matchRound(state, 4, ['a'])).toEqual({
      kind: 'none',
      itemIds: ['a'],
    });
    expect(matchRound(state, 3, ['a', 'x'])).toEqual({
      kind: 'none',
      itemIds: ['a', 'x'],
    });
    expect(matchRound(null, 3, ['a', 'a'])).toEqual({
      kind: 'none',
      itemIds: ['a'],
    });
  });
});
