import { randomBytes, randomUUID } from 'crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { seedCatalog } from '../../prisma/seed-catalog';
import { CatalogFiles } from '../../src/admin/content/catalog-files';
import type { Item, QuizDocument } from '../../src/quiz/quiz-document';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, signUp } from '../kit/actors';
import { classicDoc, expectCode } from '../kit/content';

export const COVERS = [
  'GET /admin/questions',
  'PUT /admin/questions/{quizId}/{itemId}',
  'DELETE /admin/questions/{quizId}/{itemId}',
  'POST /admin/questions/{quizId}/{itemId}/restore',
];

/** Questions in the stand-in bank: one above the least a bank may hold. */
const POOL = 32;
const LEVELS = ['EASY', 'EASY', 'MEDIUM', 'MEDIUM', 'HARD'] as const;

function question(i: number, text?: string): Item {
  const id = `q${i}`;
  return {
    id,
    prompt: { kind: 'text', text: text ?? `السؤال رقم ${i}: اختار الإجابة؟` },
    input: {
      kind: 'mcq',
      options: [1, 2, 3, 4].map((n) => ({
        id: `${id}o${n}`,
        text: `الاختيار ${n} للسؤال ${i}`,
      })),
      correctOptionId: `${id}o1`,
    },
    explanation: `شرح السؤال ${i}.`,
    difficulty: LEVELS[i % LEVELS.length],
  };
}

function bankFile(items: Item[]) {
  const doc: Omit<QuizDocument, 'media'> = {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: {
      defaultInput: 'mcq',
      allowedInputs: ['mcq'],
      shuffleOptions: true,
    },
    items,
  };
  return {
    title: `بنك تجربة ${randomBytes(3).toString('hex')}`,
    lang: 'ar-EG',
    format: 'MULTIPLE_CHOICE',
    category: 'miscellaneous',
    difficulty: 'MEDIUM',
    status: 'LAB',
    drawCount: 10,
    doc,
  };
}

describe('admin catalogue questions (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let player: Actor;
  let root: string;
  let slug: string;
  let quizId: string;
  let items: Item[];
  let title: string;
  const seedLog: string[] = [];

  const as = () => client(t, admin);
  const path = (itemId: string, id = quizId) =>
    `/admin/questions/${id}/${itemId}`;

  /** Writes the bank's quiz.json, as an author of content/catalog would. */
  const writeBank = (list: Item[]) => {
    items = list;
    const file = { ...bankFile(list), title };
    mkdirSync(join(root, 'content', 'catalog', slug), { recursive: true });
    writeFileSync(
      join(root, 'content', 'catalog', slug, 'quiz.json'),
      JSON.stringify(file),
    );
  };

  /** The catalogue seed run on the stand-in folder, its log kept for the test. */
  const seed = async () => {
    const spies = (['log', 'warn', 'error'] as const).map((m) =>
      jest
        .spyOn(console, m)
        .mockImplementation((...args: unknown[]) =>
          seedLog.push(args.join(' ')),
        ),
    );
    try {
      await seedCatalog(t.prisma, { root });
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  };

  const published = async () => {
    const quiz = await t.prisma.quiz.findUniqueOrThrow({
      where: { id: quizId },
      select: { publishedVersion: true, itemCount: true },
    });
    const version = await t.prisma.quizVersion.findUniqueOrThrow({
      where: {
        quizId_version: { quizId, version: quiz.publishedVersion },
      },
      select: { doc: true, answerKeys: true },
    });
    const doc = version.doc as unknown as QuizDocument;
    return {
      ...quiz,
      doc,
      ids: doc.items.map((i) => i.id),
      item: (id: string) => doc.items.find((i) => i.id === id),
      answerKeys: version.answerKeys as Record<string, unknown>,
    };
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'lamma-catalog-'));
    slug = `e2e-questions-${randomBytes(4).toString('hex')}`;
    title = `بنك تجربة ${randomBytes(3).toString('hex')}`;
    writeBank(Array.from({ length: POOL }, (_, i) => question(i)));
    t = await createTestApp({
      overrides: (b) =>
        b.overrideProvider(CatalogFiles).useValue(CatalogFiles.at(root)),
    });
    await resetThrottles(t);
    admin = await asAdmin(t);
    player = await signUp(t, { name: 'Question Reader' });
    await seed();
    quizId = (
      await t.prisma.quiz.findFirstOrThrow({
        where: { tags: { has: `catalog:${slug}` } },
        select: { id: true },
      })
    ).id;
  });

  beforeEach(() => resetThrottles(t));

  afterAll(async () => {
    // Later suites list topics: this one leaves none behind.
    await t.prisma.catalogQuestionEdit.deleteMany({ where: { slug } });
    await t.prisma.quiz.update({
      where: { id: quizId },
      data: { status: 'REMOVED', removedAt: new Date() },
    });
    await t.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('is for admins only', async () => {
    const routes: Array<[string, string, object?]> = [
      ['get', '/admin/questions'],
      ['put', path('q1'), { item: question(1) }],
      ['delete', path('q1'), {}],
      ['post', `${path('q1')}/restore`],
    ];
    for (const [method, route, body] of routes) {
      expect((await (client(t) as any)[method](route, body)).status).toBe(401);
      expectCode(
        await (client(t, player) as any)[method](route, body),
        403,
        'ADMIN_REQUIRED',
      );
    }
  });

  describe('search', () => {
    it('finds a question by its words, ignoring tashkil and the forms of alef', async () => {
      const res = await as().get(
        `/admin/questions?q=${encodeURIComponent('السُّؤال رقم 7:')}`,
      );
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ total: 1, page: 0, pageSize: 30 });
      expect(res.body.items[0]).toMatchObject({
        quizId,
        quizTitle: title,
        slug,
        format: 'MULTIPLE_CHOICE',
        bank: true,
        index: 7,
        item: { id: 'q7', difficulty: 'MEDIUM' },
        pictures: [],
        edit: null,
      });
      const byChoice = await as().get(
        `/admin/questions?quizId=${quizId}&q=${encodeURIComponent('الإختيار 3 للسؤال 12')}`,
      );
      expect(byChoice.body.items.map((q: any) => q.item.id)).toEqual(['q12']);
      const byId = await as().get(`/admin/questions?quizId=${quizId}&q=q30`);
      expect(byId.body.items.map((q: any) => q.item.id)).toEqual(['q30']);
    });

    it('filters by quiz and level, a page at a time', async () => {
      const hard = await as().get(
        `/admin/questions?quizId=${quizId}&difficulty=HARD`,
      );
      expect(hard.body.total).toBe(
        items.filter((i) => i.difficulty === 'HARD').length,
      );
      expect(
        hard.body.items.every((q: any) => q.item.difficulty === 'HARD'),
      ).toBe(true);
      const all = await as().get(`/admin/questions?quizId=${quizId}`);
      expect(all.body).toMatchObject({ total: POOL });
      expect(all.body.items).toHaveLength(30);
      const next = await as().get(`/admin/questions?quizId=${quizId}&page=1`);
      expect(next.body.items.map((q: any) => q.index)).toEqual([30, 31]);
      expect(
        (await as().get(`/admin/questions?quizId=${randomUUID()}`)).body,
      ).toMatchObject({ items: [], total: 0 });
    });

    it('lists only catalogue questions', async () => {
      const pack = await as().post('/admin/quizzes', {
        title: 'not the catalogue',
        format: 'CLASSIC',
        doc: classicDoc(3),
      });
      await as().post(`/admin/quizzes/${pack.body.id}/publish`, {
        status: 'LAB',
      });
      const res = await as().get(`/admin/questions?quizId=${pack.body.id}`);
      expect(res.body.total).toBe(0);
      const itemId = pack.body.doc.items[0].id;
      expectCode(
        await as().put(`/admin/questions/${pack.body.id}/${itemId}`, {
          item: pack.body.doc.items[0],
        }),
        409,
        'NOT_CATALOG_QUIZ',
      );
    });
  });

  describe('an edit', () => {
    it('publishes the next version with the question rewritten', async () => {
      const before = await published();
      const res = await as().put(path('q3'), {
        item: {
          ...question(3, 'سؤال أوضح: اختار الإجابة الصحيحة؟'),
          id: 'ignored',
          explanation: 'شرح أوضح.',
        },
        reason: 'the wording was unclear',
      });
      expect(res.status).toBe(200);
      expect(res.body.publishedVersion).toBe(before.publishedVersion + 1);
      expect(res.body.question).toMatchObject({
        index: 3,
        item: {
          id: 'q3',
          prompt: { text: 'سؤال أوضح: اختار الإجابة الصحيحة؟' },
        },
        edit: {
          removed: false,
          reason: 'the wording was unclear',
          original: { id: 'q3', prompt: { text: items[3].prompt.text } },
          editedBy: { id: admin.id },
        },
      });
      const after = await published();
      expect(after.publishedVersion).toBe(before.publishedVersion + 1);
      expect(after.item('q3')).toMatchObject({ explanation: 'شرح أوضح.' });
      expect(after.ids).toEqual(before.ids);
      const edited = await as().get(
        `/admin/questions?quizId=${quizId}&state=edited`,
      );
      expect(edited.body.items.map((q: any) => q.item.id)).toEqual(['q3']);
      expect(
        await t.prisma.auditLog.count({
          where: {
            userId: admin.id,
            action: 'admin.question.edit',
            resourceId: quizId,
          },
        }),
      ).toBe(1);
    });

    it('is refused when it asks what another question asks', async () => {
      const res = await as().put(path('q4'), {
        item: question(4, items[5].prompt.text),
      });
      expectCode(res, 400, 'INVALID_DOCUMENT');
      expect(res.body.errors.join(' ')).toContain(
        'item q5 asks the same question as q4',
      );
    });

    it('is held to the content rules: certain words refuse it, doubtful ones need a reader', async () => {
      const israel = await as().put(path('q4'), {
        item: question(4, 'ما عاصمة إسرائيل؟'),
      });
      expectCode(israel, 400, 'CONTENT_POLICY');
      expect(israel.body.errors).toEqual([
        expect.objectContaining({
          rule: 'palestine',
          path: 'prompt.text',
          term: 'إسرائيل',
        }),
      ]);
      const church = question(4, 'في أي مدينة توجد كنيسة نوتردام؟');
      const unread = await as().put(path('q4'), { item: church });
      expectCode(unread, 400, 'CONTENT_NEEDS_READING');
      expect(unread.body.errors[0]).toMatchObject({ term: 'كنيسة' });
      const kept = await as().put(path('q4'), { item: church, keep: true });
      expect(kept.status).toBe(200);
      expect(kept.body.question.edit.policyKept).toEqual([
        'other_religion:كنيسة',
      ]);
      // Read once: the next edit of the same words needs no second reading.
      const again = await as().put(path('q4'), {
        item: { ...church, explanation: 'نوتردام في باريس.' },
      });
      expect(again.status).toBe(200);
    });

    it('keeps the question’s pictures', async () => {
      expectCode(
        await as().put(path('q6'), {
          item: {
            ...question(6),
            prompt: { kind: 'image', mediaId: 'p1', text: 'صورة؟' },
          },
        }),
        400,
        'QUESTION_PICTURES_FIXED',
      );
    });

    it('written back as the files have it is no edit at all', async () => {
      await as().put(path('q8'), {
        item: question(8, 'نص مؤقت للسؤال الثامن؟'),
      });
      const res = await as().put(path('q8'), { item: items[8] });
      expect(res.status).toBe(200);
      expect(res.body.question.edit).toBeNull();
      expect(
        await t.prisma.catalogQuestionEdit.count({
          where: { slug, itemId: 'q8' },
        }),
      ).toBe(0);
    });

    it('names a question that is not in the files', async () => {
      expectCode(
        await as().put(path('nope'), { item: question(1) }),
        404,
        'QUESTION_NOT_FOUND',
      );
      expectCode(
        await as().put(path('q1', randomUUID()), { item: question(1) }),
        404,
        'QUIZ_NOT_FOUND',
      );
    });
  });

  describe('a removal', () => {
    it('takes the question out of the pool and its answer keys', async () => {
      const before = await published();
      const res = await as().delete(path('q10'), { reason: 'silly' });
      expect(res.status).toBe(200);
      expect(res.body.question).toMatchObject({
        index: null,
        item: { id: 'q10' },
        edit: { removed: true, reason: 'silly' },
      });
      const after = await published();
      expect(after.publishedVersion).toBe(before.publishedVersion + 1);
      expect(after.ids).not.toContain('q10');
      expect(after.itemCount).toBe(POOL - 1);
      expect(after.answerKeys).not.toHaveProperty('q10');
      const search = await as().get(`/admin/questions?quizId=${quizId}&q=q10`);
      expect(search.body.total).toBe(0);
      const removed = await as().get(
        `/admin/questions?state=removed&quizId=${quizId}&q=${encodeURIComponent('رقم 10')}`,
      );
      expect(removed.body).toMatchObject({
        total: 1,
        items: [
          {
            quizId,
            index: null,
            item: { id: 'q10' },
            edit: { removed: true, reason: 'silly' },
          },
        ],
      });
    });

    it('is refused when the bank would hold too few questions', async () => {
      const res = await as().delete(path('q11'));
      expectCode(res, 400, 'INVALID_DOCUMENT');
      expect(res.body.errors.join(' ')).toContain('at least 31 questions');
    });
  });

  describe('the seed', () => {
    it('keeps every change when it runs again on the same files', async () => {
      const before = await published();
      await seed();
      const after = await published();
      expect(after.publishedVersion).toBe(before.publishedVersion);
      expect(after.ids).not.toContain('q10');
      expect(after.item('q3')?.prompt.text).toBe(
        'سؤال أوضح: اختار الإجابة الصحيحة؟',
      );
    });

    it('applies the changes over files that changed', async () => {
      writeBank([...items, question(POOL)]);
      await seed();
      const after = await published();
      expect(after.ids).toContain(`q${POOL}`);
      expect(after.ids).not.toContain('q10');
      expect(after.item('q3')?.prompt.text).toBe(
        'سؤال أوضح: اختار الإجابة الصحيحة؟',
      );
    });

    it('sets aside only the edit whose words the files took', async () => {
      const list = [...items];
      list[20] = question(20, 'سؤال أوضح: اختار الإجابة الصحيحة؟');
      writeBank(list);
      seedLog.length = 0;
      await seed();
      const after = await published();
      expect(after.item('q3')?.prompt.text).toBe(items[3].prompt.text);
      expect(after.item('q4')?.prompt.text).toBe(
        'في أي مدينة توجد كنيسة نوتردام؟',
      );
      expect(after.ids).not.toContain('q10');
      expect(seedLog.join('\n')).toContain(
        'admin edits set aside, they no longer fit the files (q3)',
      );
      const edited = await as().get(
        `/admin/questions?quizId=${quizId}&state=edited`,
      );
      expect(
        edited.body.items.map((q: any) => [q.item.id, q.edit.setAside]),
      ).toEqual([
        ['q3', true],
        ['q4', false],
      ]);
      // The row stays, for the admins to rewrite or undo.
      expect(
        await t.prisma.catalogQuestionEdit.count({
          where: { slug, itemId: 'q3' },
        }),
      ).toBe(1);
    });
  });

  describe('a restore', () => {
    it('gives a removed question back as the files have it', async () => {
      const res = await as().post(`${path('q10')}/restore`);
      expect(res.status).toBe(200);
      expect(res.body.question).toMatchObject({
        index: 10,
        item: items[10],
        edit: null,
      });
      expect((await published()).ids).toContain('q10');
      expect(
        await t.prisma.auditLog.count({
          where: { action: 'admin.question.restore', resourceId: quizId },
        }),
      ).toBe(1);
    });

    it('undoes an edit, and changes nothing when there is none', async () => {
      const res = await as().post(`${path('q4')}/restore`);
      expect(res.body.question.item.prompt.text).toBe(items[4].prompt.text);
      const before = await published();
      const none = await as().post(`${path('q4')}/restore`);
      expect(none.status).toBe(200);
      expect(none.body.publishedVersion).toBeNull();
      expect((await published()).publishedVersion).toBe(
        before.publishedVersion,
      );
    });
  });
});
