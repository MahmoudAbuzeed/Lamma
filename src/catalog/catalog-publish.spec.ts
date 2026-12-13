import { makePrisma } from '../../test/kit/mocks';
import type { QuizDocument } from '../quiz/quiz-document';
import type { CatalogEntry } from './catalog';
import {
  catalogDocFields,
  lockCatalogSlug,
  publishCatalogVersion,
  publishedCatalogDoc,
  stableJson,
} from './catalog-publish';

const doc = (n: number): QuizDocument => ({
  version: 1,
  format: 'MULTIPLE_CHOICE',
  settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
  items: Array.from({ length: n }, (_, i) => ({
    id: `q${i}`,
    prompt: { kind: 'text', text: `Q${i}?` },
    input: {
      kind: 'mcq',
      options: [
        { id: `q${i}a`, text: 'A' },
        { id: `q${i}b`, text: 'B' },
      ],
      correctOptionId: `q${i}a`,
    },
  })),
});

describe('catalogue publishing', () => {
  it('compares documents whatever their key order', () => {
    expect(stableJson({ b: 1, a: [{ d: 2, c: undefined }] })).toBe(
      stableJson({ a: [{ d: 2 }], b: 1 }),
    );
    expect(stableJson({ a: 1 })).not.toBe(stableJson({ a: 2 }));
    expect(stableJson(null)).toBe('null');
  });

  it('counts a bank by its pool and times it by one round', () => {
    const entry = {
      file: { drawCount: 5 },
      doc: doc(40),
    } as unknown as CatalogEntry;
    const fields = catalogDocFields(entry);
    expect(fields.itemCount).toBe(40);
    expect(fields.contentHash).toEqual(expect.any(String));
    const quiz = catalogDocFields({
      file: {},
      doc: doc(40),
    } as unknown as CatalogEntry);
    expect(quiz.estimatedSeconds).toBeGreaterThan(fields.estimatedSeconds);
  });

  it('locks by slug inside the transaction', async () => {
    const prisma = makePrisma();
    await lockCatalogSlug(prisma as never, 'topic-x');
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const [sql, ...values] = (prisma.$executeRaw as jest.Mock).mock.calls[0];
    expect(sql.join('?')).toContain('pg_advisory_xact_lock');
    expect(values).toEqual([72, 'topic-x']);
  });

  it('reads the published document, null before the first', async () => {
    const prisma = makePrisma({
      quiz: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ publishedVersion: 3 }),
      },
      quizVersion: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({ doc: { a: 1 } })
          .mockResolvedValueOnce(null),
      },
    });
    expect(await publishedCatalogDoc(prisma as never, 'z')).toEqual({ a: 1 });
    expect(await publishedCatalogDoc(prisma as never, 'z')).toBeNull();
  });

  it('publishes the draft row and opens the next', async () => {
    const prisma = makePrisma({
      quiz: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ draftVersion: 4 }),
        update: jest.fn(),
      },
      quizVersion: { upsert: jest.fn(), create: jest.fn() },
    });
    const d = doc(3);
    const version = await publishCatalogVersion(prisma as never, 'z', d, {
      itemCount: 3,
    });
    expect(version).toBe(4);
    const upsert = (prisma.quizVersion.upsert as jest.Mock).mock.calls[0][0];
    expect(upsert.where).toEqual({
      quizId_version: { quizId: 'z', version: 4 },
    });
    expect(upsert.update).toMatchObject({
      doc: d,
      itemCount: 3,
      answerKeys: { items: expect.any(Object) },
      publishedAt: expect.any(Date),
    });
    expect(prisma.quizVersion.create).toHaveBeenCalledWith({
      data: { quizId: 'z', version: 5, doc: d, itemCount: 3 },
    });
    expect(prisma.quiz.update).toHaveBeenCalledWith({
      where: { id: 'z' },
      data: { itemCount: 3, publishedVersion: 4, draftVersion: 5 },
    });
  });
});
