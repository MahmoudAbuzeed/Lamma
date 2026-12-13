import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { makePrisma } from '../../../test/kit/mocks';
import { JsonSchemaService } from '../../common/schema/json-schema.service';
import type { Item } from '../../quiz/quiz-document';
import { AdminQuestionService } from './admin-question.service';
import { CatalogFiles } from './catalog-files';

const SLUG = 'topic-spec';
const LEVELS = ['EASY', 'EASY', 'MEDIUM', 'MEDIUM', 'HARD'] as const;

const question = (i: number, text = `السؤال رقم ${i}؟`): Item => ({
  id: `q${i}`,
  prompt: { kind: 'text', text },
  input: {
    kind: 'mcq',
    options: [1, 2, 3, 4].map((n) => ({ id: `q${i}o${n}`, text: `خيار ${n}` })),
    correctOptionId: `q${i}o1`,
  },
  difficulty: LEVELS[i % LEVELS.length],
});

const ITEMS = Array.from({ length: 32 }, (_, i) => question(i));

describe('AdminQuestionService', () => {
  let root: string;
  let prisma: ReturnType<typeof makePrisma>;
  let audit: { log: jest.Mock };
  let svc: AdminQuestionService;
  let rows: any[];
  let published: unknown;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'lamma-questions-'));
    mkdirSync(join(root, 'content', 'catalog', SLUG), { recursive: true });
    writeFileSync(
      join(root, 'content', 'catalog', SLUG, 'quiz.json'),
      JSON.stringify({
        title: 'Spec bank',
        lang: 'ar-EG',
        format: 'MULTIPLE_CHOICE',
        category: 'miscellaneous',
        difficulty: 'MEDIUM',
        status: 'LAB',
        drawCount: 10,
        doc: {
          version: 1,
          format: 'MULTIPLE_CHOICE',
          settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
          items: ITEMS,
        },
      }),
    );
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  beforeEach(() => {
    rows = [];
    published = null;
    prisma = makePrisma({
      quiz: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'quiz-1',
          title: 'Spec bank',
          format: 'MULTIPLE_CHOICE',
          drawCount: 10,
          tags: ['topic', `catalog:${SLUG}`],
          status: 'LAB',
        }),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ publishedVersion: 1, draftVersion: 2 }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'quiz-1',
            title: 'Spec bank',
            format: 'MULTIPLE_CHOICE',
            drawCount: 10,
            difficulty: 'MEDIUM',
            tags: [`catalog:${SLUG}`],
          },
        ]),
        update: jest.fn(),
      },
      quizVersion: {
        findUnique: jest.fn(() => Promise.resolve({ doc: published })),
        upsert: jest.fn(),
        create: jest.fn(),
      },
      catalogQuestionEdit: {
        findMany: jest.fn(() => Promise.resolve(rows)),
        upsert: jest.fn(({ create }) =>
          Promise.resolve({
            ...create,
            id: 'edit-1',
            updatedAt: new Date(),
            editedBy: { id: 'admin', name: 'Admin' },
          }),
        ),
        delete: jest.fn(),
      },
      mediaAsset: { findMany: jest.fn().mockResolvedValue([]) },
    });
    audit = { log: jest.fn() };
    svc = new AdminQuestionService(
      prisma as never,
      audit as never,
      { urlFor: jest.fn().mockResolvedValue('') } as never,
      new JsonSchemaService(),
      CatalogFiles.at(root),
    );
  });

  const code = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e: any) {
      return [e.getStatus(), e.getResponse().code, e.getResponse().errors];
    }
    throw new Error('expected a refusal');
  };

  describe('an edit', () => {
    it('stores the row, publishes the next version and logs it', async () => {
      const res = await svc.edit('admin', 'quiz-1', 'q3', {
        item: { ...question(3, 'سؤال جديد؟'), id: 'other' },
        reason: ' clearer ',
      });
      expect(res.publishedVersion).toBe(2);
      expect(res.question).toMatchObject({
        index: 3,
        item: { id: 'q3', prompt: { text: 'سؤال جديد؟' } },
        edit: { removed: false, reason: 'clearer', setAside: false },
      });
      const upsert = (prisma.catalogQuestionEdit.upsert as jest.Mock).mock
        .calls[0][0];
      expect(upsert.create).toMatchObject({
        slug: SLUG,
        itemId: 'q3',
        removed: false,
        original: ITEMS[3],
        editedById: 'admin',
      });
      expect(prisma.$executeRaw).toHaveBeenCalled();
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.question.edit',
          resourceId: 'quiz-1',
          metadata: expect.objectContaining({ before: 'files', itemId: 'q3' }),
        }),
      );
    });

    it('is refused outside the catalogue, for a gone quiz or question', async () => {
      (prisma.quiz.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'p',
        tags: [],
        status: 'LAB',
      });
      expect(
        await code(svc.edit('a', 'p', 'q1', { item: question(1) })),
      ).toEqual([409, 'NOT_CATALOG_QUIZ', undefined]);
      (prisma.quiz.findUnique as jest.Mock).mockResolvedValueOnce({
        tags: [`catalog:${SLUG}`],
        status: 'REMOVED',
      });
      expect(
        (await code(svc.edit('a', 'r', 'q1', { item: question(1) })))[1],
      ).toBe('QUIZ_NOT_FOUND');
      (prisma.quiz.findUnique as jest.Mock).mockResolvedValueOnce({
        tags: ['catalog:not-in-files'],
        status: 'LAB',
      });
      expect(
        (await code(svc.edit('a', 'x', 'q1', { item: question(1) })))[1],
      ).toBe('QUIZ_NOT_FOUND');
      expect(
        (await code(svc.edit('a', 'quiz-1', 'nope', { item: question(1) })))[1],
      ).toBe('QUESTION_NOT_FOUND');
      expect(
        (
          await code(
            svc.edit('a', 'quiz-1', 'q'.repeat(200), { item: question(1) }),
          )
        )[1],
      ).toBe('QUESTION_NOT_FOUND');
    });

    it('keeps the pictures and the content rules', async () => {
      expect(
        (
          await code(
            svc.edit('a', 'quiz-1', 'q1', {
              item: {
                ...question(1),
                prompt: { kind: 'image', mediaId: 'p1' },
              },
            }),
          )
        )[1],
      ).toBe('QUESTION_PICTURES_FIXED');
      const [, blocked, errors] = await code(
        svc.edit('a', 'quiz-1', 'q1', { item: question(1, 'من هو زيوس؟') }),
      );
      expect(blocked).toBe('CONTENT_POLICY');
      expect(errors[0]).toMatchObject({ path: 'prompt.text', term: 'زيوس' });
      const church = question(1, 'في أي مدينة توجد كنيسة نوتردام؟');
      expect(
        (await code(svc.edit('a', 'quiz-1', 'q1', { item: church })))[1],
      ).toBe('CONTENT_NEEDS_READING');
      const kept = await svc.edit('a', 'quiz-1', 'q1', {
        item: church,
        keep: true,
      });
      expect(kept.question.edit?.policyKept).toEqual(['other_religion:كنيسة']);
    });

    it('is refused when the bank would no longer seed', async () => {
      const [status, c, errors] = await code(
        svc.edit('a', 'quiz-1', 'q2', {
          item: question(2, ITEMS[4].prompt.text),
        }),
      );
      expect([status, c]).toEqual([400, 'INVALID_DOCUMENT']);
      expect(errors.join(' ')).toContain('asks the same question');
      expect(errors.join(' ')).not.toContain(SLUG);
    });

    it('written as the files have it drops the row', async () => {
      rows = [
        {
          id: 'edit-9',
          itemId: 'q5',
          removed: false,
          item: question(5, 'قديم؟'),
          policyKept: [],
        },
      ];
      const res = await svc.edit('a', 'quiz-1', 'q5', { item: ITEMS[5] });
      expect(res.question.edit).toBeNull();
      expect(prisma.catalogQuestionEdit.delete).toHaveBeenCalledWith({
        where: { id: 'edit-9' },
      });
    });
  });

  describe('a removal and a restore', () => {
    it('removes a question, and refuses a pool below the least', async () => {
      const res = await svc.remove('a', 'quiz-1', 'q7', 'silly');
      expect(res.question).toMatchObject({
        index: null,
        edit: { removed: true, reason: 'silly' },
      });
      const doc = (prisma.quizVersion.upsert as jest.Mock).mock.calls[0][0]
        .update.doc;
      expect(doc.items.map((i: Item) => i.id)).not.toContain('q7');
      rows = [{ id: 'e', itemId: 'q7', removed: true, policyKept: [] }];
      expect((await code(svc.remove('a', 'quiz-1', 'q8')))[1]).toBe(
        'INVALID_DOCUMENT',
      );
    });

    it('restores, and publishes nothing when the document is unchanged', async () => {
      rows = [{ id: 'e', itemId: 'q7', removed: true, policyKept: [] }];
      const res = await svc.restore('a', 'quiz-1', 'q7');
      expect(res.question).toMatchObject({ index: 7, edit: null });
      expect(prisma.catalogQuestionEdit.delete).toHaveBeenCalled();
      rows = [];
      published = (prisma.quizVersion.upsert as jest.Mock).mock.calls[0][0]
        .update.doc;
      const none = await svc.restore('a', 'quiz-1', 'q7');
      expect(none.publishedVersion).toBeNull();
    });
  });

  describe('search', () => {
    it('reads published questions with their edits and pictures', async () => {
      (prisma.$queryRaw as jest.Mock)
        .mockResolvedValueOnce([
          {
            quizId: 'quiz-1',
            quizTitle: 'Spec bank',
            slug: SLUG,
            format: 'MULTIPLE_CHOICE',
            drawCount: 10,
            item: { ...ITEMS[1], prompt: { kind: 'image', mediaId: 'p1' } },
            index: 1,
            total: 1,
          },
        ])
        .mockResolvedValueOnce([
          {
            quizId: 'quiz-1',
            media: [{ id: 'p1', assetId: 'cat-commons-x', kind: 'image' }],
          },
        ]);
      (prisma.catalogQuestionEdit.findMany as jest.Mock).mockResolvedValueOnce([
        {
          slug: SLUG,
          itemId: 'q1',
          removed: false,
          item: ITEMS[1],
          original: ITEMS[1],
          policyKept: [],
          reason: null,
          updatedAt: new Date(),
          editedBy: null,
        },
      ]);
      (prisma.mediaAsset.findMany as jest.Mock).mockResolvedValueOnce([
        { id: 'cat-commons-x', s3Key: 'k', variants: { '800': 'k800' } },
      ]);
      const res = await svc.search({
        q: 'سؤال',
        difficulty: 'HARD',
        state: 'edited',
      });
      expect(res).toMatchObject({ total: 1, page: 0, pageSize: 30 });
      expect(res.items[0]).toMatchObject({
        bank: true,
        pictures: [{ id: 'p1', assetId: 'cat-commons-x', url: null }],
        edit: { setAside: true },
      });
    });

    it('filters removed questions by quiz, level and words', async () => {
      (prisma.catalogQuestionEdit.findMany as jest.Mock).mockResolvedValueOnce(
        [3, 4, 9].map((i) => ({
          slug: SLUG,
          itemId: `q${i}`,
          removed: true,
          item: null,
          original: ITEMS[i],
          policyKept: [],
          reason: 'x',
          updatedAt: new Date(),
          editedBy: null,
        })),
      );
      const res = await svc.search({
        state: 'removed',
        quizId: 'quiz-1',
        difficulty: 'HARD',
        q: 'السؤال',
      });
      expect(res.items.map((q) => q.item.id)).toEqual(['q4', 'q9']);
      expect(res.items[0]).toMatchObject({ index: null, quizId: 'quiz-1' });
      (prisma.quiz.findUnique as jest.Mock).mockResolvedValueOnce({ tags: [] });
      expect(
        await svc.search({ state: 'removed', quizId: 'other' }),
      ).toMatchObject({ items: [], total: 0 });
    });
  });
});
