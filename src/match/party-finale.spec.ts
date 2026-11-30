import { mcqItem } from '../../test/kit/engine';
import {
  bucketOf,
  buildFinaleCandidates,
  lowestUnused,
  nearestDifficulty,
  remainingPicks,
  resolveDifficulty,
  resumeTarget,
} from './party-finale';

describe('party-finale helpers', () => {
  it('buckets EXPERT with HARD and keeps the others', () => {
    expect(bucketOf('EXPERT')).toBe('HARD');
    expect(bucketOf('EASY')).toBe('EASY');
    expect(bucketOf('MEDIUM')).toBe('MEDIUM');
    expect(bucketOf('HARD')).toBe('HARD');
  });

  it('lowestUnused walks 1..n and is 0 when every value is spent', () => {
    expect(lowestUnused([], 3)).toBe(1);
    expect(lowestUnused([1, 2], 3)).toBe(3);
    expect(lowestUnused([2], 3)).toBe(1);
    expect(lowestUnused([1, 2, 3], 3)).toBe(0);
    expect(lowestUnused([9], 0)).toBe(0);
  });

  it('remainingPicks excludes the spent values and the current pick', () => {
    expect(remainingPicks([], 0, 3)).toEqual([1, 2, 3]);
    expect(remainingPicks([3], 1, 3)).toEqual([2]);
    expect(remainingPicks([1, 2], 3, 3)).toEqual([]);
    expect(remainingPicks([5], 2, 4)).toEqual([1, 3, 4]);
  });

  it.each([
    [{ EASY: 2, MEDIUM: 1, HARD: 0 }, 'EASY'],
    [{ EASY: 0, MEDIUM: 0, HARD: 3 }, 'HARD'],
    [{ EASY: 1, MEDIUM: 1, HARD: 0 }, 'MEDIUM'],
    [{ EASY: 2, MEDIUM: 2, HARD: 2 }, 'MEDIUM'],
    [{ EASY: 2, MEDIUM: 0, HARD: 2 }, 'HARD'],
    [{ EASY: 0, MEDIUM: 0, HARD: 0 }, 'MEDIUM'],
  ] as const)('resolveDifficulty(%j) is %s', (tally, expected) => {
    expect(resolveDifficulty(tally)).toBe(expected);
  });

  it('nearestDifficulty prefers the wanted level, then the neighbours in order', () => {
    expect(nearestDifficulty('EASY', ['HARD', 'MEDIUM'])).toBe('MEDIUM');
    expect(nearestDifficulty('EASY', ['HARD'])).toBe('HARD');
    expect(nearestDifficulty('MEDIUM', ['EASY', 'HARD'])).toBe('HARD');
    expect(nearestDifficulty('MEDIUM', ['EASY'])).toBe('EASY');
    expect(nearestDifficulty('HARD', ['EASY', 'MEDIUM'])).toBe('MEDIUM');
    expect(nearestDifficulty('HARD', ['HARD', 'EASY'])).toBe('HARD');
    expect(nearestDifficulty('HARD', [])).toBeNull();
  });

  describe('buildFinaleCandidates', () => {
    const src = (
      quizId: string,
      categoryId: string | null,
      quizDifficulty: 'EASY' | 'MEDIUM' | 'HARD' | 'EXPERT',
      items = [mcqItem(1), mcqItem(2)],
    ) => ({
      quizId,
      versionId: `v-${quizId}`,
      quizDifficulty,
      categoryId,
      items,
    });

    it('is empty without sources', () => {
      expect(buildFinaleCandidates([], 'c1')).toEqual({});
    });

    it('buckets by the item difficulty, falling back to the quiz difficulty', () => {
      const out = buildFinaleCandidates(
        [
          src('q1', 'c1', 'EASY', [
            mcqItem(1),
            mcqItem(2, { difficulty: 'EXPERT' }),
          ]),
          src('q2', 'c1', 'MEDIUM', [mcqItem(3)]),
        ],
        'c1',
        () => 0,
      );
      expect(out).toEqual({
        EASY: { quizId: 'q1', versionId: 'v-q1', itemIdx: 0 },
        HARD: { quizId: 'q1', versionId: 'v-q1', itemIdx: 1 },
        MEDIUM: { quizId: 'q2', versionId: 'v-q2', itemIdx: 0 },
      });
    });

    it('skips extra items', () => {
      const out = buildFinaleCandidates(
        [src('q1', 'c1', 'EASY', [mcqItem(1, { extra: true })])],
        'c1',
      );
      expect(out).toEqual({});
    });

    it('prefers the main category, then items without media', () => {
      const withMedia = mcqItem(5, {
        prompt: { kind: 'image', mediaId: 'm1' },
      });
      const out = buildFinaleCandidates(
        [
          src('other', 'c9', 'EASY', [mcqItem(1)]),
          src('same', 'c1', 'EASY', [withMedia, mcqItem(2)]),
        ],
        'c1',
        () => 0.99,
      );
      expect(out.EASY).toEqual({
        quizId: 'same',
        versionId: 'v-same',
        itemIdx: 1,
      });
      const noCategory = buildFinaleCandidates(
        [
          src('a', 'c9', 'EASY', [withMedia]),
          src('b', 'c8', 'EASY', [mcqItem(2)]),
        ],
        null,
        () => 0,
      );
      expect(noCategory.EASY?.quizId).toBe('b');
    });

    it('skips the items the match already played', () => {
      const out = buildFinaleCandidates(
        [
          {
            ...src('own', 'c1', 'EASY', [mcqItem(1), mcqItem(2), mcqItem(3)]),
            skip: new Set(['i1', 'i3']),
          },
        ],
        'c1',
        () => 0,
      );
      expect(out).toEqual({
        EASY: { quizId: 'own', versionId: 'v-own', itemIdx: 1 },
      });
    });

    it('picks at random inside the best tier', () => {
      const sources = [src('a', 'c1', 'EASY', [mcqItem(1), mcqItem(2)])];
      expect(buildFinaleCandidates(sources, 'c1', () => 0).EASY?.itemIdx).toBe(
        0,
      );
      expect(
        buildFinaleCandidates(sources, 'c1', () => 0.9).EASY?.itemIdx,
      ).toBe(1);
    });
  });

  it.each([
    ['FINALE_VOTE', 2, 3, 'FINALE_VOTE'],
    ['FINALE_WAGER', 2, 3, 'FINALE_VOTE'],
    ['QUESTION', 3, 3, 'FINALE_QUESTION'],
    ['LOCKED', 3, 3, 'FINALE_QUESTION'],
    ['REVEAL', 3, 3, 'FINALE_REVEAL'],
    ['QUESTION', 1, 3, 'ROUND_INTRO'],
    ['REVEAL', 2, 3, 'ROUND_INTRO'],
    [undefined, 0, 3, 'ROUND_INTRO'],
    [undefined, -1, 3, 'ROUND_INTRO'],
  ] as const)(
    'resumeTarget(%s, item %i of %i) is %s',
    (phase, itemIdx, itemCount, expected) => {
      expect(resumeTarget(phase, itemIdx, itemCount)).toBe(expected);
      expect(resumeTarget(phase, itemIdx, itemCount, false)).toBe(expected);
    },
  );

  it.each([
    ['LOCKED', 1, 3, 'LOCKED'],
    ['REVEAL', 1, 3, 'REVEAL'],
    ['LEADERBOARD', 2, 3, 'LEADERBOARD'],
    ['LOCKED', 3, 3, 'LOCKED'],
    ['REVEAL', 3, 3, 'FINALE_REVEAL'],
    ['QUESTION', 3, 3, 'FINALE_QUESTION'],
    ['QUESTION', 1, 3, 'ROUND_INTRO'],
    ['ROUND_INTRO', 1, 3, 'ROUND_INTRO'],
    ['FINALE_VOTE', 2, 3, 'FINALE_VOTE'],
    ['FINALE_WAGER', 2, 3, 'FINALE_VOTE'],
    [undefined, 0, 3, 'ROUND_INTRO'],
  ] as const)(
    'the table flow resumes %s at item %i of %i in %s',
    (phase, itemIdx, itemCount, expected) => {
      expect(resumeTarget(phase, itemIdx, itemCount, true)).toBe(expected);
    },
  );
});
