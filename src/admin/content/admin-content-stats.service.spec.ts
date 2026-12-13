import { makePrisma } from '../../../test/kit/mocks';
import { AdminContentStatsService } from './admin-content-stats.service';

/** The SQL text of a `$queryRaw` call (a Prisma.Sql or a template). */
const sqlOf = (call: unknown[]): string => {
  const [first] = call as [{ strings?: string[] } | string[]];
  return Array.isArray(first)
    ? first.join('?')
    : (first.strings ?? []).join('?');
};

describe('AdminContentStatsService', () => {
  it('reads the published catalogue, the admins’ changes, the taxonomy and the rest, and adds them up', async () => {
    const prisma = makePrisma({
      catalogQuestionEdit: {
        groupBy: jest
          .fn()
          .mockResolvedValue([
            { slug: 'topic-x', removed: true, _count: { _all: 2 } },
          ]),
      },
      category: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'c1',
            slug: 'misc',
            nameAr: 'منوعات',
            nameEn: 'Miscellaneous',
            subcategories: [],
          },
        ]),
      },
    });
    prisma.$queryRaw.mockImplementation((...call: unknown[]) => {
      const sql = sqlOf(call);
      if (sql.includes('jsonb_array_elements'))
        return Promise.resolve([
          { quizId: 'x', level: 'EASY', kind: 'mcq', picture: false, n: 30 },
          { quizId: 'x', level: 'HARD', kind: 'mcq', picture: true, n: 4 },
        ]);
      if (sql.includes('"User"'))
        return Promise.resolve([
          {
            status: 'LAB',
            source: 'players',
            aiMade: false,
            quizzes: 2,
            questions: 9,
          },
        ]);
      return Promise.resolve([
        {
          id: 'x',
          title: 'X',
          slug: 'topic-x',
          lang: 'ar-EG',
          format: 'MULTIPLE_CHOICE',
          status: 'FEATURED',
          drawCount: 10,
          categoryId: 'c1',
          subcategoryId: null,
          plays: 3,
        },
      ]);
    });

    const stats = await new AdminContentStatsService(prisma as never).stats();

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
    expect(stats.catalog).toMatchObject({
      quizzes: 1,
      topics: 1,
      questions: 34,
      levels: { EASY: 30, MEDIUM: 0, HARD: 4 },
      pictures: 4,
      removed: 2,
    });
    expect(stats.catalog.byCategory[0]).toMatchObject({
      id: 'c1',
      questions: 34,
    });
    expect(stats.outsideCatalog).toMatchObject({ quizzes: 2, questions: 9 });
    expect(prisma.catalogQuestionEdit.groupBy).toHaveBeenCalledWith({
      by: ['slug', 'removed'],
      _count: { _all: true },
    });
  });
});
