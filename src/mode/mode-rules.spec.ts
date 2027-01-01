import type { QuizFormat } from '@prisma/client';
import {
  AFLAM_MODE_SLUG,
  ALL_FORMATS,
  BOARD_GAMES,
  DEFAULT_AFLAM,
  DEFAULT_RULES,
  DEFAULT_SCORING,
  ModeRules,
  OFFICIAL_MODES,
  TEAMS_MODE_SLUG,
  isTeamPlay,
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

  it('carries the party defaults and deep-merges party.finale', () => {
    expect(mergeRules().party).toEqual({
      enabled: false,
      hostPlays: false,
      uniquePicks: true,
      reviewSeconds: 120,
      finale: {
        enabled: true,
        voteSeconds: 15,
        wagerSeconds: 20,
        bets: [0, 10, 20],
      },
    });
    const r = mergeRules({
      party: { enabled: true, finale: { voteSeconds: 5 } },
    });
    expect(r.party).toEqual({
      enabled: true,
      hostPlays: false,
      uniquePicks: true,
      reviewSeconds: 120,
      finale: {
        enabled: true,
        voteSeconds: 5,
        wagerSeconds: 20,
        bets: [0, 10, 20],
      },
    });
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

  it.each<[string, Parameters<typeof mergeRules>[0], string]>([
    [
      'party on a quiz timer',
      { party: { enabled: true } },
      'party requires a per-item timer',
    ],
    [
      'party with wager',
      {
        ...perItem,
        party: { enabled: true },
        wager: { enabled: true, min: 1 },
      },
      'party is incompatible with wager',
    ],
    [
      'party with buzzer',
      { ...perItem, party: { enabled: true }, buzzer: { enabled: true } },
      'party is incompatible with buzzer',
    ],
    [
      'party with bingo',
      { ...perItem, party: { enabled: true }, bingo: { enabled: true } },
      'party is incompatible with bingo',
    ],
    [
      'party with teams',
      { ...perItem, party: { enabled: true }, team: { enabled: true } },
      'party is incompatible with team',
    ],
    [
      'party with sudden death',
      { ...perItem, party: { enabled: true }, suddenDeath: true },
      'party is incompatible with suddenDeath',
    ],
    [
      'party with minefield',
      { ...perItem, party: { enabled: true }, minefield: { enabled: true } },
      'party is incompatible with minefield',
    ],
  ])('rejects %s', (_label, partial, message) => {
    const formats: QuizFormat[] = partial?.bingo?.enabled
      ? ['CLICKABLE']
      : ['CLASSIC'];
    expect(validateRuleCombination(mergeRules(partial), formats)).toEqual([
      message,
    ]);
  });

  it('accepts the official party rules and a disabled party block', () => {
    const party = OFFICIAL_MODES.find((m) => m.slug === 'party')!;
    expect(
      validateRuleCombination(mergeRules(party.rules), ALL_FORMATS),
    ).toEqual([]);
    expect(
      validateRuleCombination(
        mergeRules({ party: { enabled: false }, suddenDeath: true }),
        ['CLASSIC'],
      ),
    ).toEqual([]);
  });

  it('carries the aflam defaults and merges over them', () => {
    expect(mergeRules().aflam).toEqual(DEFAULT_AFLAM);
    expect(
      mergeRules({ aflam: { enabled: true, targetScore: 5 } }).aflam,
    ).toEqual({ ...DEFAULT_AFLAM, enabled: true, targetScore: 5 });
  });

  it.each([
    ['party', { ...perItem, party: { enabled: true } }],
    ['wager', { ...perItem, wager: { enabled: true, min: 1 } }],
    ['buzzer', { ...perItem, buzzer: { enabled: true } }],
    ['suddenDeath', { suddenDeath: true }],
    ['minefield', { minefield: { enabled: true } }],
  ] as Array<[string, Parameters<typeof mergeRules>[0]]>)(
    'rejects aflam with %s',
    (name, partial) => {
      expect(
        validateRuleCombination(
          mergeRules({ ...partial, aflam: { enabled: true } }),
          ['CLASSIC'],
        ),
      ).toContain(`aflam is incompatible with ${name}`);
    },
  );

  it('rejects aflam with bingo and accepts the official aflam rules', () => {
    expect(
      validateRuleCombination(
        mergeRules({ bingo: { enabled: true }, aflam: { enabled: true } }),
        ['CLICKABLE'],
      ),
    ).toEqual(['aflam is incompatible with bingo']);
    const aflam = OFFICIAL_MODES.find((m) => m.slug === AFLAM_MODE_SLUG)!;
    expect(aflam.applicableFormats).toEqual([]);
    expect(validateRuleCombination(mergeRules(aflam.rules), [])).toEqual([]);
  });

  const captain = {
    team: { enabled: true, size: 2, answer: 'captain' },
  } as const;

  it('knows a mode two teams answer together from one whose players answer alone', () => {
    expect(isTeamPlay(mergeRules({ ...perItem, ...captain }))).toBe(true);
    for (const partial of [
      {},
      { team: { enabled: true, size: 2 } },
      { team: { enabled: true, size: 2, answer: 'each' } },
      { team: { enabled: false, size: 2, answer: 'captain' } },
      // Aflam has its own two teams and no quiz to answer.
      { ...captain, aflam: { enabled: true } },
    ] as Array<Parameters<typeof mergeRules>[0]>)
      expect(isTeamPlay(mergeRules(partial))).toBe(false);
  });

  it('a captain-answer team mode needs a per-item timer', () => {
    expect(
      validateRuleCombination(mergeRules({ ...perItem, ...captain }), [
        'CLASSIC',
      ]),
    ).toEqual([]);
    expect(
      validateRuleCombination(
        mergeRules({ timer: { kind: 'quiz', seconds: 120 }, ...captain }),
        ['CLASSIC'],
      ),
    ).toEqual(['a captain-answer team mode requires a per-item timer']);
    // Players who answer alone on teams keep every timer they had.
    expect(
      validateRuleCombination(
        mergeRules({
          timer: { kind: 'quiz', seconds: 120 },
          team: { enabled: true, size: 2 },
        }),
        ['CLASSIC'],
      ),
    ).toEqual([]);
  });

  it.each([
    ['wager', { wager: { enabled: true, min: 1 } }, 'CLASSIC'],
    ['buzzer', { buzzer: { enabled: true } }, 'CLASSIC'],
    ['bingo', { bingo: { enabled: true } }, 'CLICKABLE'],
    ['suddenDeath', { suddenDeath: true }, 'CLASSIC'],
    ['minefield', { minefield: { enabled: true } }, 'CLASSIC'],
  ] as Array<[string, Parameters<typeof mergeRules>[0], QuizFormat]>)(
    'rejects a captain-answer team mode with %s',
    (name, partial, format) => {
      expect(
        validateRuleCombination(
          mergeRules({ ...perItem, ...partial, ...captain }),
          [format],
        ),
      ).toContain(`a captain-answer team mode is incompatible with ${name}`);
    },
  );

  it('the official Teams mode is a captain-answer mode for every format', () => {
    const teams = OFFICIAL_MODES.find((m) => m.slug === TEAMS_MODE_SLUG)!;
    expect(isTeamPlay(mergeRules(teams.rules))).toBe(true);
    expect(teams.applicableFormats).toEqual(ALL_FORMATS);
    expect(mergeRules(teams.rules).timer).toEqual({
      kind: 'perItem',
      seconds: 30,
    });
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
      // Aflam and the board games play no quiz, so they fit no format.
      const noQuiz: string[] = [AFLAM_MODE_SLUG, ...BOARD_GAMES];
      expect(mode.applicableFormats.length > 0).toBe(
        !noQuiz.includes(mode.slug),
      );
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
