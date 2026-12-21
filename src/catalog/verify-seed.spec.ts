import { PrismaClient } from '@prisma/client';
import { verifyCatalog } from '../../prisma/verify-catalog';
import { loadCatalog } from './catalog';

jest.mock('./catalog', () => ({
  ...jest.requireActual('./catalog'),
  loadCatalog: jest.fn(),
}));
// The entries here are bare: the seed's checks are not what is under test.
const check = jest.fn((): string[] => []);
jest.mock('../../prisma/catalog-check', () => ({
  catalogCheck: () => ({ kept: {}, check }),
}));

describe('published bank verification', () => {
  const doc = {
    format: 'MULTIPLE_CHOICE',
    items: [{ id: 'one', difficulty: 'EASY', prompt: { text: 'Question' } }],
  };
  let findMany: jest.Mock;
  let findUnique: jest.Mock;
  let edits: jest.Mock;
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
    edits = jest.fn().mockResolvedValue([]);
    prisma = {
      quiz: { findMany },
      quizVersion: { findUnique },
      catalogQuestionEdit: { findMany: edits },
    } as unknown as PrismaClient;
    check.mockReset().mockReturnValue([]);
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

  it('reads back premium packs and reports the current admin setting', async () => {
    const [bank] = loadCatalog('');
    (loadCatalog as jest.Mock).mockReturnValue([
      bank,
      { ...bank, slug: 'party', file: { ...bank.file, premium: true } },
    ]);
    findMany.mockResolvedValueOnce([
      {
        id: 'party',
        format: 'MULTIPLE_CHOICE',
        drawCount: 10,
        itemCount: 1,
        publishedVersion: 1,
        status: 'FEATURED',
        isPremium: false,
      },
    ]);
    await verifyCatalog(prisma);
    expect(findMany).toHaveBeenCalledWith({
      where: { tags: { has: 'catalog:party' } },
      select: expect.objectContaining({ status: true, isPremium: true }),
    });
    expect(console.log).toHaveBeenCalledWith(
      'party: 1 questions, published v1, status=FEATURED, premium=false',
    );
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

  describe('a bank whose questions admins changed', () => {
    const two = {
      ...doc,
      items: [
        ...doc.items,
        { id: 'two', difficulty: 'HARD', prompt: { text: 'Silly' } },
      ],
    };
    beforeEach(() => {
      (loadCatalog as jest.Mock).mockReturnValue([
        {
          slug: 'topic-first',
          file: { format: 'MULTIPLE_CHOICE', drawCount: 10 },
          doc: two,
          media: [],
        },
      ]);
      edits.mockResolvedValue([
        { itemId: 'two', removed: true, item: null, policyKept: [] },
      ]);
    });

    it('is compared with the files and those changes, as the seed publishes it', async () => {
      await expect(verifyCatalog(prisma)).resolves.toBeUndefined();
      expect(edits).toHaveBeenCalledWith(
        expect.objectContaining({ where: { slug: 'topic-first' } }),
      );
      expect(check).toHaveBeenCalled();
    });

    it('is stale when it still has a question an admin removed', async () => {
      findMany.mockResolvedValue([
        {
          id: 'quiz',
          format: 'MULTIPLE_CHOICE',
          drawCount: 10,
          itemCount: 2,
          publishedVersion: 4,
        },
      ]);
      findUnique.mockResolvedValue({ doc: two, itemCount: 2 });
      await expect(verifyCatalog(prisma)).rejects.toThrow(
        'published bank differs',
      );
    });

    it('is stale when the seed could not publish it', async () => {
      check.mockReturnValue(['too few HARD']);
      await expect(verifyCatalog(prisma)).rejects.toThrow(
        "the seed keeps the database's version",
      );
    });
  });

  it('rejects an empty catalogue', async () => {
    (loadCatalog as jest.Mock).mockReturnValue([]);
    await expect(verifyCatalog(prisma)).rejects.toThrow('No question banks');
    expect(findMany).not.toHaveBeenCalled();
  });
});
