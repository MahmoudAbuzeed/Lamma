import { PrismaClient } from '@prisma/client';
import { seedCatalog } from '../../prisma/seed-catalog';
import { loadCatalog } from './catalog';

jest.mock('./catalog', () => ({
  ...jest.requireActual('./catalog'),
  loadCatalog: jest.fn(),
}));

describe('catalog seed ownership guard', () => {
  it('rejects duplicate bank IDs before any database lookup or mutation', async () => {
    (loadCatalog as jest.Mock).mockReturnValue([
      { slug: 'topic-first', doc: { items: [{ id: 'same-question' }] } },
      { slug: 'topic-second', doc: { items: [{ id: 'same-question' }] } },
    ]);
    const findUnique = jest.fn();
    const prisma = { user: { findUnique } } as unknown as PrismaClient;
    await expect(seedCatalog(prisma)).rejects.toThrow('same-question');
    expect(findUnique).not.toHaveBeenCalled();
  });
});
