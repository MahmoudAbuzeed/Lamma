import type { QuizFormat } from '@prisma/client';
import {
  ALL_FORMATS,
  DEFAULT_RULES,
  DEFAULT_SCORING,
  ModeRules,
  OFFICIAL_MODES,
  mergeRules,
  validateRuleCombination,
} from './mode-rules';
import { FORMAT_INPUTS } from '../quiz/quiz-document';

describe('mergeRules', () => {
  it('returns the defaults for no input', () => {
    expect(mergeRules()).toEqual(DEFAULT_RULES);
    expect(mergeRules({})).toEqual(DEFAULT_RULES);
  });

  it('deep-merges nested objects and keeps sibling defaults', () => {
    const r = mergeRules({
      timer: { seconds: 30 },
      scoring: {
        difficultyMult: { HARD: 3 },
        speed: { exponent: 2 },
        streak: { cap: 1 },
      },
      wager: { max: 50 },
      team: { size: 3 },
      buzzer: { enabled: true },
      bingo: { size: 4 },
      tolerance: { mapKm: 10 },
      minefield: { lives: 3 },
    });
    expect(r.timer).toEqual({ kind: 'quiz', seconds: 30 });
    expect(r.scoring.difficultyMult).toEqual({
      ...DEFAULT_SCORING.difficultyMult,
      HARD: 3,
    });
    expect(r.scoring.speed).toEqual({ minFraction: 0.5, exponent: 2 });
    expect(r.scoring.streak).toEqual({ startAt: 3, perStep: 0.1, cap: 1 });
    expect(r.scoring.basePoints).toBe(1000);
    expect(r.wager).toEqual({ enabled: false, min: 0, max: 50 });
    expect(r.team).toEqual({ enabled: false, size: 3 });
    expect(r.buzzer).toEqual({ enabled: true, lockoutAfterWrong: true });
    expect(r.bingo).toEqual({ enabled: false, size: 4 });
    expect(r.tolerance).toEqual({ sliderPct: 5, mapKm: 10 });
    expect(r.minefield).toEqual({ enabled: false, lives: 3 });
  });

  it('overrides scalars and always pins version 1', () => {
    const r = mergeRules({
      order: 'forced',
      hints: 'never',
      suddenDeath: true,
      version: 9 as unknown as 1,
    });
    expect(r.order).toBe('forced');
    expect(r.hints).toBe('never');
    expect(r.suddenDeath).toBe(true);
    expect(r.version).toBe(1);
  });

  it('never mutates the defaults', () => {
    const snapshot = JSON.stringify(DEFAULT_RULES);
    const r = mergeRules({ scoring: { speed: { exponent: 5 } } });
    r.timer.seconds = 1;
    r.scoring.difficultyMult.EASY = 99;
    expect(JSON.stringify(DEFAULT_RULES)).toBe(snapshot);
  });
});

describe('validateRuleCombination', () => {
  const perItem = { timer: { kind: 'perItem' as const, seconds: 10 } };

  it('accepts the defaults for every format', () => {
    expect(validateRuleCombination(DEFAULT_RULES, ALL_FORMATS)).toEqual([]);
  });

  it.each<[string, Parameters<typeof mergeRules>[0], QuizFormat[], string]>([
    [
      'wager without a per-item timer',
      { wager: { enabled: true, min: 10 } },
      ['CLASSIC'],
      'wager requires a per-item timer',
    ],
    [
      'buzzer without a per-item timer',
      { buzzer: { enabled: true }, timer: { kind: 'none' } },
      ['CLASSIC'],
      'buzzer requires a per-item timer',
    ],
    [
      'bingo outside CLICKABLE',
      { bingo: { enabled: true } },
      ['CLICKABLE', 'MAP'],
      'bingo applies to CLICKABLE quizzes only',
    ],
    [
      'minefield with zero lives',
      { minefield: { enabled: true, lives: 0 } },
      ['CLASSIC'],
      'minefield lives must be at least 1',
    ],
    [
      'suddenDeath with minefield',
      { suddenDeath: true, minefield: { enabled: true } },
      ['CLASSIC'],
      'suddenDeath and minefield are mutually exclusive',
    ],
    [
      'team too small',
      { team: { enabled: true, size: 1 } },
      ['CLASSIC'],
      'team size must be between 2 and 4',
    ],
    [
      'team too large',
      { team: { enabled: true, size: 5 } },
      ['CLASSIC'],
      'team size must be between 2 and 4',
    ],
    [
      'an enabled wager with a zero minimum',
      { ...perItem, wager: { enabled: true, min: 0, max: 500 } },
      ['CLASSIC'],
      'wager.min must be at least 1',
    ],
    [
      'wager min above max',
      { ...perItem, wager: { enabled: true, min: 10, max: 5 } },
      ['CLASSIC'],
      'wager.min must be <= wager.max',
    ],
  ])('rejects %s', (_label, partial, formats, message) => {
    expect(validateRuleCombination(mergeRules(partial), formats)).toEqual([
      message,
    ]);
  });

  it('reports every broken rule at once', () => {
    const rules: ModeRules = mergeRules({
      timer: { kind: 'quiz' },
      wager: { enabled: true, min: 10, max: 5 },
      buzzer: { enabled: true },
      bingo: { enabled: true },
      minefield: { enabled: true, lives: 0 },
      suddenDeath: true,
      team: { enabled: true, size: 9 },
    });
    expect(validateRuleCombination(rules, ['MAP'])).toHaveLength(7);
  });

  it('accepts the boundary values', () => {
    for (const size of [2, 4])
      expect(
        validateRuleCombination(mergeRules({ team: { enabled: true, size } }), [
          'CLASSIC',
        ]),
      ).toEqual([]);
    expect(
      validateRuleCombination(
        mergeRules({ ...perItem, wager: { enabled: true, min: 5, max: 5 } }),
        ['CLASSIC'],
      ),
    ).toEqual([]);
    expect(
      validateRuleCombination(mergeRules({ bingo: { enabled: true } }), [
        'CLICKABLE',
      ]),
    ).toEqual([]);
  });

  it('ignores disabled features whatever their settings', () => {
    const rules = mergeRules({
      wager: { enabled: false, min: 10, max: 1 },
      team: { enabled: false, size: 99 },
      minefield: { enabled: false, lives: 0 },
      bingo: { enabled: false },
    });
    expect(validateRuleCombination(rules, ['MAP'])).toEqual([]);
  });
});

describe('OFFICIAL_MODES', () => {
  it('has unique slugs and names', () => {
    const slugs = OFFICIAL_MODES.map((m) => m.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(new Set(OFFICIAL_MODES.map((m) => m.name)).size).toBe(slugs.length);
    for (const s of slugs) expect(s).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it.each(OFFICIAL_MODES.map((m) => [m.slug, m] as const))(
    '%s is a valid combination for its formats',
    (_slug, mode) => {
      expect(mode.applicableFormats.length).toBeGreaterThan(0);
      for (const f of mode.applicableFormats) {
        expect(ALL_FORMATS).toContain(f);
      }
      const rules = mergeRules(mode.rules);
      expect(rules.version).toBe(1);
      expect(validateRuleCombination(rules, mode.applicableFormats)).toEqual(
        [],
      );
      expect(mode.description.length).toBeGreaterThan(0);
    },
  );

  it('ALL_FORMATS matches the formats the quiz document knows', () => {
    expect([...ALL_FORMATS].sort()).toEqual(Object.keys(FORMAT_INPUTS).sort());
  });
});
