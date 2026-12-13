import { makePrisma } from '../../../test/kit/mocks';
import { AdminContentStatsService } from './admin-content-stats.service';
import type { IndexedQuestion } from './catalog-index';

const q = (patch: Partial<IndexedQuestion>, n: number): IndexedQuestion[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `q${i}`,
    index: i,
    level: 'EASY',
    kind: 'mcq',
    picture: false,
    text: '',
    ...patch,
  }));

describe('AdminContentStatsService', () => {
  it('counts the indexed catalogue with the admins’ changes, the taxonomy and the rest', async () => {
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
    prisma.$queryRaw.mockResolvedValue([
      {
        status: 'LAB',
        source: 'players',
        aiMade: false,
        quizzes: 2,
        questions: 9,
      },
    ]);
    const index = {
      quizzes: jest.fn().mockResolvedValue([
        {
          id: 'x',
          title: 'X',
          slug: 'topic-x',
          lang: 'ar-EG',
          format: 'MULTIPLE_CHOICE',
          status: 'FEATURED',
          drawCount: 10,
          difficulty: 'MEDIUM',
          categoryId: 'c1',
          subcategoryId: null,
          plays: 3,
          publishedVersion: 2,
          questions: [
            ...q({ level: 'EASY' }, 30),
            ...q({ level: 'HARD', picture: true }, 4),
            ...q({ level: 'MEDIUM', kind: 'typed' }, 2),
          ],
        },
      ]),
    };

    const stats = await new AdminContentStatsService(
      prisma as never,
      index as never,
    ).stats();

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(stats.catalog).toMatchObject({
      quizzes: 1,
      topics: 1,
      questions: 36,
      levels: { EASY: 30, MEDIUM: 2, HARD: 4 },
      pictures: 4,
      removed: 2,
      byAnswerType: [
        { kind: 'mcq', questions: 34 },
        { kind: 'typed', questions: 2 },
      ],
    });
    expect(stats.catalog.byQuiz[0]).toMatchObject({ id: 'x', plays: 3 });
    expect(stats.catalog.byCategory[0]).toMatchObject({
      id: 'c1',
      questions: 36,
    });
    expect(stats.outsideCatalog).toMatchObject({ quizzes: 2, questions: 9 });
  });
});
