import { randomBytes } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, client, signUp } from '../kit/actors';
import {
  expectCategoryRef,
  expectCode,
  publishQuiz,
  taxonomy,
  Taxonomy,
} from '../kit/content';
import { MAP_ASSETS } from '../../prisma/seed-media';

export const COVERS = [
  'GET /search',
  'GET /discover',
  'GET /discover/random',
  'GET /creators/{username}',
  'GET /categories',
  'GET /maps',
  'GET /maps/{ref}',
];

const CARD_KEYS = [
  'id',
  'title',
  'description',
  'lang',
  'format',
  'categoryId',
  'subcategoryId',
  'tags',
  'difficulty',
  'status',
  'isPremium',
  'itemCount',
  'drawCount',
  'estimatedSeconds',
  'coverMediaId',
  'plays',
  'avgScorePct',
  'ratingSum',
  'ratingCount',
  'favoritesCount',
  'publishedAt',
  'author',
  'category',
];
const PUBLIC = ['LAB', 'CURATOR_PICK', 'EDITOR_PICK', 'FEATURED'];

function expectCard(card: Record<string, any>) {
  expect(
    Object.keys(card)
      .filter((k) => k !== 'score')
      .sort(),
  ).toEqual([...CARD_KEYS].sort());
  expect(Object.keys(card.author).sort()).toEqual(
    ['avatarUrl', 'id', 'name', 'username'].sort(),
  );
  expect(PUBLIC).toContain(card.status);
  expectCategoryRef(card);
}

const hex = (n = 4) => randomBytes(n).toString('hex');

describe('discovery and taxonomy (e2e)', () => {
  let t: TestApp;
  let author: Actor;
  let tax: Taxonomy;
  let quiz: Record<string, any>;

  beforeAll(async () => {
    t = await createTestApp();
    author = await signUp(t);
    tax = await taxonomy(t);
    quiz = await publishQuiz(t, author, {
      title: `عواصم الاستيراد ${hex()}`,
      tags: [`tag${hex()}`],
    });
  });
  afterAll(() => t.close());
  beforeEach(() => resetThrottles(t));

  /** Plays a published quiz once through the normal play flow. */
  async function play(who: Actor, quizId: string) {
    const c = client(t, who);
    const q = await c.get(`/quizzes/${quizId}`);
    const mode =
      q.body.modes.find((m: any) => m.slug === 'classic') ?? q.body.modes[0];
    const res = await c.post(`/quizzes/${quizId}/plays`, {
      version: q.body.publishedVersion,
      modeId: mode.id,
      answers: [],
      durationMs: 5000,
      finished: true,
    });
    if (res.status !== 201)
      throw new Error(`play ${res.status} ${JSON.stringify(res.body)}`);
  }

  describe('GET /search', () => {
    it('finds a new Arabic quiz by its title', async () => {
      const res = await client(t).get(
        `/search?q=${encodeURIComponent(quiz.title)}&lang=ar-EG`,
      );
      expect(res.status).toBe(200);
      expect(res.body.query).toBe(quiz.title);
      const hit = res.body.items.find((q: any) => q.id === quiz.id);
      expect(hit).toBeDefined();
      expectCard(hit);
      expect(typeof hit.score).toBe('number');
      expect(hit.author).toMatchObject({ id: author.id, name: author.name });
      const geo = tax.category('geography');
      expect(hit.categoryId).toBe(geo.id);
      expect(hit.category).toEqual({
        id: geo.id,
        slug: 'geography',
        nameAr: geo.nameAr,
        nameEn: geo.nameEn,
        icon: geo.icon,
      });
    });

    it('a quiz without a category has a null category', async () => {
      const loose = await publishQuiz(t, await signUp(t), {
        title: `بلا تصنيف ${hex()}`,
      });
      await t.prisma.quiz.update({
        where: { id: loose.id },
        data: { categoryId: null, subcategoryId: null },
      });
      const res = await client(t).get(
        `/search?q=${encodeURIComponent(loose.title)}`,
      );
      const hit = res.body.items.find((q: any) => q.id === loose.id);
      expect(hit).toBeDefined();
      expectCard(hit);
      expect(hit.categoryId).toBeNull();
      expect(hit.category).toBeNull();
    });

    it('fuzzy-matches English titles', async () => {
      const res = await client(t).get('/search?q=premier league');
      expect(res.body.items.length).toBeGreaterThanOrEqual(1);
      expect(res.body.items[0].title).toMatch(/premier league/i);
    });

    it('matches an exact tag', async () => {
      const res = await client(t).get(`/search?q=${quiz.tags[0]}`);
      expect(res.body.items.map((q: any) => q.id)).toContain(quiz.id);
    });

    it('filters by lang, format and category', async () => {
      const q = encodeURIComponent(quiz.title);
      const en = await client(t).get(`/search?q=${q}&lang=en`);
      expect(en.body.items.some((x: any) => x.id === quiz.id)).toBe(false);
      const map = await client(t).get(`/search?q=${q}&format=MAP`);
      expect(map.body.items.some((x: any) => x.id === quiz.id)).toBe(false);
      const geo = tax.category('geography').id;
      const sports = tax.category('sports').id;
      const inGeo = await client(t).get(`/search?q=${q}&categoryId=${geo}`);
      expect(inGeo.body.items.some((x: any) => x.id === quiz.id)).toBe(true);
      const inSports = await client(t).get(
        `/search?q=${q}&categoryId=${sports}`,
      );
      expect(inSports.body.items.some((x: any) => x.id === quiz.id)).toBe(
        false,
      );
    });

    it('caps the result count', async () => {
      const one = await client(t).get('/search?q=the&limit=1');
      expect(one.body.items.length).toBeLessThanOrEqual(1);
      const many = await client(t).get('/search?q=e2e&limit=500');
      expect(many.body.items.length).toBeLessThanOrEqual(50);
    });

    it.each(['-1', 'abc', '2.5'])(
      'ignores a malformed limit (%s)',
      async (limit) => {
        const res = await client(t).get(`/search?q=premier&limit=${limit}`);
        expect(res.status).toBe(200);
        expect(res.body.items.length).toBeGreaterThanOrEqual(1);
      },
    );

    it('returns nothing for a term shorter than two characters', async () => {
      expect((await client(t).get('/search?q=a')).body).toEqual({
        items: [],
        query: 'a',
      });
      expect((await client(t).get('/search')).body).toEqual({
        items: [],
        query: '',
      });
    });

    it('never returns unlisted quizzes', async () => {
      const hidden = await publishQuiz(t, await signUp(t), {
        title: `مخفي ${hex()}`,
      });
      await t.prisma.quiz.update({
        where: { id: hidden.id },
        data: { status: 'UNLISTED' },
      });
      const res = await client(t).get(
        `/search?q=${encodeURIComponent(hidden.title)}`,
      );
      expect(res.body.items.some((q: any) => q.id === hidden.id)).toBe(false);
    });
  });

  describe('GET /discover', () => {
    it('serves featured, popular and new sections', async () => {
      const res = await client(t, author).get('/discover?lang=ar-EG');
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(
        ['featured', 'forYou', 'nearYou', 'new', 'popular'].sort(),
      );
      expect(res.body.featured.length).toBeGreaterThan(0);
      expect(res.body.popular.length).toBeGreaterThan(0);
      expect(res.body.new.length).toBeGreaterThan(0);
      for (const section of ['featured', 'popular', 'new'])
        res.body[section].forEach((c: any) => {
          expectCard(c);
          expect(c.lang).toBe('ar-EG');
        });
      expect(res.body.featured.every((c: any) => c.status === 'FEATURED')).toBe(
        true,
      );
      expect(res.body.new.some((c: any) => c.id === quiz.id)).toBe(true);
    });

    it('works anonymously, without personal sections', async () => {
      const res = await client(t).get('/discover?lang=en');
      expect(res.status).toBe(200);
      expect(res.body.forYou).toEqual([]);
      expect(res.body.nearYou).toEqual([]);
      expect(res.body.featured.every((c: any) => c.lang === 'en')).toBe(true);
    });

    it('uses the request locale when no lang is given', async () => {
      const res = await client(t).get('/discover').set('Accept-Language', 'en');
      expect(res.body.featured.length).toBeGreaterThan(0);
      expect(res.body.featured.every((c: any) => c.lang === 'en')).toBe(true);
    });

    it('near you counts recent plays from the same country; for you follows my categories', async () => {
      const country = `Q${String.fromCharCode(65 + (randomBytes(1)[0] % 26))}`;
      const local = await publishQuiz(t, await signUp(t));
      const player = await signUp(t, { country });
      await play(player, local.id);

      const near = await client(t).get(
        `/discover?lang=ar-EG&country=${country.toLowerCase()}`,
      );
      expect(near.body.nearYou.some((c: any) => c.id === local.id)).toBe(true);
      near.body.nearYou.forEach(expectCard);

      const mine = await client(t, player).get('/discover?lang=ar-EG');
      expect(mine.body.nearYou.some((c: any) => c.id === local.id)).toBe(true);
      const geo = tax.category('geography').id;
      expect(mine.body.forYou.length).toBeGreaterThan(0);
      expect(mine.body.forYou.every((c: any) => c.categoryId === geo)).toBe(
        true,
      );
      expect(mine.body.forYou.some((c: any) => c.id === local.id)).toBe(false);
      mine.body.forYou.forEach(expectCard);
    });

    it('a signed-in ?country= request gets grouped near-you cards with their category', async () => {
      const local = await publishQuiz(t, await signUp(t));
      const player = await signUp(t, { country: 'EG' });
      await play(player, local.id);
      const res = await client(t, player).get(
        '/discover?lang=ar-EG&country=EG',
      );
      expect(res.status).toBe(200);
      expect(res.body.nearYou.length).toBeGreaterThan(0);
      for (const section of ['featured', 'popular', 'new', 'nearYou', 'forYou'])
        res.body[section].forEach(expectCard);
      for (const c of res.body.nearYou) {
        expect(c.score).toBeGreaterThanOrEqual(1);
        expect(c.lang).toBe('ar-EG');
      }
      const geo = tax.category('geography');
      expect(res.body.forYou.length).toBeGreaterThan(0);
      for (const c of res.body.forYou)
        expect(c.category).toMatchObject({ id: geo.id, slug: 'geography' });
    });
  });

  describe('GET /discover/random', () => {
    it('returns one public quiz, optionally filtered', async () => {
      const res = await client(t).get('/discover/random?lang=ar-EG');
      expect(res.status).toBe(200);
      expectCard(res.body);
      expect(res.body.lang).toBe('ar-EG');
      const map = await client(t).get('/discover/random?format=MAP');
      expect(map.body.format).toBe('MAP');
    });

    it('prefers the level and falls back to any quiz', async () => {
      const hard = await client(t).get(
        '/discover/random?format=CLASSIC&difficulty=HARD',
      );
      expect(hard.status).toBe(200);
      expect(['HARD', 'EXPERT']).toContain(hard.body.difficulty);
      // Every GRID fixture is MEDIUM: the level is a preference, not a filter.
      const grid = await client(t).get(
        '/discover/random?format=GRID&difficulty=EASY',
      );
      expect(grid.status).toBe(200);
      expect(grid.body.format).toBe('GRID');
    });

    it('404s when nothing matches', async () => {
      expectCode(
        await client(t).get('/discover/random?lang=ar&format=GRID'),
        404,
        'NO_QUIZZES_YET',
      );
    });
  });

  describe('GET /creators/{username}', () => {
    it('shows the creator, their public quizzes and totals', async () => {
      const creator = await signUp(t);
      const username = `c_${hex(5)}`;
      const set = await client(t, creator).patch('/auth/me', { username });
      expect(set.status).toBe(200);
      const published = await publishQuiz(t, creator);
      await client(t, creator).post('/studio/quizzes', {
        title: 'Still a draft',
        format: 'CLASSIC',
      });
      const fan = await signUp(t);
      await client(t, fan).post(`/quizzes/${published.id}/favorite`);

      const res = await client(t).get(`/creators/${username}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: creator.id,
        name: creator.name,
        username,
        trustLevel: 0,
      });
      expect(res.body).not.toHaveProperty('email');
      expect(res.body.quizzes.map((q: any) => q.id)).toEqual([published.id]);
      res.body.quizzes.forEach(expectCard);
      expect(res.body.totals).toEqual({ quizzes: 1, plays: 0, favorites: 1 });
    });

    it('404s for an unknown username', async () => {
      expectCode(
        await client(t).get(`/creators/nobody_${hex()}`),
        404,
        'CREATOR_NOT_FOUND',
      );
    });
  });

  describe('GET /categories', () => {
    it('lists categories with ordered subcategories and localized names', async () => {
      const en = await client(t)
        .get('/categories')
        .set('Accept-Language', 'en');
      expect(en.status).toBe(200);
      expect(en.body.length).toBeGreaterThan(0);
      const geo = en.body.find((c: any) => c.slug === 'geography');
      expect(Object.keys(geo).sort()).toEqual(
        [
          'icon',
          'id',
          'name',
          'nameAr',
          'nameEn',
          'order',
          'slug',
          'subcategories',
        ].sort(),
      );
      expect(geo.name).toBe(geo.nameEn);
      expect(geo.subcategories.some((s: any) => s.slug === 'arab-world')).toBe(
        true,
      );
      const orders = en.body.map((c: any) => c.order);
      expect(orders).toEqual([...orders].sort((a, b) => a - b));
      const subOrders = geo.subcategories.map((s: any) => s.order);
      expect(subOrders).toEqual([...subOrders].sort((a, b) => a - b));
      const sub = geo.subcategories[0];
      expect(sub.name).toBe(sub.nameEn);

      const ar = await client(t)
        .get('/categories')
        .set('Accept-Language', 'ar');
      const geoAr = ar.body.find((c: any) => c.slug === 'geography');
      expect(geoAr.name).toBe(geoAr.nameAr);
    });

    it('follows the signed-in user locale', async () => {
      const u = await signUp(t, { locale: 'en' });
      const res = await client(t, u).get('/categories');
      const geo = res.body.find((c: any) => c.slug === 'geography');
      expect(geo.name).toBe(geo.nameEn);
    });
  });

  describe('maps', () => {
    it('GET /maps lists every bundled map by English name', async () => {
      const res = await client(t).get('/maps').set('Accept-Language', 'en');
      expect(res.status).toBe(200);
      expect(res.body.map((m: any) => m.slug).sort()).toEqual(
        MAP_ASSETS.map((m) => m.slug).sort(),
      );
      const names = res.body.map((m: any) => m.nameEn);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
      for (const m of res.body) {
        expect(Object.keys(m).sort()).toEqual(
          ['id', 'isBundled', 'name', 'nameAr', 'nameEn', 'slug'].sort(),
        );
        expect(m.name).toBe(m.nameEn);
      }
    });

    it('GET /maps/{ref} by slug and by id, with regions and an SVG URL', async () => {
      const bySlug = await client(t)
        .get('/maps/world')
        .set('Accept-Language', 'ar');
      expect(bySlug.status).toBe(200);
      expect(bySlug.body).toMatchObject({
        id: 'map-world',
        slug: 'world',
        name: 'العالم',
        svgKey: 'maps/world.svg',
        regions: { EG: { nameEn: 'Egypt' } },
      });
      expect(typeof bySlug.body.svgUrl).toBe('string');
      expect(bySlug.body.svgUrl).toContain('maps/world.svg');
      const byId = await client(t).get('/maps/map-world');
      expect(byId.body.slug).toBe('world');
    });

    it('404s for an unknown map', async () => {
      expectCode(await client(t).get('/maps/atlantis'), 404, 'MAP_NOT_FOUND');
    });
  });
});
