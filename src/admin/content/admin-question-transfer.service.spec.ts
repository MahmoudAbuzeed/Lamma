import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { makePrisma } from '../../../test/kit/mocks';
import { addedMediaId } from '../../catalog/question-edits';
import { JsonSchemaService } from '../../common/schema/json-schema.service';
import type { Item, QuizDocument } from '../../quiz/quiz-document';
import { AdminQuestionTransferService } from './admin-question-transfer.service';
import { CatalogFiles } from './catalog-files';

const LEVELS = ['EASY', 'EASY', 'MEDIUM', 'MEDIUM', 'HARD'] as const;

const question = (prefix: string, i: number, text?: string): Item => ({
  id: `${prefix}${i}`,
  prompt: { kind: 'text', text: text ?? `سؤال ${prefix} رقم ${i}؟` },
  input: {
    kind: 'mcq',
    options: [1, 2, 3, 4].map((n) => ({
      id: `${prefix}${i}o${n}`,
      text: `خيار ${n}`,
    })),
    correctOptionId: `${prefix}${i}o1`,
  },
  difficulty: LEVELS[i % LEVELS.length],
});

const bankDoc = (items: Item[]): Omit<QuizDocument, 'media'> => ({
  version: 1,
  format: 'MULTIPLE_CHOICE',
  settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
  items,
});

/** Two banks in the files, and one pack made as «لمّة» that lives in its draft. */
const A = Array.from({ length: 34 }, (_, i) => question('a', i));
const B = Array.from({ length: 32 }, (_, i) => question('b', i));

const quizRow = (over: Record<string, unknown>) => ({
  title: 'Pack',
  format: 'MULTIPLE_CHOICE',
  status: 'LAB',
  tags: [],
  difficulty: 'MEDIUM',
  drawCount: null,
  draftVersion: 2,
  publishedVersion: 1,
  author: { username: 'lamma' },
  ...over,
});

describe('AdminQuestionTransferService', () => {
  let root: string;
  let prisma: ReturnType<typeof makePrisma>;
  let audit: { log: jest.Mock };
  let svc: AdminQuestionTransferService;
  let quizzes: Record<string, any>;
  let rows: Record<string, any[]>;
  let drafts: Record<string, QuizDocument | null>;
  let assets: string[];

  const writeBank = (slug: string, items: Item[], extra: object = {}) => {
    mkdirSync(join(root, 'content', 'catalog', slug), { recursive: true });
    writeFileSync(
      join(root, 'content', 'catalog', slug, 'quiz.json'),
      JSON.stringify({
        title: slug,
        lang: 'ar-EG',
        format: 'MULTIPLE_CHOICE',
        category: 'miscellaneous',
        difficulty: 'MEDIUM',
        status: 'LAB',
        drawCount: 10,
        doc: bankDoc(items),
        ...extra,
      }),
    );
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'lamma-transfer-'));
    writeBank('topic-a', A);
    writeBank('topic-b', B);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  beforeEach(() => {
    quizzes = {
      qa: quizRow({
        id: 'qa',
        title: 'Bank A',
        drawCount: 10,
        tags: ['topic', 'catalog:topic-a'],
      }),
      qb: quizRow({
        id: 'qb',
        title: 'Bank B',
        drawCount: 10,
        tags: ['topic', 'catalog:topic-b'],
      }),
      house: quizRow({ id: 'house', title: 'House pack' }),
      fresh: quizRow({
        id: 'fresh',
        title: 'New pack',
        draftVersion: 1,
        publishedVersion: 0,
      }),
    };
    rows = { 'topic-a': [], 'topic-b': [] };
    drafts = {
      house: {
        ...bankDoc([question('h', 1), question('h', 2)]),
        media: [],
      },
      fresh: null,
    };
    assets = [];
    prisma = makePrisma({
      quiz: {
        findUnique: jest.fn(({ where }) =>
          Promise.resolve(quizzes[where.id] ?? null),
        ),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ publishedVersion: 1, draftVersion: 2 }),
        update: jest.fn(),
      },
      quizVersion: {
        findUnique: jest.fn(({ where }) => {
          const id = where.quizId_version.quizId as string;
          return Promise.resolve(
            id in drafts ? drafts[id] && { doc: drafts[id] } : { doc: null },
          );
        }),
        upsert: jest.fn(),
        create: jest.fn(),
      },
      catalogQuestionEdit: {
        findMany: jest.fn(({ where }) => Promise.resolve(rows[where.slug])),
        create: jest.fn(),
        upsert: jest.fn(),
        delete: jest.fn(),
      },
      mediaAsset: {
        findMany: jest.fn(() => Promise.resolve(assets.map((id) => ({ id })))),
      },
    });
    // The row lock a pack's draft is read under.
    (prisma.$queryRaw as jest.Mock).mockImplementation(
      (_sql: unknown, id: string) =>
        Promise.resolve(quizzes[id] ? [quizzes[id]] : []),
    );
    audit = { log: jest.fn() };
    svc = new AdminQuestionTransferService(
      prisma as never,
      audit as never,
      new JsonSchemaService(),
      CatalogFiles.at(root),
    );
  });

  const refused = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e: any) {
      const body = e.getResponse();
      return {
        status: e.getStatus(),
        code: body.code,
        errors: body.errors,
        details: body.details,
      };
    }
    throw new Error('expected a refusal');
  };

  const created = () =>
    (prisma.catalogQuestionEdit.create as jest.Mock).mock.calls.map(
      (c) => c[0].data,
    );
  const publishedDocs = () =>
    (prisma.quizVersion.upsert as jest.Mock).mock.calls.map(
      (c) => [c[0].where.quizId_version.quizId, c[0].update.doc] as const,
    );

  describe('between catalogue quizzes', () => {
    it('copies: a row in the quiz it goes to, its next version published, the source untouched', async () => {
      const res = await svc.transfer('admin', {
        toQuizId: 'qb',
        mode: 'copy',
        questions: [
          { quizId: 'qa', itemId: 'a3' },
          { quizId: 'qa', itemId: 'a4' },
          { quizId: 'qa', itemId: 'a3' },
        ],
        reason: ' fits here ',
      });
      expect(res.mode).toBe('copy');
      expect(res.to).toEqual({
        quizId: 'qb',
        title: 'Bank B',
        catalogSlug: 'topic-b',
        publishedVersion: 2,
        draft: false,
      });
      expect(res.from).toEqual([]);
      // Asked twice, a question goes once.
      expect(res.questions).toHaveLength(2);
      const [first, second] = res.questions;
      expect(first.from).toEqual({ quizId: 'qa', itemId: 'a3' });
      expect(first.itemId < second.itemId).toBe(true);

      const data = created();
      expect(data).toHaveLength(2);
      expect(data[0]).toMatchObject({
        slug: 'topic-b',
        itemId: first.itemId,
        added: true,
        sourceQuizId: 'qa',
        sourceItemId: 'a3',
        reason: 'fits here',
        editedById: 'admin',
      });
      expect(data[0].item).toMatchObject({
        id: first.itemId,
        prompt: A[3].prompt,
      });
      expect(data[0].original).toEqual(data[0].item);

      const docs = publishedDocs();
      expect(docs).toHaveLength(1);
      expect(docs[0][0]).toBe('qb');
      expect(docs[0][1].items).toHaveLength(B.length + 2);
      expect(prisma.catalogQuestionEdit.upsert).not.toHaveBeenCalled();
      // Both quizzes are held, in the order of their slugs.
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.question.copy',
          resourceId: 'qb',
          metadata: expect.objectContaining({
            to: 'topic-b',
            questions: [
              { quizId: 'qa', itemId: 'a3', as: first.itemId },
              { quizId: 'qa', itemId: 'a4', as: second.itemId },
            ],
          }),
        }),
      );
    });

    it('moves: the question leaves its quiz as a removal, and both publish', async () => {
      const res = await svc.transfer('admin', {
        toQuizId: 'qb',
        mode: 'move',
        questions: [{ quizId: 'qa', itemId: 'a7' }],
      });
      expect(res.from).toEqual([
        {
          quizId: 'qa',
          title: 'Bank A',
          catalogSlug: 'topic-a',
          publishedVersion: 2,
          draft: false,
        },
      ]);
      const removal = (prisma.catalogQuestionEdit.upsert as jest.Mock).mock
        .calls[0][0];
      expect(removal.where).toEqual({
        slug_itemId: { slug: 'topic-a', itemId: 'a7' },
      });
      expect(removal.create).toMatchObject({
        removed: true,
        added: false,
        original: A[7],
        editedById: 'admin',
      });
      const docs = new Map(publishedDocs());
      expect(docs.get('qa').items.map((i: Item) => i.id)).not.toContain('a7');
      expect(docs.get('qb').items).toHaveLength(B.length + 1);
      expect(audit.log.mock.calls[0][0].action).toBe('admin.question.move');
    });

    it('moves on a question that was itself added: its row goes with it', async () => {
      rows['topic-a'] = [
        {
          id: 'row-1',
          itemId: 'zz1',
          removed: false,
          added: true,
          item: { ...question('zz', 1, 'سؤال مضاف من قبل؟'), id: 'zz1' },
          original: {},
          policyKept: [],
        },
      ];
      const res = await svc.transfer('admin', {
        toQuizId: 'qb',
        mode: 'move',
        questions: [{ quizId: 'qa', itemId: 'zz1' }],
      });
      expect(res.questions).toHaveLength(1);
      expect(prisma.catalogQuestionEdit.delete).toHaveBeenCalledWith({
        where: { id: 'row-1' },
      });
      expect(prisma.catalogQuestionEdit.upsert).not.toHaveBeenCalled();
      expect(created()[0].item.prompt.text).toBe('سؤال مضاف من قبل؟');
    });

    it('refuses what the quiz it goes to cannot hold, and what its source cannot lose', async () => {
      // B already asks this, word for word.
      rows['topic-a'] = [
        {
          id: 'row-2',
          itemId: 'a5',
          removed: false,
          added: false,
          item: { ...A[5], prompt: B[2].prompt },
          original: A[5],
          policyKept: [],
        },
      ];
      const twin = await refused(
        svc.transfer('admin', {
          toQuizId: 'qb',
          mode: 'copy',
          questions: [{ quizId: 'qa', itemId: 'a5' }],
        }),
      );
      expect(twin.code).toBe('INVALID_DOCUMENT');
      expect(twin.errors[0]).toMatch(
        /^Bank B: item \w+ asks the same question as b2$/,
      );
      expect(prisma.catalogQuestionEdit.create).not.toHaveBeenCalled();

      // B is at the least a bank may hold: it cannot give a question away.
      rows['topic-a'] = [];
      const short = await refused(
        svc.transfer('admin', {
          toQuizId: 'qa',
          mode: 'move',
          questions: [
            { quizId: 'qb', itemId: 'b1' },
            { quizId: 'qb', itemId: 'b2' },
          ],
        }),
      );
      expect(short.code).toBe('INVALID_DOCUMENT');
      expect(short.errors.join(' ')).toContain(
        'Bank B: a question bank needs at least 31 questions',
      );
    });

    it('holds a question to the content rules where it goes', async () => {
      const church = (keptHere: boolean) => {
        rows['topic-a'] = [
          {
            id: 'row-3',
            itemId: 'a9',
            removed: false,
            added: false,
            item: {
              ...A[9],
              prompt: { kind: 'text', text: 'في أي مدينة تقع كنيسة القيامة؟' },
            },
            original: A[9],
            policyKept: keptHere ? ['OTHER_RELIGION_TERM:كنيسة'] : [],
          },
        ];
        return svc.transfer('admin', {
          toQuizId: 'qb',
          mode: 'copy',
          questions: [{ quizId: 'qa', itemId: 'a9' }],
        });
      };
      const needs = await refused(church(false));
      if (needs.code === 'CONTENT_NEEDS_READING') {
        expect(needs.errors[0]).toMatchObject({ itemId: 'a9' });
        const sign = `${needs.errors[0].code}:${needs.errors[0].term}`;
        // Read and let stand: by the admin now, or by whoever kept it where it was.
        rows['topic-a'][0].policyKept = [];
        const kept = await svc.transfer('admin', {
          toQuizId: 'qb',
          mode: 'copy',
          questions: [{ quizId: 'qa', itemId: 'a9' }],
          keep: true,
        });
        expect(kept.questions).toHaveLength(1);
        expect(created()[0].policyKept).toEqual([sign]);
        rows['topic-a'][0].policyKept = [sign];
        await expect(
          svc.transfer('admin', {
            toQuizId: 'qb',
            mode: 'copy',
            questions: [{ quizId: 'qa', itemId: 'a9' }],
          }),
        ).resolves.toBeDefined();
      } else {
        throw new Error(`expected a sign to read, got ${needs.code}`);
      }

      rows['topic-a'] = [
        {
          id: 'row-4',
          itemId: 'a9',
          removed: false,
          added: false,
          item: {
            ...A[9],
            prompt: { kind: 'text', text: 'ما عاصمة إسرائيل؟' },
          },
          original: A[9],
          policyKept: [],
        },
      ];
      const blocked = await refused(
        svc.transfer('admin', {
          toQuizId: 'qb',
          mode: 'copy',
          questions: [{ quizId: 'qa', itemId: 'a9' }],
          keep: true,
        }),
      );
      expect(blocked.code).toBe('CONTENT_POLICY');
      expect(blocked.errors[0]).toMatchObject({
        rule: 'palestine',
        itemId: 'a9',
      });
    });
  });

  describe('a pack made as «لمّة»', () => {
    it('takes questions in its draft, with their pictures and the input they ask', async () => {
      drafts.fresh = null;
      quizzes.fresh.format = 'CLASSIC';
      drafts.house = {
        ...bankDoc([
          {
            ...question('h', 1),
            prompt: { kind: 'image', mediaId: 'm1', text: 'ما هذا؟' },
          },
          question('h', 2),
        ]),
        media: [
          { id: 'm1', assetId: 'asset-1', kind: 'image' },
          { id: 'm2', assetId: 'asset-unplaced', kind: 'image' },
        ],
      };
      const res = await svc.transfer('admin', {
        toQuizId: 'fresh',
        mode: 'move',
        questions: [{ quizId: 'house', itemId: 'h1' }],
      });
      expect(res.to).toMatchObject({
        quizId: 'fresh',
        catalogSlug: null,
        publishedVersion: null,
        draft: true,
      });
      expect(res.from).toEqual([
        expect.objectContaining({ quizId: 'house', draft: true }),
      ]);
      const writes = new Map(
        (prisma.quizVersion.upsert as jest.Mock).mock.calls.map((c) => [
          c[0].where.quizId_version.quizId,
          c[0].update.doc as QuizDocument,
        ]),
      );
      const fresh = writes.get('fresh')!;
      expect(fresh.items).toHaveLength(1);
      expect(fresh.items[0].id).toBe(res.questions[0].itemId);
      expect(fresh.items[0].prompt.mediaId).toBe(addedMediaId('asset-1'));
      expect(fresh.media).toEqual([
        { id: addedMediaId('asset-1'), assetId: 'asset-1', kind: 'image' },
      ]);
      // An empty CLASSIC pack asked typed answers only.
      expect(fresh.settings.allowedInputs).toEqual(['typed', 'mcq']);
      // The source keeps its other question, and the picture nobody placed yet.
      const house = writes.get('house')!;
      expect(house.items.map((i) => i.id)).toEqual(['h2']);
      expect(house.media).toEqual([
        { id: 'm2', assetId: 'asset-unplaced', kind: 'image' },
      ]);
      // A pack never published counts its draft's questions.
      expect(prisma.quiz.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'fresh' },
          data: expect.objectContaining({ itemCount: 1 }),
        }),
      );
      expect(prisma.catalogQuestionEdit.create).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      // Each draft is held, and read as it is now.
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('writes into the draft the pack has now, not the one it had when asked', async () => {
      (prisma.$queryRaw as jest.Mock).mockImplementation(
        (_sql: unknown, id: string) =>
          Promise.resolve([
            {
              status: 'LAB',
              draftVersion: id === 'house' ? 5 : 1,
              publishedVersion: 4,
            },
          ]),
      );
      await svc.transfer('admin', {
        toQuizId: 'house',
        mode: 'copy',
        questions: [{ quizId: 'qa', itemId: 'a1' }],
      });
      const write = (prisma.quizVersion.upsert as jest.Mock).mock.calls.find(
        (c) => c[0].where.quizId_version.quizId === 'house',
      )![0];
      expect(write.where.quizId_version.version).toBe(5);
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([]);
      expect(
        (
          await refused(
            svc.transfer('admin', {
              toQuizId: 'house',
              mode: 'copy',
              questions: [{ quizId: 'qa', itemId: 'a1' }],
            }),
          )
        ).code,
      ).toBe('QUIZ_NOT_FOUND');
    });

    it('gives a question to a catalogue quiz, which shows ready pictures only', async () => {
      drafts.house = {
        ...bankDoc([
          {
            ...question('h', 1),
            prompt: { kind: 'image', mediaId: 'm1', text: 'علم أي دولة؟' },
          },
          question('h', 2),
        ]),
        media: [{ id: 'm1', assetId: 'asset-1', kind: 'image' }],
      };
      const unready = await refused(
        svc.transfer('admin', {
          toQuizId: 'qb',
          mode: 'copy',
          questions: [{ quizId: 'house', itemId: 'h1' }],
        }),
      );
      expect(unready.code).toBe('INVALID_DOCUMENT');
      expect(unready.errors[0]).toContain('ready pictures only');

      assets = ['asset-1'];
      const res = await svc.transfer('admin', {
        toQuizId: 'qb',
        mode: 'copy',
        questions: [{ quizId: 'house', itemId: 'h1' }],
      });
      expect(res.to.publishedVersion).toBe(2);
      // The row names the picture by its asset; the document by an id of its own.
      expect(created()[0].item.prompt.mediaId).toBe('asset-1');
      const [, doc] = publishedDocs()[0];
      expect(doc.media).toEqual([
        { id: addedMediaId('asset-1'), assetId: 'asset-1', kind: 'image' },
      ]);
      // A copy leaves the draft it came from alone.
      expect(
        (prisma.quizVersion.upsert as jest.Mock).mock.calls.some(
          (c) => c[0].where.quizId_version.quizId === 'house',
        ),
      ).toBe(false);
    });

    it('refuses a draft the schema would not hold', async () => {
      drafts.fresh = {
        ...bankDoc(Array.from({ length: 500 }, (_, i) => question('f', i))),
      };
      const full = await refused(
        svc.transfer('admin', {
          toQuizId: 'fresh',
          mode: 'copy',
          questions: [{ quizId: 'house', itemId: 'h1' }],
        }),
      );
      expect(full.code).toBe('INVALID_DOCUMENT');
      expect(full.errors[0]).toMatch(/^New pack: /);
    });
  });

  describe('what it refuses outright', () => {
    const one = (toQuizId: string, quizId: string, itemId = 'a1') =>
      svc.transfer('admin', {
        toQuizId,
        mode: 'copy',
        questions: [{ quizId, itemId }],
      });

    it('a pack that is gone, a player’s own, the same pack', async () => {
      expect((await refused(one('nope', 'qa'))).code).toBe('QUIZ_NOT_FOUND');
      quizzes.gone = quizRow({ id: 'gone', status: 'REMOVED' });
      expect((await refused(one('qb', 'gone'))).code).toBe('QUIZ_NOT_FOUND');
      quizzes.theirs = quizRow({ id: 'theirs', author: { username: null } });
      expect(await refused(one('theirs', 'qa'))).toMatchObject({
        status: 409,
        code: 'NOT_LAMMA_PACK',
      });
      expect((await refused(one('qa', 'qa'))).code).toBe('QUESTION_SAME_PACK');
      // A catalogue quiz whose folder left the files is retired with it.
      quizzes.retired = quizRow({ id: 'retired', tags: ['catalog:left'] });
      expect((await refused(one('retired', 'qa'))).code).toBe('QUIZ_NOT_FOUND');
    });

    it('a format whose questions are parts of a whole, and an input the pack cannot ask', async () => {
      quizzes.map = quizRow({ id: 'map', format: 'MAP' });
      expect(await refused(one('map', 'qa'))).toMatchObject({
        status: 400,
        code: 'QUESTION_FORMAT_FIXED',
      });
      quizzes.box = quizRow({ id: 'box', format: 'PICTURE_BOX' });
      drafts.box = null;
      drafts.house = {
        ...bankDoc([
          {
            id: 'h1',
            prompt: { kind: 'text', text: 'صح أم خطأ؟' },
            input: { kind: 'true_false', correct: true },
          },
        ]),
      };
      expect(await refused(one('box', 'house', 'h1'))).toMatchObject({
        code: 'QUESTION_INPUT_NOT_ALLOWED',
        details: ['h1'],
      });
    });

    it('a question its pack does not have', async () => {
      expect(await refused(one('qb', 'qa', 'missing'))).toMatchObject({
        status: 404,
        code: 'QUESTION_NOT_FOUND',
        details: ['missing'],
      });
      expect(await refused(one('qb', 'house', 'missing'))).toMatchObject({
        code: 'QUESTION_NOT_FOUND',
      });
    });
  });
});
