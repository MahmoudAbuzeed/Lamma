import { makePrisma } from '../../../test/kit/mocks';
import { CatalogIndex, indexQuestions } from './catalog-index';

/** The SQL text of a `$queryRaw` call. */
const sqlOf = (call: unknown[]) =>
  ((call[0] as { strings?: string[] }).strings ?? (call[0] as string[])).join(
    '?',
  );

const meta = (id: string, version: number, title = id) => ({
  id,
  title,
  slug: `topic-${id}`,
  lang: 'ar-EG',
  format: 'MULTIPLE_CHOICE',
  status: 'LAB',
  drawCount: 10,
  difficulty: 'MEDIUM',
  categoryId: null,
  subcategoryId: null,
  plays: 0,
  publishedVersion: version,
});

const items = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`,
    prompt: { kind: 'text', text: `سؤال ${prefix} ${i}` },
    input: { kind: 'mcq', options: [{ id: 'a', text: 'إجابة' }] },
  }));

describe('indexQuestions', () => {
  it('keeps the id, place, level, answer type, picture and folded text of each question', () => {
    const out = indexQuestions(
      [
        {
          id: 'a',
          prompt: { kind: 'image', mediaId: 'p1', text: 'إِلَـٰه؟' },
          input: { kind: 'mcq', options: [{ id: 'x', text: 'ٱلقرآن' }] },
          difficulty: 'EXPERT',
        },
        {
          id: 'b',
          prompt: { kind: 'text', text: 'Typed' },
          input: { kind: 'typed' },
        },
        null,
      ],
      'EASY',
    );
    expect(out).toEqual([
      {
        id: 'a',
        index: 0,
        level: 'HARD',
        kind: 'mcq',
        picture: true,
        text: 'اله؟ القران',
      },
      {
        id: 'b',
        index: 1,
        level: 'EASY',
        kind: 'typed',
        picture: false,
        text: 'typed',
      },
      { id: '', index: 2, level: 'EASY', kind: '', picture: false, text: '' },
    ]);
    expect(indexQuestions(undefined, 'EASY')).toEqual([]);
  });
});

describe('CatalogIndex', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let quizzes: unknown[];
  let docs: Record<string, unknown[]>;
  let docReads: string[][];

  beforeEach(() => {
    prisma = makePrisma();
    docReads = [];
    prisma.$queryRaw.mockImplementation((...call: unknown[]) => {
      const sql = sqlOf(call);
      if (sql.includes('FROM "Quiz" q')) return Promise.resolve(quizzes);
      if (sql.includes('WITH wanted'))
        return Promise.resolve([
          { quizId: 'a', index: 1, item: { id: 'a1' } },
          { quizId: 'a', index: 9, item: null },
        ]);
      // A batch of documents: the ids are the first value.
      const [ids, versions] = call.slice(1) as [string[], number[]];
      docReads.push(ids);
      return Promise.resolve(
        ids
          .map((id, i) => ({
            quizId: id,
            version: versions[i],
            items: docs[`${id}@${versions[i]}`],
          }))
          .filter((d) => d.items),
      );
    });
  });

  it('indexes the published documents once, by title, and again only when a version changes', async () => {
    quizzes = [meta('b', 1, 'بنك ب'), meta('a', 1, 'بنك أ')];
    docs = { 'a@1': items('a', 2), 'b@1': items('b', 3), 'b@2': items('b', 5) };
    const index = new CatalogIndex(prisma as never);

    const first = await index.quizzes();
    expect(first.map((q) => [q.id, q.questions.length])).toEqual([
      ['a', 2],
      ['b', 3],
    ]);
    expect(first[0].questions[1]).toMatchObject({
      id: 'a1',
      text: 'سؤال a 1 اجابه',
    });
    expect(docReads).toEqual([['b', 'a']]);

    await index.quizzes();
    expect(docReads).toHaveLength(1);

    quizzes = [meta('b', 2, 'بنك ب'), meta('a', 1, 'بنك أ')];
    const after = await index.quizzes();
    expect(docReads).toEqual([['b', 'a'], ['b']]);
    expect(after[1].questions).toHaveLength(5);
  });

  it('forgets a quiz that is gone, and holds a version with no document as empty', async () => {
    quizzes = [meta('a', 1), meta('c', 4)];
    docs = { 'a@1': items('a', 2) };
    const index = new CatalogIndex(prisma as never);
    const out = await index.quizzes();
    expect(out.find((q) => q.id === 'c')?.questions).toEqual([]);

    quizzes = [meta('c', 4)];
    expect((await index.quizzes()).map((q) => q.id)).toEqual(['c']);
    expect(docReads).toHaveLength(1);
  });

  it('shares one build between requests that arrive together', async () => {
    quizzes = [meta('a', 1)];
    docs = { 'a@1': items('a', 2) };
    const index = new CatalogIndex(prisma as never);
    const [x, y] = await Promise.all([index.quizzes(), index.quizzes()]);
    expect(x[0].questions).toHaveLength(2);
    expect(y[0].questions).toHaveLength(2);
    expect(docReads).toHaveLength(1);
  });

  it('reads the questions of a page by quiz and place, skipping what is not there', async () => {
    const index = new CatalogIndex(prisma as never);
    expect(await index.items([])).toEqual(new Map());
    const got = await index.items([
      { quizId: 'a', version: 1, index: 1 },
      { quizId: 'a', version: 1, index: 9 },
    ]);
    expect([...got.entries()]).toEqual([['a/1', { id: 'a1' }]]);
  });
});
