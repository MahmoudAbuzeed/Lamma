import { PrismaClient } from '@prisma/client';
import { verifyCatalog } from '../../prisma/verify-catalog';
import { loadCatalog } from './catalog';

jest.mock('./catalog', () => ({
  ...jest.requireActual('./catalog'),
  loadCatalog: jest.fn(),
}));

describe('published bank verification', () => {
  const doc = {
    format: 'MULTIPLE_CHOICE',
    items: [{ id: 'one', difficulty: 'EASY', prompt: { text: 'Question' } }],
  };
  let findMany: jest.Mock;
  let findUnique: jest.Mock;
  let prisma: PrismaClient;

  beforeEach(() => {
    (loadCatalog as jest.Mock).mockReturnValue([
      {
        slug: 'topic-first',
        file: { format: 'MULTIPLE_CHOICE', drawCount: 10 },
        doc,
      },
    ]);
    findMany = jest.fn().mockResolvedValue([
      {
        id: 'quiz',
        format: 'MULTIPLE_CHOICE',
        drawCount: 10,
        itemCount: 1,
        publishedVersion: 4,
      },
    ]);
    findUnique = jest.fn().mockResolvedValue({ doc, itemCount: 1 });
    prisma = {
      quiz: { findMany },
      quizVersion: { findUnique },
    } as unknown as PrismaClient;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('checks the published document through read-only database methods', async () => {
    await expect(verifyCatalog(prisma)).resolves.toBeUndefined();
    expect(findUnique).toHaveBeenCalledWith({
      where: { quizId_version: { quizId: 'quiz', version: 4 } },
      select: { doc: true, itemCount: true },
    });
  });

  it('rejects stale content even when the item count is unchanged', async () => {
    findUnique.mockResolvedValue({
      doc: { ...doc, items: [{ ...doc.items[0], prompt: { text: 'Old' } }] },
      itemCount: 1,
    });
    await expect(verifyCatalog(prisma)).rejects.toThrow(
      'published bank differs',
    );
  });

  it.each([[], [{ id: 'first' }, { id: 'second' }]])(
    'rejects missing or duplicate seeded quiz rows',
    async (...rows) => {
      findMany.mockResolvedValue(rows);
      await expect(verifyCatalog(prisma)).rejects.toThrow(
        'expected one seeded quiz',
      );
      expect(findUnique).not.toHaveBeenCalled();
    },
  );

  it('rejects an empty catalogue', async () => {
    (loadCatalog as jest.Mock).mockReturnValue([]);
    await expect(verifyCatalog(prisma)).rejects.toThrow('No question banks');
    expect(findMany).not.toHaveBeenCalled();
  });
});
