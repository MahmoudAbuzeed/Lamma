import { readFileSync } from 'fs';
import { resolve } from 'path';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import {
  applyDifficulty,
  contentDifficultiesFor,
  DIFFICULTY_LEVELS,
  DifficultyLevel,
  isDifficultyChoice,
  isDifficultyLevel,
  levelOfContent,
  resolveDifficultyChoice,
  scaleSeconds,
} from './difficulty';
import {
  DEFAULT_RULES,
  ModeRules,
  OFFICIAL_MODES,
  mergeRules,
  validateRuleCombination,
} from './mode-rules';

interface Vectors {
  version: number;
  paths: string[];
  cases: Array<{
    id: string;
    level: DifficultyLevel;
    rules: Parameters<typeof mergeRules>[0];
    expect: Record<string, unknown>;
  }>;
}

const vectors = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../contracts/difficulty-vectors.json'),
    'utf8',
  ),
) as Vectors;

const get = (o: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o);

const official = (slug: string): ModeRules =>
  mergeRules(OFFICIAL_MODES.find((m) => m.slug === slug)!.rules);

describe('applyDifficulty', () => {
  it('passes every contracts vector', () => {
    expect(vectors.version).toBe(1);
    expect(vectors.cases.length).toBeGreaterThanOrEqual(50);
    for (const c of vectors.cases) {
      const eff = applyDifficulty(mergeRules(c.rules), c.level);
      for (const [path, value] of Object.entries(c.expect))
        expect({ id: c.id, path, value: get(eff, path) }).toEqual({
          id: c.id,
          path,
          value,
        });
    }
  });

  it('MEDIUM is an equal copy, never the same object', () => {
    for (const m of OFFICIAL_MODES) {
      const base = official(m.slug);
      const eff = applyDifficulty(base, 'MEDIUM');
      expect(eff).toEqual(base);
      expect(eff).not.toBe(base);
      expect(eff.scoring).not.toBe(base.scoring);
    }
  });

  it('does not mutate its input', () => {
    const base = official('minefield');
    const snapshot = JSON.parse(JSON.stringify(base)) as ModeRules;
    applyDifficulty(base, 'HARD');
    applyDifficulty(base, 'EASY');
    expect(base).toEqual(snapshot);
  });

  it('matches the table for the official modes', () => {
    const classicEasy = applyDifficulty(official('classic'), 'EASY');
    expect(classicEasy.timer).toEqual({ kind: 'quiz', seconds: 450 });
    expect(classicEasy.scoring.basePoints).toBe(800);
    expect(classicEasy.scoring.speed.exponent).toBe(0.5);
    expect(classicEasy.hints).toBe('always');
    const classicHard = applyDifficulty(official('classic'), 'HARD');
    expect(classicHard.timer).toEqual({ kind: 'quiz', seconds: 210 });
    expect(classicHard.scoring).toMatchObject({
      basePoints: 1300,
      wrongPenalty: -250,
      speed: { minFraction: 0.5, exponent: 1.5 },
    });
    expect(classicHard.hints).toBe('never');

    expect(applyDifficulty(official('minefield'), 'EASY').minefield).toEqual({
      enabled: true,
      lives: 3,
    });
    expect(applyDifficulty(official('minefield'), 'HARD').minefield).toEqual({
      enabled: true,
      lives: 1,
    });
    // Lives only move when minefield is on.
    expect(applyDifficulty(official('classic'), 'EASY').minefield).toEqual(
      DEFAULT_RULES.minefield,
    );

    const sd = applyDifficulty(official('sudden-death'), 'EASY');
    expect(sd.timer.seconds).toBe(15);
    expect(sd.suddenDeath).toBe(true);
    expect(sd.hints).toBe('never');
    expect(
      applyDifficulty(official('sudden-death'), 'HARD').timer.seconds,
    ).toBe(7);

    const speedEasy = applyDifficulty(official('speed-run'), 'EASY');
    expect(speedEasy.timer.seconds).toBe(8);
    expect(speedEasy.scoring.speed).toEqual({ minFraction: 0.2, exponent: 1 });
    const speedHard = applyDifficulty(official('speed-run'), 'HARD');
    expect(speedHard.timer.seconds).toBe(4);
    expect(speedHard.scoring.speed).toEqual({ minFraction: 0.2, exponent: 3 });

    const wager = applyDifficulty(official('wager-party'), 'HARD');
    expect(wager.timer.seconds).toBe(14);
    expect(wager.wager).toEqual({ enabled: true, min: 100, max: 1000 });

    expect(applyDifficulty(official('buzzer'), 'EASY').timer.seconds).toBe(23);
    expect(applyDifficulty(official('buzzer'), 'HARD').timer.seconds).toBe(11);
    expect(
      applyDifficulty(official('trivia-bingo'), 'EASY').timer.seconds,
    ).toBe(360);
    expect(
      applyDifficulty(official('trivia-bingo'), 'HARD').timer.seconds,
    ).toBe(168);
    const party = applyDifficulty(official('party'), 'HARD');
    expect(party.timer.seconds).toBe(21);
    expect(party.party).toEqual(official('party').party);
  });

  it('leaves a mode without a timer alone', () => {
    const none = mergeRules({ timer: { kind: 'none', seconds: 300 } });
    expect(applyDifficulty(none, 'EASY').timer).toEqual(none.timer);
    expect(applyDifficulty(none, 'HARD').timer).toEqual(none.timer);
  });

  it('keeps a harsher penalty the mode already had', () => {
    const harsh = mergeRules({ scoring: { wrongPenalty: -900 } });
    expect(applyDifficulty(harsh, 'HARD').scoring.wrongPenalty).toBe(-900);
    expect(applyDifficulty(harsh, 'EASY').scoring.wrongPenalty).toBe(0);
  });

  it('never produces a negative zero penalty', () => {
    const tiny = mergeRules({ scoring: { basePoints: 1 } });
    expect(
      Object.is(applyDifficulty(tiny, 'HARD').scoring.wrongPenalty, 0),
    ).toBe(true);
  });

  it('every official mode stays valid at every level', () => {
    const schema = new JsonSchemaService();
    for (const m of OFFICIAL_MODES)
      for (const level of DIFFICULTY_LEVELS) {
        const eff = applyDifficulty(official(m.slug), level);
        expect({
          mode: m.slug,
          level,
          errors: [
            ...schema.validate('mode-rules', eff),
            ...validateRuleCombination(eff, m.applicableFormats),
          ],
        }).toEqual({ mode: m.slug, level, errors: [] });
      }
  });

  it('clamps user-made extremes to the schema bounds', () => {
    const schema = new JsonSchemaService();
    const extremes = [
      mergeRules({ timer: { kind: 'perItem', seconds: 3 } }),
      mergeRules({ timer: { kind: 'quiz', seconds: 3600 } }),
      mergeRules({ minefield: { enabled: true, lives: 10 } }),
      mergeRules({ scoring: { basePoints: 100000, speed: { exponent: 4 } } }),
      mergeRules({ scoring: { basePoints: 1, speed: { exponent: 0.25 } } }),
    ];
    for (const r of extremes)
      for (const level of DIFFICULTY_LEVELS)
        expect(
          schema.validate('mode-rules', applyDifficulty(r, level)),
        ).toEqual([]);
  });
});

describe('scaleSeconds', () => {
  it('scales with the level and respects the floors and cap', () => {
    expect(scaleSeconds(300, 'MEDIUM')).toBe(300);
    expect(scaleSeconds(300, 'EASY')).toBe(450);
    expect(scaleSeconds(300, 'HARD')).toBe(210);
    expect(scaleSeconds(3000, 'EASY')).toBe(3600);
    expect(scaleSeconds(40, 'HARD')).toBe(30);
    expect(scaleSeconds(40, 'HARD', 'quiz')).toBe(30);
    expect(scaleSeconds(4, 'HARD', 'perItem')).toBe(3);
    expect(scaleSeconds(15, 'EASY', 'perItem')).toBe(23);
  });
});

describe('resolveDifficultyChoice', () => {
  it('defaults to MEDIUM and passes levels through', () => {
    expect(resolveDifficultyChoice(undefined)).toBe('MEDIUM');
    expect(resolveDifficultyChoice(null)).toBe('MEDIUM');
    expect(resolveDifficultyChoice('EASY')).toBe('EASY');
    expect(resolveDifficultyChoice('HARD')).toBe('HARD');
  });

  it('draws RANDOM uniformly from the injected rng', () => {
    expect(resolveDifficultyChoice('RANDOM', () => 0)).toBe('EASY');
    expect(resolveDifficultyChoice('RANDOM', () => 0.34)).toBe('MEDIUM');
    expect(resolveDifficultyChoice('RANDOM', () => 0.99)).toBe('HARD');
    expect(resolveDifficultyChoice('RANDOM', () => 1)).toBe('HARD');
  });
});

describe('level helpers', () => {
  it('type guards', () => {
    expect(isDifficultyLevel('EASY')).toBe(true);
    expect(isDifficultyLevel('RANDOM')).toBe(false);
    expect(isDifficultyLevel('EXPERT')).toBe(false);
    expect(isDifficultyChoice('RANDOM')).toBe(true);
    expect(isDifficultyChoice('expert')).toBe(false);
    expect(isDifficultyChoice(undefined)).toBe(false);
  });

  it('maps content tags onto levels and back', () => {
    expect(levelOfContent('EXPERT')).toBe('HARD');
    expect(levelOfContent('EASY')).toBe('EASY');
    expect(contentDifficultiesFor('HARD')).toEqual(['HARD', 'EXPERT']);
    expect(contentDifficultiesFor('MEDIUM')).toEqual(['MEDIUM']);
  });
});
