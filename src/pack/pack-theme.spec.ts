import {
  ThemeSignals,
  ThemeSubcategory,
  calendarSlug,
  difficultyFor,
  pickTheme,
  seededRandom,
  themeCandidates,
} from './pack-theme';

const sub = (
  slug: string,
  categorySlug = 'cat',
  categoryId = `c-${categorySlug}`,
): ThemeSubcategory => ({
  id: `s-${slug}`,
  categoryId,
  slug,
  categorySlug,
  nameAr: slug,
  nameEn: slug,
});

const TAXONOMY: ThemeSubcategory[] = [
  sub('egyptian-league', 'sports'),
  sub('saudi-league', 'sports'),
  sub('capitals', 'geography'),
  sub('flags', 'geography'),
  sub('space', 'science'),
  sub('quran', 'religion'),
  sub('ramadan', 'holidays'),
  sub('general-knowledge', 'miscellaneous'),
];

const DENY = ['quran'];

const base = (over: Partial<ThemeSignals> = {}): ThemeSignals => ({
  plays: [],
  recentThemes: [],
  available: Object.fromEntries(TAXONOMY.map((s) => [s.id, 5])),
  calendar: { hijriMonth: 3, hijriDay: 10 },
  ...over,
});

describe('themeCandidates', () => {
  it('never offers denied, recent or empty subcategories', () => {
    const list = themeCandidates(
      TAXONOMY,
      base({
        recentThemes: ['s-capitals'],
        available: { ...base().available, 's-space': 0 },
      }),
      'seed',
      DENY,
    );
    const slugs = list.map((c) => c.slug);
    expect(slugs).not.toContain('quran');
    expect(slugs).not.toContain('capitals');
    expect(slugs).not.toContain('space');
    expect(list.length).toBeGreaterThan(0);
    expect(list.length).toBeLessThanOrEqual(6);
  });

  it('ranks what the player plays first and adds exploration and an anchor', () => {
    const list = themeCandidates(
      TAXONOMY,
      base({
        plays: [
          {
            subcategoryId: 's-egyptian-league',
            plays: 12,
            correct: 60,
            total: 100,
          },
          { subcategoryId: 's-flags', plays: 2, correct: 10, total: 20 },
        ],
      }),
      'seed',
      DENY,
    );
    expect(list[0].slug).toBe('egyptian-league');
    expect(list[0].kind).toBe('affinity');
    expect(list[0].accuracy).toBeCloseTo(0.6);
    expect(list.filter((c) => c.kind === 'exploration')).toHaveLength(2);
    expect(list.some((c) => c.kind === 'general')).toBe(true);
    const ids = list.map((c) => c.subcategoryId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('anchors on the holiday subcategory during Ramadan', () => {
    const list = themeCandidates(
      TAXONOMY,
      base({ calendar: { hijriMonth: 9, hijriDay: 5 } }),
      'seed',
      DENY,
    );
    const anchor = list.find((c) => c.kind === 'calendar');
    expect(anchor?.slug).toBe('ramadan');
    expect(list[0].slug).toBe('ramadan');
  });

  it('respects a category constraint', () => {
    const list = themeCandidates(
      TAXONOMY,
      base({ categoryId: 'c-geography' }),
      'seed',
      DENY,
    );
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((c) => c.categorySlug === 'geography')).toBe(true);
  });

  it('is deterministic for a seed and varies across seeds', () => {
    const a = themeCandidates(TAXONOMY, base(), 'one', DENY);
    const b = themeCandidates(TAXONOMY, base(), 'one', DENY);
    expect(a).toEqual(b);
    const seeds = ['a', 'b', 'c', 'd', 'e', 'f'];
    const firsts = new Set(
      seeds.map(
        (s) => pickTheme(themeCandidates(TAXONOMY, base(), s, DENY))?.slug,
      ),
    );
    expect(firsts.size).toBeGreaterThan(1);
  });

  it('returns nothing when the catalogue is empty', () => {
    expect(
      themeCandidates(TAXONOMY, base({ available: {} }), 'seed', DENY),
    ).toEqual([]);
    expect(pickTheme([])).toBeNull();
  });
});

describe('helpers', () => {
  it('maps the calendar to holidays', () => {
    expect(calendarSlug({ hijriMonth: 9, hijriDay: 1 })).toBe('ramadan');
    expect(calendarSlug({ hijriMonth: 10, hijriDay: 2 })).toBe('eid');
    expect(calendarSlug({ hijriMonth: 12, hijriDay: 11 })).toBe('eid');
    expect(calendarSlug({ hijriMonth: 12, hijriDay: 20 })).toBeNull();
    expect(calendarSlug({ hijriMonth: null, hijriDay: null })).toBeNull();
  });

  it('derives difficulty from accuracy', () => {
    expect(difficultyFor(null)).toBe('MEDIUM');
    expect(difficultyFor(0.9)).toBe('HARD');
    expect(difficultyFor(0.6)).toBe('MEDIUM');
    expect(difficultyFor(0.3)).toBe('EASY');
  });

  it('seeded random is stable and in range', () => {
    const a = seededRandom('x');
    const b = seededRandom('x');
    const xs = Array.from({ length: 5 }, () => a());
    expect(xs).toEqual(Array.from({ length: 5 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });
});
