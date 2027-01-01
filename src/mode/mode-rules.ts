import type { Difficulty, QuizFormat } from '@prisma/client';

export type TimerKind = 'quiz' | 'perItem' | 'none';
export type OrderKind = 'free' | 'forced' | 'random';
export type HintsKind = 'always' | 'afterSeconds' | 'never';

export interface ScoringConfig {
  basePoints: number;
  difficultyMult: Record<Difficulty, number>;
  /** speedMult = minFraction + (1 - minFraction) * (1 - t/T)^exponent */
  speed: { minFraction: number; exponent: number };
  /** +perStep per correct answer once streak >= startAt, capped at cap. */
  streak: { startAt: number; perStep: number; cap: number };
  wrongPenalty: number;
}

export interface ModeRules {
  version: 1;
  timer: { kind: TimerKind; seconds: number };
  order: OrderKind;
  minefield: { enabled: boolean; lives: number };
  hints: HintsKind;
  hintDelaySec: number;
  showWrongInRed: boolean;
  giveUpAllowed: boolean;
  revealAtEnd: boolean;
  scoring: ScoringConfig;
  wager: { enabled: boolean; min: number; max: number };
  team: TeamRules;
  buzzer: { enabled: boolean; lockoutAfterWrong: boolean };
  suddenDeath: boolean;
  bingo: { enabled: boolean; size: number };
  /** Distance inputs: full points inside tolerance, linear decay to 0 at 3x. */
  tolerance: {
    sliderPct: number;
    mapKm: number;
    /**
     * A dropped pin scores by how near it is, down to 0 at this distance
     * (`closenessFromPin`). An item's `tolerance.km` shortens it, for a
     * question about one country.
     */
    mapReachKm?: number;
  };
  /**
   * Hosted party: the host referees instead of playing, each player spends
   * the confidence values 1..N once, REVEAL waits for the host, and a voted
   * finale question with a free wager closes the match.
   */
  party: PartyRules;
  /**
   * Aflam (أفلام): two teams take turns; the other team names a film in
   * secret to one player, who acts it on camera without a word while their
   * own team guesses. Live only, with no quiz behind it.
   */
  aflam: AflamRules;
  /**
   * How the players answer choice questions, chosen by the host for the whole
   * match (0.41.0). Set per match by the start options; missing is `choices`.
   */
  answerWay?: AnswerWay;
  /**
   * `tiles`: a client covers the question's picture with tiles and lifts them
   * evenly over the question's time. What is lifted earns less, which is the
   * speed score, so the server needs to know nothing of it. Missing is shown.
   */
  pictureCover?: 'tiles';
  /**
   * A game with no quiz: the server deals a board (two cards, two photos, a
   * table of closed cards) and judges every move on it. Official modes only,
   * and missing in every mode that asks questions.
   */
  board?: BoardRules;
}

/** The games the board engine plays; each is the slug of its mode. */
export const BOARD_GAMES = [
  'quick-eye',
  'spot-the-difference',
  'memory-pairs',
  'draw-and-guess',
] as const;
export type BoardGame = (typeof BOARD_GAMES)[number];

export interface BoardRules {
  game: BoardGame;
  /**
   * How long the game is: `quick-eye` the points that win it,
   * `spot-the-difference` the photos played, `memory-pairs` the pairs on the
   * table, `draw-and-guess` the fewest drawings (everyone draws as often).
   */
  target: number;
  /** Seconds on one board: a pair of cards, a photo, a player's turn. */
  playSeconds: number;
  /** Seconds the outcome of a board stays on screen. */
  resultSeconds: number;
}

/** How long a game with no quiz is, chosen by the host in words. */
export const BOARD_LENGTHS = ['SHORT', 'NORMAL', 'LONG'] as const;
export type BoardLength = (typeof BOARD_LENGTHS)[number];

export const isBoardLength = (v: unknown): v is BoardLength =>
  BOARD_LENGTHS.includes(v as BoardLength);

export const BOARD_TARGETS: Record<BoardGame, Record<BoardLength, number>> = {
  'quick-eye': { SHORT: 5, NORMAL: 10, LONG: 15 },
  'spot-the-difference': { SHORT: 2, NORMAL: 3, LONG: 5 },
  'memory-pairs': { SHORT: 6, NORMAL: 8, LONG: 10 },
  'draw-and-guess': { SHORT: 4, NORMAL: 8, LONG: 12 },
};

/** The rules of one board game at the length its host chose. */
export function withBoardLength(
  rules: ModeRules,
  length: BoardLength | null | undefined,
): ModeRules {
  if (!rules.board || !length) return rules;
  return {
    ...rules,
    board: {
      ...rules.board,
      target: BOARD_TARGETS[rules.board.game][length],
    },
  };
}

/**
 * `choices`: a tap on one. `typing`: a client hides the choices of a question
 * whose choices are all words, and the player types the answer; it still sends
 * the `optionId` the text names, so the wire and the scoring do not change.
 */
export type AnswerWay = 'choices' | 'typing';

/**
 * How a team answers. `each` (also what a missing key means): players sit on
 * teams of `size` and answer alone; a team's score is the sum of its members'.
 * `captain`: two teams the room forms in the lobby, each giving one answer per
 * question. Every member suggests, only teammates see it, and the captain
 * locks the team's answer; `size` is not read.
 */
export type TeamAnswer = 'each' | 'captain';

export interface TeamRules {
  enabled: boolean;
  size: number;
  answer?: TeamAnswer;
}

export const TEAM_ANSWERS: readonly TeamAnswer[] = ['each', 'captain'];
export const TEAMS_MODE_SLUG = 'teams';
/** Read with `isExplicitlyEnabled`: a database that was never seeded keeps it off. */
export const TEAM_PLAY_FLAG = 'team_play';

/** Two teams that each give one answer (`team.answer: 'captain'`). */
export function isTeamPlay(rules: ModeRules): boolean {
  return (
    rules.team.enabled &&
    rules.team.answer === 'captain' &&
    !rules.aflam.enabled
  );
}

export interface AflamRules {
  enabled: boolean;
  /** Points a team needs; the match ends once both teams have had as many turns. */
  targetScore: number;
  /** How long the other team has to name the title before the server does. */
  pickSeconds: number;
  actSeconds: number;
  resultSeconds: number;
  /** Guessers are told the kind, the origin and the number of words. */
  hints: boolean;
}

export const DEFAULT_AFLAM: AflamRules = {
  enabled: false,
  targetScore: 10,
  pickSeconds: 45,
  actSeconds: 120,
  resultSeconds: 8,
  hints: true,
};

export const AFLAM_MODE_SLUG = 'aflam';

/**
 * How a party match is paced. `referee` (also what a missing key means) is the
 * flow described on `ModeRules.party`. `table` is the one a group plays around
 * a table: answers are
 * shown to players who have sent theirs, LOCKED waits for the host to show the
 * answer, a LEADERBOARD follows every item, the host may correct their own
 * row, and the finale bets are shown before the last question.
 */
export type PartyFlow = 'referee' | 'table';

export interface PartyRules {
  enabled: boolean;
  hostPlays: boolean;
  uniquePicks: boolean;
  /** Safety timeout of the host-paced phases. */
  reviewSeconds: number;
  finale: {
    enabled: boolean;
    voteSeconds: number;
    wagerSeconds: number;
    /**
     * The finale bets a player may place, and the only ones (0.37.0). The
     * answer wins or loses the bet, and so does staying silent.
     */
    bets: number[];
  };
  /** Set per match by the start options; stored modes leave it out. */
  flow?: PartyFlow;
}

export function isTable(rules: ModeRules): boolean {
  return rules.party.enabled && rules.party.flow === 'table';
}

export const DEFAULT_PARTY: PartyRules = {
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
};

export const DEFAULT_SCORING: ScoringConfig = {
  basePoints: 1000,
  difficultyMult: { EASY: 1, MEDIUM: 1.25, HARD: 1.5, EXPERT: 2 },
  speed: { minFraction: 0.5, exponent: 1 },
  streak: { startAt: 3, perStep: 0.1, cap: 0.5 },
  wrongPenalty: 0,
};

export const DEFAULT_RULES: ModeRules = {
  version: 1,
  timer: { kind: 'quiz', seconds: 300 },
  order: 'free',
  minefield: { enabled: false, lives: 1 },
  hints: 'always',
  hintDelaySec: 0,
  showWrongInRed: true,
  giveUpAllowed: true,
  revealAtEnd: true,
  scoring: DEFAULT_SCORING,
  wager: { enabled: false, min: 0, max: 1000 },
  team: { enabled: false, size: 2 },
  buzzer: { enabled: false, lockoutAfterWrong: true },
  suddenDeath: false,
  bingo: { enabled: false, size: 5 },
  tolerance: { sliderPct: 5, mapKm: 100 },
  party: DEFAULT_PARTY,
  aflam: DEFAULT_AFLAM,
};

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export function mergeRules(partial: DeepPartial<ModeRules> = {}): ModeRules {
  const base = DEFAULT_RULES;
  const { board, ...rest } = partial;
  return {
    ...base,
    ...rest,
    version: 1,
    timer: { ...base.timer, ...partial.timer },
    minefield: { ...base.minefield, ...partial.minefield },
    scoring: {
      ...base.scoring,
      ...partial.scoring,
      difficultyMult: {
        ...base.scoring.difficultyMult,
        ...partial.scoring?.difficultyMult,
      },
      speed: { ...base.scoring.speed, ...partial.scoring?.speed },
      streak: { ...base.scoring.streak, ...partial.scoring?.streak },
    },
    wager: { ...base.wager, ...partial.wager },
    team: { ...base.team, ...partial.team },
    buzzer: { ...base.buzzer, ...partial.buzzer },
    bingo: { ...base.bingo, ...partial.bingo },
    tolerance: { ...base.tolerance, ...partial.tolerance },
    party: {
      ...base.party,
      ...partial.party,
      finale: {
        ...base.party.finale,
        ...partial.party?.finale,
        bets: (partial.party?.finale?.bets ?? base.party.finale.bets).filter(
          (b): b is number => typeof b === 'number',
        ),
      },
    },
    aflam: { ...base.aflam, ...partial.aflam },
    // Written whole by an official mode: a board has no defaults to fall back to.
    ...(board && { board: board }),
  };
}

export const ALL_FORMATS: QuizFormat[] = [
  'CLASSIC',
  'MULTIPLE_CHOICE',
  'CLICKABLE',
  'PICTURE_CLICK',
  'MAP',
  'GRID',
  'ORDER_UP',
  'SORTABLE',
  'SLIDESHOW',
  'PICTURE_BOX',
];

/** Rule combinations that cannot work together; mirrored in the JSON schema notes. */
export function validateRuleCombination(
  rules: ModeRules,
  formats: QuizFormat[],
): string[] {
  const errors: string[] = [];
  if (rules.wager.enabled && rules.timer.kind !== 'perItem') {
    errors.push('wager requires a per-item timer');
  }
  if (rules.buzzer.enabled && rules.timer.kind !== 'perItem') {
    errors.push('buzzer requires a per-item timer');
  }
  if (rules.bingo.enabled && !formats.every((f) => f === 'CLICKABLE')) {
    errors.push('bingo applies to CLICKABLE quizzes only');
  }
  if (rules.minefield.enabled && rules.minefield.lives < 1) {
    errors.push('minefield lives must be at least 1');
  }
  if (rules.suddenDeath && rules.minefield.enabled) {
    errors.push('suddenDeath and minefield are mutually exclusive');
  }
  if (rules.team.enabled && (rules.team.size < 2 || rules.team.size > 4)) {
    errors.push('team size must be between 2 and 4');
  }
  if (rules.wager.enabled && rules.wager.min < 1) {
    errors.push('wager.min must be at least 1');
  }
  if (rules.wager.enabled && rules.wager.min > rules.wager.max) {
    errors.push('wager.min must be <= wager.max');
  }
  if (rules.party.enabled) {
    if (rules.timer.kind !== 'perItem')
      errors.push('party requires a per-item timer');
    const clashes: Array<[string, boolean]> = [
      ['wager', rules.wager.enabled],
      ['buzzer', rules.buzzer.enabled],
      ['bingo', rules.bingo.enabled],
      ['team', rules.team.enabled],
      ['suddenDeath', rules.suddenDeath],
      ['minefield', rules.minefield.enabled],
    ];
    for (const [name, on] of clashes)
      if (on) errors.push(`party is incompatible with ${name}`);
  }
  if (rules.team.enabled && rules.team.answer === 'captain') {
    if (rules.timer.kind !== 'perItem')
      errors.push('a captain-answer team mode requires a per-item timer');
    const clashes: Array<[string, boolean]> = [
      ['wager', rules.wager.enabled],
      ['buzzer', rules.buzzer.enabled],
      ['bingo', rules.bingo.enabled],
      ['suddenDeath', rules.suddenDeath],
      ['minefield', rules.minefield.enabled],
      ['aflam', rules.aflam.enabled],
    ];
    for (const [name, on] of clashes)
      if (on)
        errors.push(`a captain-answer team mode is incompatible with ${name}`);
  }
  if (rules.aflam.enabled) {
    const clashes: Array<[string, boolean]> = [
      ['party', rules.party.enabled],
      ['wager', rules.wager.enabled],
      ['buzzer', rules.buzzer.enabled],
      ['bingo', rules.bingo.enabled],
      ['suddenDeath', rules.suddenDeath],
      ['minefield', rules.minefield.enabled],
    ];
    for (const [name, on] of clashes)
      if (on) errors.push(`aflam is incompatible with ${name}`);
  }
  if (rules.board) {
    const clashes: Array<[string, boolean]> = [
      ['aflam', rules.aflam.enabled],
      ['party', rules.party.enabled],
      ['wager', rules.wager.enabled],
      ['buzzer', rules.buzzer.enabled],
      ['bingo', rules.bingo.enabled],
      ['team', rules.team.enabled],
      ['suddenDeath', rules.suddenDeath],
      ['minefield', rules.minefield.enabled],
    ];
    for (const [name, on] of clashes)
      if (on) errors.push(`board is incompatible with ${name}`);
  }
  return errors;
}

/**
 * Official modes the pickers leave out, because another one plays the same or because it is
 * not chosen there: Minefield is Sudden Death, the two orders are Classic, Live 5 is Classic
 * in a room, and Showdown has its own queue. Teams is left out for the app versions with no
 * captain's screen: one that has it asks for `GET /modes/teams` and adds it to its own list.
 * They still play by slug or id, so stored matches, rooms and scores keep working.
 */
export const UNLISTED_MODE_SLUGS: readonly string[] = [
  'minefield',
  'forced-order',
  'random-order',
  'live-5',
  'showdown',
  TEAMS_MODE_SLUG,
  // Games: each is opened from its own card (`src/games/games.ts`).
  'where-is-it',
  'hidden-picture',
  ...BOARD_GAMES,
];

export interface OfficialMode {
  slug: string;
  name: string;
  description: string;
  rules: DeepPartial<ModeRules>;
  applicableFormats: QuizFormat[];
}

export const OFFICIAL_MODES: OfficialMode[] = [
  {
    slug: 'classic',
    name: 'Classic',
    description: 'Free order, one timer for the whole quiz, hints shown.',
    rules: {},
    applicableFormats: ALL_FORMATS,
  },
  {
    slug: 'minefield',
    name: 'Minefield',
    description: 'One wrong answer ends the quiz.',
    rules: { minefield: { enabled: true, lives: 1 }, showWrongInRed: false },
    applicableFormats: [
      'CLASSIC',
      'CLICKABLE',
      'PICTURE_CLICK',
      'MAP',
      'MULTIPLE_CHOICE',
    ],
  },
  {
    slug: 'forced-order',
    name: 'Forced Order',
    description: 'Answers must be given in sequence.',
    rules: { order: 'forced' },
    applicableFormats: [
      'CLASSIC',
      'CLICKABLE',
      'PICTURE_CLICK',
      'MAP',
      'SLIDESHOW',
      'PICTURE_BOX',
    ],
  },
  {
    slug: 'random-order',
    name: 'Random Order',
    description: 'Items are shuffled every play.',
    rules: { order: 'random' },
    applicableFormats: ALL_FORMATS,
  },
  {
    slug: 'sudden-death',
    name: 'Sudden Death',
    description: 'Ten seconds per item; a wrong answer knocks you out.',
    rules: {
      timer: { kind: 'perItem', seconds: 10 },
      suddenDeath: true,
      hints: 'never',
    },
    applicableFormats: ALL_FORMATS,
  },
  {
    slug: 'speed-run',
    name: 'Speed Run',
    description:
      'The faster the answer, the more points, in the time you chose for a question.',
    rules: {
      timer: { kind: 'perItem', seconds: 5 },
      scoring: { speed: { minFraction: 0.2, exponent: 2 } },
      hints: 'never',
    },
    applicableFormats: [
      'MULTIPLE_CHOICE',
      'CLASSIC',
      'CLICKABLE',
      'PICTURE_CLICK',
      'MAP',
      'SLIDESHOW',
      'PICTURE_BOX',
    ],
  },
  {
    slug: 'wager-party',
    name: 'Wager Party',
    description: 'Bet points on how sure you are before each answer.',
    rules: {
      timer: { kind: 'perItem', seconds: 20 },
      wager: { enabled: true, min: 100, max: 1000 },
    },
    applicableFormats: [
      'MULTIPLE_CHOICE',
      'SLIDESHOW',
      'PICTURE_BOX',
      'CLASSIC',
    ],
  },
  {
    slug: 'buzzer',
    name: 'Buzzer',
    description: 'First to buzz answers; a wrong buzz locks you out.',
    rules: {
      timer: { kind: 'perItem', seconds: 15 },
      buzzer: { enabled: true, lockoutAfterWrong: true },
    },
    applicableFormats: [
      'MULTIPLE_CHOICE',
      'CLASSIC',
      'SLIDESHOW',
      'PICTURE_BOX',
    ],
  },
  {
    slug: 'live-5',
    name: 'Live 5',
    description: 'Five quick multiple-choice questions, ten seconds each.',
    rules: { timer: { kind: 'perItem', seconds: 10 }, hints: 'never' },
    applicableFormats: ['MULTIPLE_CHOICE'],
  },
  {
    slug: 'showdown',
    name: 'Showdown',
    description: 'Head to head: the first correct answer takes the item.',
    rules: { timer: { kind: 'perItem', seconds: 15 }, hints: 'never' },
    applicableFormats: [
      'MULTIPLE_CHOICE',
      'CLASSIC',
      'CLICKABLE',
      'PICTURE_CLICK',
      'MAP',
      'SLIDESHOW',
      'PICTURE_BOX',
    ],
  },
  {
    slug: 'trivia-bingo',
    name: 'Trivia Bingo',
    description: 'Fill a 5x5 card; the first full line wins.',
    rules: {
      timer: { kind: 'quiz', seconds: 240 },
      bingo: { enabled: true, size: 5 },
    },
    applicableFormats: ['CLICKABLE'],
  },
  {
    slug: 'party',
    name: 'Party',
    description: 'Confidence points 1..N, a referee host and a wagered finale.',
    rules: {
      timer: { kind: 'perItem', seconds: 30 },
      party: { enabled: true },
      hints: 'never',
    },
    applicableFormats: ALL_FORMATS,
  },
  {
    slug: TEAMS_MODE_SLUG,
    name: 'Teams',
    description:
      'Two teams: everyone suggests, the captain locks one answer for the team.',
    rules: {
      timer: { kind: 'perItem', seconds: 30 },
      hints: 'never',
      team: { enabled: true, size: 2, answer: 'captain' },
    },
    applicableFormats: ALL_FORMATS,
  },
  {
    slug: AFLAM_MODE_SLUG,
    name: 'Aflam',
    description:
      'Two teams: act a film on camera without a word while your team guesses.',
    rules: {
      timer: { kind: 'none', seconds: 300 },
      hints: 'never',
      // Always two teams; a side holds as many players as the room seats.
      team: { enabled: true, size: 4 },
      aflam: { enabled: true },
    },
    applicableFormats: [],
  },
  {
    slug: 'where-is-it',
    name: 'Where is it?',
    description:
      'Look at the photo and drop a pin on the globe: the nearer, the more points.',
    rules: {
      timer: { kind: 'perItem', seconds: 30 },
      order: 'forced',
      hints: 'never',
      tolerance: { mapReachKm: 3000 },
      // The distance alone decides, so the closest pin always wins the photo.
      scoring: {
        speed: { minFraction: 1, exponent: 1 },
        streak: { startAt: 3, perStep: 0, cap: 0 },
      },
    },
    applicableFormats: ['MAP'],
  },
  {
    slug: 'hidden-picture',
    name: 'Hidden picture',
    description:
      'Tiles lift off a photo one by one: the earlier the right answer, the more points.',
    rules: {
      timer: { kind: 'perItem', seconds: 20 },
      order: 'forced',
      hints: 'never',
      pictureCover: 'tiles',
      scoring: {
        speed: { minFraction: 0.1, exponent: 1 },
        streak: { startAt: 3, perStep: 0, cap: 0 },
      },
    },
    applicableFormats: ['MULTIPLE_CHOICE'],
  },
  {
    slug: 'quick-eye',
    name: 'Quick Eye',
    description:
      'Two cards share exactly one picture: the first to tap it takes the point.',
    rules: {
      timer: { kind: 'none', seconds: 300 },
      hints: 'never',
      board: {
        game: 'quick-eye',
        target: BOARD_TARGETS['quick-eye'].NORMAL,
        playSeconds: 30,
        resultSeconds: 2,
      },
    },
    applicableFormats: [],
  },
  {
    slug: 'spot-the-difference',
    name: 'Spot the difference',
    description:
      'Two photos that look the same but for five things: each one belongs to whoever taps it first.',
    rules: {
      timer: { kind: 'none', seconds: 300 },
      hints: 'never',
      board: {
        game: 'spot-the-difference',
        target: BOARD_TARGETS['spot-the-difference'].NORMAL,
        playSeconds: 90,
        resultSeconds: 6,
      },
    },
    applicableFormats: [],
  },
  {
    slug: 'memory-pairs',
    name: 'Memory',
    description:
      'Turn two cards over: a picture and the riddle it answers are a pair, and a pair plays again.',
    rules: {
      timer: { kind: 'none', seconds: 300 },
      hints: 'never',
      board: {
        game: 'memory-pairs',
        target: BOARD_TARGETS['memory-pairs'].NORMAL,
        playSeconds: 25,
        resultSeconds: 3,
      },
    },
    applicableFormats: [],
  },
  {
    slug: 'draw-and-guess',
    name: 'Draw and guess',
    description:
      'One player draws a secret word and the others type what it is: the sooner, the more points.',
    rules: {
      timer: { kind: 'none', seconds: 300 },
      hints: 'never',
      board: {
        game: 'draw-and-guess',
        target: BOARD_TARGETS['draw-and-guess'].NORMAL,
        playSeconds: 80,
        resultSeconds: 6,
      },
    },
    applicableFormats: [],
  },
];
