import { randomBytes } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, signUp } from '../kit/actors';
import {
  expectCode,
  publishQuiz,
  removeBank,
  seedBank,
  taxonomy,
  type SeededBank,
} from '../kit/content';

export const COVERS = ['GET /admin/content/stats'];

/**
 * The statistics count the whole database, which other suites share: every
 * check here is on what this suite added, between a reading before and after.
 */
describe('admin content statistics (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let player: Actor;
  let bank: SeededBank;
  let slug: string;
  let before: Record<string, any>;
  let after: Record<string, any>;
  let categoryId: string;
  let subcategoryId: string;

  const read = async () => {
    const res = await client(t, admin).get('/admin/content/stats');
    expect(res.status).toBe(200);
    return res.body as Record<string, any>;
  };

  beforeAll(async () => {
    t = await createTestApp();
    await resetThrottles(t);
    admin = await asAdmin(t);
    player = await signUp(t, { name: 'Stats Reader' });
    before = await read();

    // A catalogue bank of 40 (16 easy, 16 medium, 8 hard with a picture each),
    // one question rewritten and one taken out by an admin.
    const sub = (await taxonomy(t)).subcategory('general-knowledge');
    categoryId = sub.categoryId;
    subcategoryId = sub.id;
    slug = `e2e-stats-${randomBytes(4).toString('hex')}`;
    bank = await seedBank(t.prisma, { items: 40, pictures: 'HARD' });
    await t.prisma.quiz.update({
      where: { id: bank.id },
      data: {
        tags: { push: `catalog:${slug}` },
        categoryId,
        subcategoryId,
      },
    });
    await t.prisma.catalogQuestionEdit.createMany({
      data: [
        { slug, itemId: 'b1', removed: false, item: {}, original: {} },
        { slug, itemId: 'b40', removed: true, original: {} },
      ],
    });
    // A player's quiz of 3 questions, approved.
    await publishQuiz(t, player);
    after = await read();
  });

  beforeEach(() => resetThrottles(t));

  afterAll(async () => {
    await t.prisma.catalogQuestionEdit.deleteMany({ where: { slug } });
    await removeBank(t.prisma, bank);
    await t.close();
  });

  it('is for admins only', async () => {
    expect((await client(t).get('/admin/content/stats')).status).toBe(401);
    expectCode(
      await client(t, player).get('/admin/content/stats'),
      403,
      'ADMIN_REQUIRED',
    );
  });

  it('counts a catalogue bank: its questions, levels, pictures and the admins’ changes', () => {
    const quiz = after.catalog.byQuiz.find((q: any) => q.id === bank.id);
    expect(quiz).toMatchObject({
      slug,
      topic: true,
      drawCount: 10,
      format: 'MULTIPLE_CHOICE',
      categoryId,
      subcategoryId,
      questions: 40,
      levels: { EASY: 16, MEDIUM: 16, HARD: 8 },
      pictures: 8,
      edited: 1,
      removed: 1,
    });
  });

  it('adds it to the totals, its category and the divisions', () => {
    const grew = (path: (s: any) => number) => path(after) - path(before);
    expect(grew((s) => s.catalog.quizzes)).toBe(1);
    expect(grew((s) => s.catalog.topics)).toBe(1);
    expect(grew((s) => s.catalog.questions)).toBe(40);
    expect(grew((s) => s.catalog.topicBanks.questions)).toBe(40);
    expect(grew((s) => s.catalog.fixedQuizzes.questions)).toBe(0);
    expect(grew((s) => s.catalog.levels.HARD)).toBe(8);
    expect(grew((s) => s.catalog.pictures)).toBe(8);
    expect(grew((s) => s.catalog.edited)).toBe(1);
    expect(grew((s) => s.catalog.removed)).toBe(1);

    const category = (s: any) =>
      s.catalog.byCategory.find((c: any) => c.id === categoryId);
    const subcategory = (s: any) =>
      category(s).subcategories.find((c: any) => c.id === subcategoryId);
    expect(grew((s) => category(s).questions)).toBe(40);
    expect(grew((s) => category(s).topics)).toBe(1);
    expect(grew((s) => subcategory(s).questions)).toBe(40);

    const share = (list: string, key: string, value: string) => (s: any) =>
      s.catalog[list].find((r: any) => r[key] === value)?.questions ?? 0;
    expect(grew(share('byLanguage', 'lang', 'ar-EG'))).toBe(40);
    expect(grew(share('byFormat', 'format', 'MULTIPLE_CHOICE'))).toBe(40);
    expect(grew(share('byAnswerType', 'kind', 'mcq'))).toBe(40);
  });

  it('counts a player’s quiz outside the catalogue, never in it', () => {
    const grew = (path: (s: any) => number) => path(after) - path(before);
    const source = (s: any) =>
      s.outsideCatalog.bySource.find((r: any) => r.source === 'players');
    expect(grew((s) => s.outsideCatalog.quizzes)).toBe(1);
    expect(grew((s) => s.outsideCatalog.questions)).toBe(3);
    expect(grew((s) => source(s).questions)).toBe(3);
    expect(
      after.catalog.byQuiz.some(
        (q: any) => q.slug === slug && q.questions === 3,
      ),
    ).toBe(false);
  });

  it('stops counting a catalogue quiz once it is removed', async () => {
    await removeBank(t.prisma, bank);
    const now = await read();
    expect(now.catalog.byQuiz.some((q: any) => q.id === bank.id)).toBe(false);
    expect(now.catalog.questions).toBe(after.catalog.questions - 40);
  });
});
