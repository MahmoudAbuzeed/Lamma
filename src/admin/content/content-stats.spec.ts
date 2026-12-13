import {
  contentStats,
  levelOf,
  type CatalogQuizRow,
  type CategoryRow,
  type ItemGroupRow,
} from './content-stats';

const quiz = (patch: Partial<CatalogQuizRow>): CatalogQuizRow => ({
  id: 'q',
  title: 'Quiz',
  slug: 'quiz',
  lang: 'ar-EG',
  format: 'MULTIPLE_CHOICE',
  status: 'FEATURED',
  drawCount: null,
  categoryId: 'geo',
  subcategoryId: 'capitals',
  plays: 0,
  ...patch,
});

const group = (
  quizId: string,
  level: string,
  n: number,
  patch: Partial<ItemGroupRow> = {},
): ItemGroupRow => ({
  quizId,
  level,
  kind: 'mcq',
  picture: false,
  n,
  ...patch,
});

const categories: CategoryRow[] = [
  {
    id: 'geo',
    slug: 'geography',
    nameAr: 'جغرافيا',
    nameEn: 'Geography',
    subcategories: [
      { id: 'capitals', slug: 'capitals', nameAr: 'عواصم', nameEn: 'Capitals' },
      { id: 'maps', slug: 'maps', nameAr: 'خرايط', nameEn: 'Maps' },
    ],
  },
  {
    id: 'sports',
    slug: 'sports',
    nameAr: 'رياضة',
    nameEn: 'Sports',
    subcategories: [
      { id: 'football', slug: 'football', nameAr: 'كورة', nameEn: 'Football' },
    ],
  },
];

describe('levelOf', () => {
  it('keeps the three levels, plays expert as hard and reads anything else as medium', () => {
    expect(levelOf('EASY')).toBe('EASY');
    expect(levelOf('HARD')).toBe('HARD');
    expect(levelOf('EXPERT')).toBe('HARD');
    expect(levelOf('weird')).toBe('MEDIUM');
  });
});

describe('contentStats', () => {
  const stats = contentStats({
    quizzes: [
      quiz({
        id: 'bank',
        title: 'Capitals bank',
        slug: 'topic-capitals',
        drawCount: 10,
        plays: 7,
      }),
      quiz({
        id: 'map',
        title: 'World map',
        slug: 'world-map',
        format: 'MAP',
        lang: 'en',
        subcategoryId: 'maps',
      }),
      quiz({
        id: 'loose',
        title: 'Loose',
        slug: 'loose',
        categoryId: null,
        subcategoryId: null,
      }),
      quiz({
        id: 'nosub',
        title: 'No sub',
        slug: 'nosub',
        categoryId: 'sports',
        subcategoryId: null,
      }),
      quiz({
        id: 'gone-cat',
        title: 'Gone',
        slug: 'gone',
        categoryId: 'deleted',
        subcategoryId: null,
      }),
    ],
    items: [
      group('bank', 'EASY', 12),
      group('bank', 'MEDIUM', 10),
      group('bank', 'HARD', 6),
      group('bank', 'EXPERT', 2),
      group('bank', 'EASY', 3, { picture: true }),
      group('map', 'MEDIUM', 5, { kind: 'tap_region' }),
      group('loose', 'HARD', 4, { kind: '' }),
      group('nosub', 'EASY', 1, { kind: 'typed' }),
      group('gone-cat', 'EASY', 2, { kind: 'typed' }),
      // A quiz the catalogue no longer lists: not counted.
      group('stray', 'EASY', 99),
    ],
    edits: [
      { slug: 'topic-capitals', removed: true, n: 2 },
      { slug: 'topic-capitals', removed: false, n: 1 },
      { slug: 'world-map', removed: false, n: 3 },
      { slug: 'unknown', removed: true, n: 5 },
    ],
    categories,
    outside: [
      {
        status: 'LAB',
        source: 'players',
        aiMade: false,
        quizzes: 4,
        questions: 40,
      },
      {
        status: 'LAB',
        source: 'players',
        aiMade: true,
        quizzes: 1,
        questions: 8,
      },
      {
        status: 'UNLISTED',
        source: 'ai',
        aiMade: true,
        quizzes: 6,
        questions: 30,
      },
      {
        status: 'FEATURED',
        source: 'house',
        aiMade: false,
        quizzes: 2,
        questions: 20,
      },
    ],
  });
  const { catalog } = stats;

  it('counts each quiz: its levels, pictures, changes and plays', () => {
    const bank = catalog.byQuiz.find((q) => q.id === 'bank')!;
    expect(bank).toMatchObject({
      topic: true,
      drawCount: 10,
      questions: 33,
      levels: { EASY: 15, MEDIUM: 10, HARD: 8 },
      pictures: 3,
      edited: 1,
      removed: 2,
      plays: 7,
    });
    expect(catalog.byQuiz.find((q) => q.id === 'map')).toMatchObject({
      topic: false,
      questions: 5,
      edited: 3,
      removed: 0,
    });
  });

  it('lists the quizzes with the most questions first', () => {
    expect(catalog.byQuiz.map((q) => q.id)).toEqual([
      'bank',
      'map',
      'loose',
      'gone-cat',
      'nosub',
    ]);
  });

  it('adds up the catalogue, its topics and the quizzes played whole', () => {
    expect(catalog).toMatchObject({
      quizzes: 5,
      topics: 1,
      questions: 45,
      levels: { EASY: 18, MEDIUM: 15, HARD: 12 },
      topicBanks: { quizzes: 1, questions: 33 },
      fixedQuizzes: { quizzes: 4, questions: 12 },
      pictures: 3,
      edited: 4,
      removed: 2,
    });
  });

  it('divides it by language, format and answer type, largest first', () => {
    expect(catalog.byLanguage).toEqual([
      { lang: 'ar-EG', quizzes: 4, questions: 40 },
      { lang: 'en', quizzes: 1, questions: 5 },
    ]);
    expect(catalog.byFormat).toEqual([
      { format: 'MULTIPLE_CHOICE', quizzes: 4, questions: 40 },
      { format: 'MAP', quizzes: 1, questions: 5 },
    ]);
    expect(catalog.byAnswerType).toEqual([
      { kind: 'mcq', questions: 33 },
      { kind: 'tap_region', questions: 5 },
      { kind: 'other', questions: 4 },
      { kind: 'typed', questions: 3 },
    ]);
  });

  it('keeps every category in order, empty ones too, with a row for quizzes filed under none', () => {
    expect(
      catalog.byCategory.map((c) => [c.id, c.quizzes, c.topics, c.questions]),
    ).toEqual([
      ['geo', 2, 1, 38],
      ['sports', 1, 0, 1],
      [null, 2, 0, 6],
    ]);
    const geo = catalog.byCategory[0];
    expect(geo.levels).toEqual({ EASY: 15, MEDIUM: 15, HARD: 8 });
    expect(
      geo.subcategories.map((s) => [s.id, s.quizzes, s.questions]),
    ).toEqual([
      ['capitals', 1, 33],
      ['maps', 1, 5],
    ]);
    expect(
      catalog.byCategory[1].subcategories.map((s) => [
        s.id,
        s.nameEn,
        s.questions,
      ]),
    ).toEqual([
      ['football', 'Football', 0],
      [null, 'No subcategory', 1],
    ]);
    expect(catalog.byCategory[2]).toMatchObject({
      nameEn: 'No category',
      subcategories: [],
    });
  });

  it('leaves out the no-category row when every quiz has one', () => {
    const only = contentStats({
      quizzes: [quiz({ id: 'a' })],
      items: [group('a', 'EASY', 1)],
      edits: [],
      categories,
      outside: [],
    });
    expect(only.catalog.byCategory.map((c) => c.id)).toEqual(['geo', 'sports']);
  });

  it('counts the quizzes outside the catalogue by source, status and being AI-made', () => {
    expect(stats.outsideCatalog).toEqual({
      quizzes: 13,
      questions: 98,
      aiMade: { quizzes: 7, questions: 38 },
      bySource: [
        { source: 'house', quizzes: 2, questions: 20 },
        { source: 'ai', quizzes: 6, questions: 30 },
        { source: 'players', quizzes: 5, questions: 48 },
      ],
      byStatus: [
        { status: 'UNLISTED', quizzes: 6, questions: 30 },
        { status: 'LAB', quizzes: 5, questions: 48 },
        { status: 'FEATURED', quizzes: 2, questions: 20 },
      ],
    });
  });

  it('is all zeros on an empty database', () => {
    const empty = contentStats({
      quizzes: [],
      items: [],
      edits: [],
      categories: [],
      outside: [],
    });
    expect(empty.catalog).toMatchObject({
      quizzes: 0,
      questions: 0,
      levels: { EASY: 0, MEDIUM: 0, HARD: 0 },
      byCategory: [],
      byQuiz: [],
    });
    expect(empty.outsideCatalog.bySource.every((s) => s.quizzes === 0)).toBe(
      true,
    );
  });
});
