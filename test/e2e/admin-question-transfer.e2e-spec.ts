import { randomBytes, randomUUID } from 'crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { seedCatalog } from '../../prisma/seed-catalog';
import { CatalogFiles } from '../../src/admin/content/catalog-files';
import type { Item, QuizDocument } from '../../src/quiz/quiz-document';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, signUp } from '../kit/actors';
import { expectCode, publishQuiz } from '../kit/content';

export const COVERS = ['POST /admin/questions/transfer'];

const LEVELS = ['EASY', 'EASY', 'MEDIUM', 'MEDIUM', 'HARD'] as const;

function question(prefix: string, i: number, text?: string): Item {
  const id = `${prefix}${i}`;
  return {
    id,
    prompt: {
      kind: 'text',
      text: text ?? `سؤال البنك ${prefix} رقم ${i}: اختار الإجابة؟`,
    },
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

const mcqDoc = (items: Item[]): QuizDocument => ({
  version: 1,
  format: 'MULTIPLE_CHOICE',
  settings: {
    defaultInput: 'mcq',
    allowedInputs: ['mcq'],
    shuffleOptions: true,
  },
  items,
});

describe('admin questions between packs (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let player: Actor;
  let root: string;
  /** Two question banks in the files: A has questions to spare, B holds the least. */
  const bank = {
    a: { slug: '', id: '', title: '', size: 36 },
    b: { slug: '', id: '', title: '', size: 32 },
  };
  /** A pack made as «لمّة» from the admin pages. */
  let house: string;
  /** What each copied or moved question is called where it went. */
  const put: Record<string, string> = {};
  const seedLog: string[] = [];

  const as = () => client(t, admin);
  const transfer = (body: object, who: Actor = admin) =>
    client(t, who).post('/admin/questions/transfer', body);

  const writeBank = (which: 'a' | 'b', items: Item[]) => {
    const { slug, title } = bank[which];
    mkdirSync(join(root, 'content', 'catalog', slug), { recursive: true });
    writeFileSync(
      join(root, 'content', 'catalog', slug, 'quiz.json'),
      JSON.stringify({
        title,
        lang: 'ar-EG',
        format: 'MULTIPLE_CHOICE',
        category: 'miscellaneous',
        difficulty: 'MEDIUM',
        status: 'LAB',
        drawCount: 10,
        doc: mcqDoc(items),
      }),
    );
  };
  const fileItems = (which: 'a' | 'b') =>
    Array.from({ length: bank[which].size }, (_, i) => question(which, i));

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

  const published = async (quizId: string) => {
    const quiz = await t.prisma.quiz.findUniqueOrThrow({
      where: { id: quizId },
      select: { publishedVersion: true, itemCount: true },
    });
    const version = await t.prisma.quizVersion.findUniqueOrThrow({
      where: { quizId_version: { quizId, version: quiz.publishedVersion } },
      select: { doc: true, answerKeys: true },
    });
    const doc = version.doc as unknown as QuizDocument;
    return {
      ...quiz,
      doc,
      ids: doc.items.map((i) => i.id),
      item: (id: string) => doc.items.find((i) => i.id === id),
      answerKeys: version.answerKeys as { items: Record<string, unknown> },
    };
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'lamma-transfer-'));
    for (const which of ['a', 'b'] as const) {
      const tail = randomBytes(4).toString('hex');
      bank[which].slug = `e2e-transfer-${which}-${tail}`;
      bank[which].title = `بنك نقل ${which} ${tail}`;
      writeBank(which, fileItems(which));
    }
    t = await createTestApp({
      overrides: (b) =>
        b.overrideProvider(CatalogFiles).useValue(CatalogFiles.at(root)),
    });
    await resetThrottles(t);
    admin = await asAdmin(t);
    player = await signUp(t, { name: 'Question Mover' });
    await seed();
    for (const which of ['a', 'b'] as const)
      bank[which].id = (
        await t.prisma.quiz.findFirstOrThrow({
          where: { tags: { has: `catalog:${bank[which].slug}` } },
          select: { id: true },
        })
      ).id;
    const made = await as().post('/admin/quizzes', {
      title: `باقة لمّة ${randomBytes(3).toString('hex')}`,
      format: 'MULTIPLE_CHOICE',
      lang: 'ar-EG',
      doc: mcqDoc([question('h', 1), question('h', 2), question('h', 3)]),
    });
    expect(made.status).toBe(201);
    house = made.body.id;
  });

  beforeEach(() => resetThrottles(t));

  afterAll(async () => {
    // Later suites list topics and packs: this one leaves none behind.
    await t.prisma.catalogQuestionEdit.deleteMany({
      where: { slug: { in: [bank.a.slug, bank.b.slug] } },
    });
    await t.prisma.quiz.updateMany({
      where: { id: { in: [bank.a.id, bank.b.id, house] } },
      data: { status: 'REMOVED', removedAt: new Date() },
    });
    await t.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('is for admins only, and asks for a pack, a mode and at least one question', async () => {
    const body = {
      toQuizId: bank.b.id,
      mode: 'copy',
      questions: [{ quizId: bank.a.id, itemId: 'a1' }],
    };
    expect(
      (await client(t).post('/admin/questions/transfer', body)).status,
    ).toBe(401);
    expectCode(await transfer(body, player), 403, 'ADMIN_REQUIRED');
    for (const bad of [
      { ...body, mode: 'swap' },
      { ...body, questions: [] },
      { ...body, toQuizId: 'not-an-id' },
      { ...body, questions: [{ quizId: bank.a.id, itemId: 'a b' }] },
      {
        ...body,
        questions: Array.from({ length: 51 }, (_, i) => ({
          quizId: bank.a.id,
          itemId: `a${i}`,
        })),
      },
    ])
      expectCode(await transfer(bad), 400, 'VALIDATION');
  });

  describe('a copy into a catalogue quiz', () => {
    it('publishes the quiz with the questions in, and leaves their own quiz alone', async () => {
      const [a, b] = [await published(bank.a.id), await published(bank.b.id)];
      const res = await transfer({
        toQuizId: bank.b.id,
        mode: 'copy',
        questions: [
          { quizId: bank.a.id, itemId: 'a3' },
          { quizId: bank.a.id, itemId: 'a4' },
        ],
        reason: 'fits this topic',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        mode: 'copy',
        to: {
          quizId: bank.b.id,
          title: bank.b.title,
          catalogSlug: bank.b.slug,
          publishedVersion: b.publishedVersion + 1,
          draft: false,
        },
        from: [],
        questions: [
          { from: { quizId: bank.a.id, itemId: 'a3' } },
          { from: { quizId: bank.a.id, itemId: 'a4' } },
        ],
      });
      put.a3 = res.body.questions[0].itemId;
      put.a4 = res.body.questions[1].itemId;

      const after = await published(bank.b.id);
      expect(after.publishedVersion).toBe(b.publishedVersion + 1);
      expect(after.itemCount).toBe(bank.b.size + 2);
      // After the questions of the files, in the order they were asked.
      expect(after.ids.slice(-2)).toEqual([put.a3, put.a4]);
      expect(after.item(put.a3)).toMatchObject({
        prompt: question('a', 3).prompt,
        difficulty: question('a', 3).difficulty,
      });
      expect(after.answerKeys.items).toHaveProperty(put.a3);
      // The quiz they came from is as it was.
      expect((await published(bank.a.id)).publishedVersion).toBe(
        a.publishedVersion,
      );
      expect(
        await t.prisma.auditLog.count({
          where: {
            userId: admin.id,
            action: 'admin.question.copy',
            resourceId: bank.b.id,
          },
        }),
      ).toBe(1);
    });

    it('lists them as added, with where each came from', async () => {
      const res = await as().get(
        `/admin/questions?state=added&quizId=${bank.b.id}`,
      );
      expect(res.body.total).toBe(2);
      expect(res.body.items[0]).toMatchObject({
        quizId: bank.b.id,
        item: { id: put.a3 },
        edit: {
          added: true,
          removed: false,
          reason: 'fits this topic',
          source: { quizId: bank.a.id, itemId: 'a3' },
        },
      });
      // A question put here is no rewrite of one of the quiz's own.
      const edited = await as().get(
        `/admin/questions?state=edited&quizId=${bank.b.id}`,
      );
      expect(edited.body.total).toBe(0);
    });

    it('lets a player draw them like any other question of the bank', async () => {
      const res = await client(t, player).get(`/quizzes/${bank.b.id}`);
      expect(res.status).toBe(200);
      expect(res.body.bank.total).toBe(bank.b.size + 2);
    });

    it('refuses a question the quiz already asks', async () => {
      const res = await transfer({
        toQuizId: bank.b.id,
        mode: 'copy',
        questions: [{ quizId: bank.a.id, itemId: 'a3' }],
      });
      expectCode(res, 400, 'INVALID_DOCUMENT');
      expect(res.body.errors.join(' ')).toContain(
        `asks the same question as ${put.a3}`,
      );
      expect(res.body.errors[0].startsWith(`${bank.b.title}: `)).toBe(true);
    });
  });

  describe('a move between catalogue quizzes', () => {
    it('takes the question out of one quiz and puts it in the other, both published', async () => {
      const [a, b] = [await published(bank.a.id), await published(bank.b.id)];
      const res = await transfer({
        toQuizId: bank.b.id,
        mode: 'move',
        questions: [{ quizId: bank.a.id, itemId: 'a7' }],
      });
      expect(res.status).toBe(200);
      expect(res.body.from).toEqual([
        {
          quizId: bank.a.id,
          title: bank.a.title,
          catalogSlug: bank.a.slug,
          publishedVersion: a.publishedVersion + 1,
          draft: false,
        },
      ]);
      put.a7 = res.body.questions[0].itemId;
      const [a2, b2] = [await published(bank.a.id), await published(bank.b.id)];
      expect(a2.ids).not.toContain('a7');
      expect(a2.itemCount).toBe(bank.a.size - 1);
      expect(a2.answerKeys.items).not.toHaveProperty('a7');
      expect(b2.publishedVersion).toBe(b.publishedVersion + 1);
      expect(b2.item(put.a7)?.prompt).toEqual(question('a', 7).prompt);

      // Where it left, it is a removal an admin can undo.
      const removed = await as().get(
        `/admin/questions?state=removed&quizId=${bank.a.id}`,
      );
      expect(removed.body.items).toEqual([
        expect.objectContaining({
          item: expect.objectContaining({ id: 'a7' }),
          edit: expect.objectContaining({ removed: true }),
        }),
      ]);
    });

    it('moves nothing when the quiz it leaves would hold too few questions', async () => {
      const before = await published(bank.a.id);
      const res = await transfer({
        toQuizId: bank.a.id,
        mode: 'move',
        questions: [
          { quizId: bank.b.id, itemId: 'b1' },
          { quizId: bank.b.id, itemId: 'b2' },
          { quizId: bank.b.id, itemId: 'b3' },
          { quizId: bank.b.id, itemId: 'b5' },
          { quizId: bank.b.id, itemId: 'b6' },
        ],
      });
      expectCode(res, 400, 'INVALID_DOCUMENT');
      expect(res.body.errors.join(' ')).toContain('at least 31 questions');
      expect(res.body.errors[0].startsWith(`${bank.b.title}: `)).toBe(true);
      // Neither side changed: the questions did not arrive either.
      expect((await published(bank.a.id)).publishedVersion).toBe(
        before.publishedVersion,
      );
      expect(
        await t.prisma.catalogQuestionEdit.count({
          where: { slug: bank.a.slug, added: true },
        }),
      ).toBe(0);
    });
  });

  describe('a question that was put in a quiz', () => {
    it('is rewritten like any other, and stays an added one', async () => {
      const item = {
        ...question('a', 4, 'سؤال منقول ومعدّل: اختار الإجابة؟'),
        id: put.a4,
      };
      const res = await as().put(`/admin/questions/${bank.b.id}/${put.a4}`, {
        item,
      });
      expect(res.status).toBe(200);
      expect(res.body.question).toMatchObject({
        item: { id: put.a4, prompt: item.prompt },
        edit: { added: true, source: { quizId: bank.a.id, itemId: 'a4' } },
      });
      expect((await published(bank.b.id)).item(put.a4)?.prompt.text).toBe(
        item.prompt.text,
      );
    });

    it('goes back to what was put there when the rewrite is undone', async () => {
      const res = await as().post(
        `/admin/questions/${bank.b.id}/${put.a4}/restore`,
      );
      expect(res.status).toBe(200);
      expect(res.body.question.item.prompt).toEqual(question('a', 4).prompt);
      expect(res.body.question.edit.added).toBe(true);
    });

    it('survives the seed, on the same files and on files that changed', async () => {
      const before = await published(bank.b.id);
      await seed();
      expect((await published(bank.b.id)).publishedVersion).toBe(
        before.publishedVersion,
      );
      writeBank('b', [...fileItems('b'), question('b', 90)]);
      await seed();
      const after = await published(bank.b.id);
      expect(after.publishedVersion).toBe(before.publishedVersion + 1);
      expect(after.ids).toEqual(
        expect.arrayContaining(['b90', put.a3, put.a4, put.a7]),
      );
      expect(after.ids.slice(-3)).toEqual([put.a3, put.a4, put.a7]);
      // The quiz it left stays without it.
      expect((await published(bank.a.id)).ids).not.toContain('a7');
    });

    it('moves on to a third pack with its row, leaving nothing behind', async () => {
      const res = await transfer({
        toQuizId: bank.a.id,
        mode: 'move',
        questions: [{ quizId: bank.b.id, itemId: put.a3 }],
      });
      // A still asks a3 itself: the copy cannot come home as a twin.
      expectCode(res, 400, 'INVALID_DOCUMENT');

      const home = await transfer({
        toQuizId: bank.a.id,
        mode: 'move',
        questions: [{ quizId: bank.b.id, itemId: put.a7 }],
      });
      expect(home.status).toBe(200);
      expect(
        await t.prisma.catalogQuestionEdit.count({
          where: { slug: bank.b.slug, itemId: put.a7 },
        }),
      ).toBe(0);
      const a = await published(bank.a.id);
      expect(a.item(home.body.questions[0].itemId)?.prompt).toEqual(
        question('a', 7).prompt,
      );
      expect(a.ids).not.toContain('a7');
    });

    it('is taken out for good when it is removed', async () => {
      const res = await as().delete(`/admin/questions/${bank.b.id}/${put.a4}`);
      expect(res.status).toBe(200);
      expect(res.body.question).toBeNull();
      expect((await published(bank.b.id)).ids).not.toContain(put.a4);
      expect(
        await t.prisma.catalogQuestionEdit.count({
          where: { slug: bank.b.slug, itemId: put.a4 },
        }),
      ).toBe(0);
      expectCode(
        await as().post(`/admin/questions/${bank.b.id}/${put.a4}/restore`),
        404,
        'QUESTION_NOT_FOUND',
      );
    });
  });

  describe('a pack made as «لمّة»', () => {
    it('takes questions into its draft, for its editor to publish', async () => {
      const res = await transfer({
        toQuizId: house,
        mode: 'copy',
        questions: [
          { quizId: bank.a.id, itemId: 'a10' },
          { quizId: bank.b.id, itemId: 'b10' },
        ],
      });
      expect(res.status).toBe(200);
      expect(res.body.to).toMatchObject({
        quizId: house,
        catalogSlug: null,
        publishedVersion: null,
        draft: true,
      });
      const draft = await as().get(`/admin/quizzes/${house}/draft`);
      const items = draft.body.doc.items as Item[];
      expect(items.map((i) => i.id)).toEqual([
        'h1',
        'h2',
        'h3',
        res.body.questions[0].itemId,
        res.body.questions[1].itemId,
      ]);
      expect(items[3].prompt).toEqual(question('a', 10).prompt);
      expect(items[4].prompt).toEqual(question('b', 10).prompt);
      expect(draft.body.problems).toEqual([]);

      const pub = await as().post(`/admin/quizzes/${house}/publish`, {
        status: 'LAB',
      });
      expect(pub.status).toBe(200);
      expect((await published(house)).ids).toHaveLength(5);
    });

    it('gives a question to a catalogue quiz, and loses it from its draft on a move', async () => {
      const b = await published(bank.b.id);
      const res = await transfer({
        toQuizId: bank.b.id,
        mode: 'move',
        questions: [{ quizId: house, itemId: 'h2' }],
      });
      expect(res.status).toBe(200);
      expect(res.body.to.publishedVersion).toBe(b.publishedVersion + 1);
      expect(res.body.from).toEqual([
        expect.objectContaining({
          quizId: house,
          draft: true,
          publishedVersion: null,
        }),
      ]);
      const got = (await published(bank.b.id)).item(
        res.body.questions[0].itemId,
      );
      expect(got?.prompt).toEqual(question('h', 2).prompt);
      const draft = await as().get(`/admin/quizzes/${house}/draft`);
      expect(draft.body.doc.items.map((i: Item) => i.id)).not.toContain('h2');
      // What players have of the pack changes when its editor publishes.
      expect((await published(house)).ids).toContain('h2');
    });
  });

  describe('what it refuses', () => {
    const copy = (toQuizId: string, quizId: string, itemId: string) =>
      transfer({ toQuizId, mode: 'copy', questions: [{ quizId, itemId }] });

    it('a pack that is not Lamma’s, the pack itself, a pack or question that is not there', async () => {
      const theirs = await publishQuiz(t, player);
      expectCode(
        await copy(theirs.id, bank.a.id, 'a12'),
        409,
        'NOT_LAMMA_PACK',
      );
      expectCode(await copy(bank.b.id, theirs.id, 'i1'), 409, 'NOT_LAMMA_PACK');
      expectCode(
        await copy(bank.a.id, bank.a.id, 'a12'),
        400,
        'QUESTION_SAME_PACK',
      );
      expectCode(
        await copy(randomUUID(), bank.a.id, 'a12'),
        404,
        'QUIZ_NOT_FOUND',
      );
      const missing = await copy(bank.b.id, bank.a.id, 'nope');
      expectCode(missing, 404, 'QUESTION_NOT_FOUND');
      expect(missing.body.details).toEqual(['nope']);
    });

    it('a question of a kind the pack cannot ask', async () => {
      const typed = await as().post('/admin/quizzes', {
        title: `باقة مكتوبة ${randomBytes(3).toString('hex')}`,
        format: 'CLASSIC',
        lang: 'ar-EG',
        doc: {
          version: 1,
          format: 'CLASSIC',
          settings: { defaultInput: 'typed', allowedInputs: ['typed'] },
          items: [
            {
              id: 't1',
              prompt: { kind: 'text', text: 'ما عاصمة مصر؟' },
              input: { kind: 'typed' },
              answer: { canonical: 'القاهرة', aliases: [] },
            },
          ],
        },
      });
      expect(typed.status).toBe(201);
      try {
        const res = await copy(bank.b.id, typed.body.id, 't1');
        expectCode(res, 400, 'QUESTION_INPUT_NOT_ALLOWED');
        expect(res.body.details).toEqual(['t1']);
        // The other way round fits: a CLASSIC pack may ask a choice question.
        const ok = await copy(typed.body.id, bank.a.id, 'a12');
        expect(ok.status).toBe(200);
        const draft = await as().get(`/admin/quizzes/${typed.body.id}/draft`);
        expect(draft.body.doc.settings.allowedInputs).toEqual(['typed', 'mcq']);
      } finally {
        await t.prisma.quiz.update({
          where: { id: typed.body.id },
          data: { status: 'REMOVED', removedAt: new Date() },
        });
      }
    });

    it('words the content rules refuse, and words nobody has read', async () => {
      const draft = (await as().get(`/admin/quizzes/${house}/draft`)).body;
      const doc = draft.doc as QuizDocument;
      const saved = await as().put(`/admin/quizzes/${house}/draft`, {
        doc: {
          ...doc,
          items: [
            ...doc.items,
            question('h', 20, 'في أي مدينة توجد كنيسة نوتردام؟'),
          ],
        },
      });
      expect(saved.status).toBe(200);
      const unread = await copy(bank.b.id, house, 'h20');
      expectCode(unread, 400, 'CONTENT_NEEDS_READING');
      expect(unread.body.errors[0]).toMatchObject({
        term: 'كنيسة',
        itemId: 'h20',
      });
      const kept = await transfer({
        toQuizId: bank.b.id,
        mode: 'copy',
        questions: [{ quizId: house, itemId: 'h20' }],
        keep: true,
      });
      expect(kept.status).toBe(200);
      const row = await t.prisma.catalogQuestionEdit.findFirstOrThrow({
        where: { slug: bank.b.slug, itemId: kept.body.questions[0].itemId },
      });
      expect(row.policyKept).toEqual(['other_religion:كنيسة']);
      // Read once where it stands: the seed publishes it without asking again.
      seedLog.length = 0;
      await seed();
      expect((await published(bank.b.id)).ids).toContain(row.itemId);
    });
  });
});
