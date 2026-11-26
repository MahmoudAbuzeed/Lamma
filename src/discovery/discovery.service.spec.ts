import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { makePrisma } from '../../test/kit/mocks';
import { DiscoveryService } from './discovery.service';

function row(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    title: id,
    description: null,
    lang: 'ar-EG',
    format: 'CLASSIC',
    categoryId: null,
    subcategoryId: null,
    tags: [],
    difficulty: 'MEDIUM',
    status: 'LAB',
    itemCount: 3,
    estimatedSeconds: 30,
    coverMediaId: null,
    plays: 0,
    avgScorePct: null,
    ratingSum: 0,
    ratingCount: 0,
    favoritesCount: 0,
    publishedAt: null,
    authorId: 'a1',
    authorName: 'Author',
    authorUsername: 'author',
    authorAvatarUrl: null,
    category: null,
    ...over,
  };
}

const GEOGRAPHY = {
  id: 'c1',
  slug: 'geography',
  nameAr: 'جغرافيا',
  nameEn: 'Geography',
  icon: '🌍',
};

/** The full SQL text of a tagged-template $queryRaw call, nested fragments included. */
function sqlOf(call: unknown[]): { text: string; values: unknown[] } {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  const sql = Prisma.sql(strings, ...values);
  return { text: sql.sql, values: sql.values };
}

function setup() {
  const prisma = makePrisma();
  const service = new DiscoveryService(prisma as any);
  return { service, prisma };
}

describe('DiscoveryService', () => {
  describe('search', () => {
    it.each(['', ' a ', 'x'])(
      'returns nothing for a term shorter than two characters (%j)',
      async (q) => {
        const { service, prisma } = setup();
        expect(await service.search(q, {})).toEqual({
          items: [],
          query: q.trim(),
        });
        expect(prisma.$queryRaw).not.toHaveBeenCalled();
      },
    );

    it('trims and caps the term at 100 characters and the limit at 50', async () => {
      const { service, prisma } = setup();
      const long = `  ${'ب'.repeat(150)}  `;
      const r = await service.search(long, { limit: 500 });
      expect(r.query).toHaveLength(100);
      const { values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(values).toContain('ب'.repeat(100));
      expect(values[values.length - 1]).toBe(50);
    });

    it.each([
      [Number.NaN, 20],
      [-1, 20],
      [0, 20],
      [2.7, 2],
      [Number.POSITIVE_INFINITY, 20],
    ])('turns a malformed limit %p into %p', async (limit, expected) => {
      const { service, prisma } = setup();
      await service.search('cairo', { limit });
      const { values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(values[values.length - 1]).toBe(expected);
    });

    it('defaults to 20 results and passes the filters', async () => {
      const { service, prisma } = setup();
      await service.search('cairo', {
        lang: 'en',
        format: 'MAP',
        categoryId: 'c1',
      });
      const { text, values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(values[values.length - 1]).toBe(20);
      expect(values).toEqual(expect.arrayContaining(['en', 'MAP', 'c1']));
      expect(values).toContainEqual([
        'LAB',
        'CURATOR_PICK',
        'EDITOR_PICK',
        'FEATURED',
      ]);
      expect(text).toContain('similarity');
      expect(values).toContain('%cairo%');
    });

    it('takes several formats at once, or none', async () => {
      const { service, prisma } = setup();
      await service.search('cairo', {
        formats: ['CLASSIC', 'MULTIPLE_CHOICE'],
      });
      const { text, values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(text).toContain('= ANY(');
      expect(values).toContainEqual(['CLASSIC', 'MULTIPLE_CHOICE']);
      await service.search('cairo', { formats: [] });
      expect(sqlOf(prisma.$queryRaw.mock.calls[1]).values).not.toContainEqual(
        [],
      );
    });

    it('nests the author fields into an author object', async () => {
      const { service, prisma } = setup();
      prisma.$queryRaw.mockResolvedValue([row('q1', { score: 0.9 })]);
      const r = await service.search('quiz', {});
      expect(r.items[0]).toMatchObject({
        id: 'q1',
        score: 0.9,
        author: {
          id: 'a1',
          name: 'Author',
          username: 'author',
          avatarUrl: null,
        },
      });
      expect(r.items[0]).not.toHaveProperty('authorId');
      expect(r.items[0]).not.toHaveProperty('authorName');
    });

    it('passes the category object through, null included', async () => {
      const { service, prisma } = setup();
      prisma.$queryRaw.mockResolvedValue([
        row('q1', { categoryId: 'c1', category: GEOGRAPHY }),
        row('q2'),
      ]);
      const r = await service.search('quiz', {});
      expect(r.items[0]).toMatchObject({
        categoryId: 'c1',
        category: GEOGRAPHY,
      });
      expect(r.items[1]).toMatchObject({ categoryId: null, category: null });
    });
  });

  it('every card query selects the category object', async () => {
    const { service, prisma } = setup();
    prisma.user.findUnique.mockResolvedValue({ id: 'a1' });
    prisma.quiz.aggregate.mockResolvedValue({ _count: 0, _sum: {} });
    prisma.$queryRaw.mockResolvedValue([row('q1')]);
    await service.search('quiz', {});
    await service.discover('en', 'EG', 'u1');
    await service.random('en');
    await service.creator('author');
    const texts = prisma.$queryRaw.mock.calls.map(
      (c: unknown[]) => sqlOf(c).text,
    );
    expect(texts).toHaveLength(8);
    for (const text of texts)
      expect(text).toContain(
        'FROM "Category" c WHERE c."id" = q."categoryId") AS "category"',
      );
  });

  describe('discover', () => {
    it('builds featured, popular and new without personal sections', async () => {
      const { service, prisma } = setup();
      prisma.$queryRaw.mockResolvedValue([row('q1')]);
      const r = await service.discover('ar-EG', null);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
      expect(r.featured[0].author.id).toBe('a1');
      expect(r.popular).toHaveLength(1);
      expect(r.new).toHaveLength(1);
      expect(r.nearYou).toEqual([]);
      expect(r.forYou).toEqual([]);
      const featured = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(featured.text).toContain(`q."status" = 'FEATURED'`);
      expect(featured.values).toContain('ar-EG');
    });

    it('adds near-you for a country and for-you for a user', async () => {
      const { service, prisma } = setup();
      prisma.$queryRaw.mockResolvedValue([]);
      await service.discover('en', 'EG', 'u1');
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(5);
      const all = prisma.$queryRaw.mock.calls.map((c: unknown[]) => sqlOf(c));
      const near = all.find((s) => s.text.includes('pu."country"'));
      expect(near?.values).toContain('EG');
      const mine = all.find((s) => s.text.includes('affinity'));
      expect(mine?.values).toContain('u1');
    });
  });

  describe('random', () => {
    it('404s when there is nothing to play', async () => {
      const { service, prisma } = setup();
      prisma.$queryRaw.mockResolvedValue([]);
      await expect(service.random()).rejects.toBeInstanceOf(NotFoundException);
    });

    it('returns one shaped card', async () => {
      const { service, prisma } = setup();
      prisma.$queryRaw.mockResolvedValue([row('q1')]);
      const r = await service.random('en', 'MAP');
      expect(r.id).toBe('q1');
      expect(r.author.username).toBe('author');
      const { values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(values).toEqual(expect.arrayContaining(['en', 'MAP']));
    });

    it('prefers the level, then falls back to any quiz', async () => {
      const { service, prisma } = setup();
      prisma.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([row('q2')]);
      const r = await service.random('en', undefined, 'HARD');
      expect(r.id).toBe('q2');
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
      const first = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(first.values).toEqual(
        expect.arrayContaining([['HARD', 'EXPERT'], 'en']),
      );
      const second = sqlOf(prisma.$queryRaw.mock.calls[1]);
      expect(second.values).not.toEqual(
        expect.arrayContaining([['HARD', 'EXPERT']]),
      );
    });

    it('stops at the first query when the level has a match', async () => {
      const { service, prisma } = setup();
      prisma.$queryRaw.mockResolvedValue([row('q1')]);
      await service.random(undefined, undefined, 'EASY');
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(sqlOf(prisma.$queryRaw.mock.calls[0]).values).toEqual(
        expect.arrayContaining([['EASY']]),
      );
    });
  });

  describe('creator', () => {
    it('404s for an unknown username', async () => {
      const { service, prisma } = setup();
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.creator('ghost')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns the profile, public quizzes and totals', async () => {
      const { service, prisma } = setup();
      prisma.user.findUnique.mockResolvedValue({ id: 'a1', name: 'A' });
      prisma.$queryRaw.mockResolvedValue([row('q1'), row('q2')]);
      prisma.quiz.aggregate.mockResolvedValue({
        _count: 2,
        _sum: { plays: 7, favoritesCount: null },
      });
      const r = await service.creator('author');
      expect(r.id).toBe('a1');
      expect(r.quizzes.map((q) => q.id)).toEqual(['q1', 'q2']);
      expect(r.totals).toEqual({ quizzes: 2, plays: 7, favorites: 0 });
      expect(prisma.quiz.aggregate.mock.calls[0][0].where).toEqual({
        authorId: 'a1',
        status: { in: ['LAB', 'CURATOR_PICK', 'EDITOR_PICK', 'FEATURED'] },
      });
      const { values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
      expect(values).toContain('a1');
      expect(values[values.length - 1]).toBe(50);
    });
  });
});
