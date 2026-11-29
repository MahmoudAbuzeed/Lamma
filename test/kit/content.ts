import { randomBytes } from 'crypto';
import type { Response } from 'supertest';
import type { TestApp } from './app';
import { Actor, asAdmin, client } from './actors';

export interface Taxonomy {
  categories: Array<Record<string, any>>;
  category(slug: string): Record<string, any>;
  subcategory(slug: string): Record<string, any>;
}

export async function taxonomy(t: TestApp): Promise<Taxonomy> {
  const res = await client(t).get('/categories');
  if (res.status !== 200) throw new Error(`categories ${res.status}`);
  const categories = res.body as Array<Record<string, any>>;
  return {
    categories,
    category(slug) {
      const c = categories.find((x) => x.slug === slug);
      if (!c) throw new Error(`no category ${slug}`);
      return c;
    },
    subcategory(slug) {
      for (const c of categories)
        for (const s of c.subcategories)
          if (s.slug === slug) return { ...s, categoryId: c.id };
      throw new Error(`no subcategory ${slug}`);
    },
  };
}

/** A small valid CLASSIC document (typed answers with aliases). */
export function classicDoc(n = 3) {
  return {
    version: 1,
    format: 'CLASSIC',
    settings: {
      defaultInput: 'typed',
      allowedInputs: ['typed', 'handwriting', 'voice'],
      timeLimitSec: 120,
    },
    items: [
      ['مصر', 'القاهرة', ['كايرو']],
      ['السعودية', 'الرياض', []],
      ['لبنان', 'بيروت', ['بيروت الكبرى']],
      ['الأردن', 'عمّان', []],
      ['تونس', 'تونس', []],
    ]
      .slice(0, n)
      .map(([prompt, canonical, aliases], i) => ({
        id: `i${i + 1}`,
        prompt: { kind: 'text', text: prompt },
        input: { kind: 'typed' },
        answer: { canonical, aliases },
      })),
  };
}

export interface PublishOptions {
  /** Leave it waiting for the admins instead of approving it. */
  inReview?: boolean;
  title?: string;
  lang?: string;
  subcategory?: string;
  tags?: string[];
  description?: string;
}

/** An admin approves a quiz waiting for review, as the admin app does. */
export async function approveQuiz(t: TestApp, quizId: string): Promise<void> {
  const admin = await asAdmin(t);
  const res = await client(t, admin).post(
    `/admin/curation/quizzes/${quizId}/status`,
    { status: 'LAB' },
  );
  if (res.status !== 201)
    throw new Error(`approve ${res.status} ${JSON.stringify(res.body)}`);
}

/**
 * Creates, fills and publishes a CLASSIC quiz through the studio API, the way
 * a creator does, and has an admin approve it (LAB) unless `inReview`.
 */
export async function publishQuiz(
  t: TestApp,
  author: Actor,
  opts: PublishOptions = {},
): Promise<Record<string, any>> {
  const c = client(t, author);
  const tax = await taxonomy(t);
  const sub = tax.subcategory(opts.subcategory ?? 'arab-world');
  const title = opts.title ?? `e2e ${randomBytes(4).toString('hex')}`;
  const draft = await c.post('/studio/quizzes', {
    title,
    format: 'CLASSIC',
    lang: opts.lang ?? 'ar-EG',
    ...(opts.description && { description: opts.description }),
    doc: classicDoc(),
  });
  if (draft.status !== 201)
    throw new Error(`create ${draft.status} ${JSON.stringify(draft.body)}`);
  const put = await c.put(`/studio/quizzes/${draft.body.id}/draft`, {
    categoryId: sub.categoryId,
    subcategoryId: sub.id,
    tags: opts.tags ?? ['e2e'],
  });
  if (put.status !== 200)
    throw new Error(`draft ${put.status} ${JSON.stringify(put.body)}`);
  const pub = await c.post(`/studio/quizzes/${draft.body.id}/publish`);
  if (pub.status !== 201)
    throw new Error(`publish ${pub.status} ${JSON.stringify(pub.body)}`);
  if (opts.inReview) return { ...pub.body, id: draft.body.id, title };
  await approveQuiz(t, draft.body.id);
  return { ...pub.body, status: 'LAB', id: draft.body.id, title };
}

/** A fixture quiz seeded from contracts/fixtures, by its fixture id (e.g. `classic-1`). */
export async function fixtureQuiz(t: TestApp, fixtureId: string) {
  const q = await t.prisma.quiz.findFirst({
    where: { tags: { has: `fixture:${fixtureId}` } },
  });
  if (!q) throw new Error(`fixture ${fixtureId} is not seeded`);
  return q;
}

/** Asserts a coded error body. */
export function expectCode(res: Response, status: number, code?: string) {
  if (res.status !== status || (code && res.body?.code !== code))
    throw new Error(
      `expected ${status}${code ? ` ${code}` : ''}, got ${res.status} ${JSON.stringify(res.body).slice(0, 400)}`,
    );
}

/**
 * Asserts the category a quiz card carries: `null` together with a null
 * `categoryId`, or exactly `{ id, slug, nameAr, nameEn, icon }` of that id.
 */
export function expectCategoryRef(card: Record<string, any>) {
  const fail = (why: string): never => {
    throw new Error(
      `card category: ${why} in ${JSON.stringify(card).slice(0, 400)}`,
    );
  };
  if (!('categoryId' in card) || !('category' in card))
    fail('categoryId or category is missing');
  const ref = card.category as Record<string, unknown> | null;
  if (ref === null) {
    if (card.categoryId !== null) fail('null category beside a categoryId');
    return;
  }
  if (typeof ref !== 'object') fail('category is not an object');
  const keys = Object.keys(ref).sort().join();
  if (keys !== 'icon,id,nameAr,nameEn,slug') fail(`category keys are ${keys}`);
  if (ref.id !== card.categoryId) fail('category.id is not the categoryId');
  for (const k of ['id', 'slug', 'nameAr', 'nameEn'])
    if (typeof ref[k] !== 'string' || !ref[k]) fail(`category.${k} is empty`);
  if (ref.icon !== null && typeof ref.icon !== 'string')
    fail('category.icon is neither a string nor null');
}

/** Polls `fn` until `done` holds or the timeout passes; returns the last value. */
export async function until<T>(
  fn: () => Promise<T>,
  done: (v: T) => boolean,
  timeoutMs = 15_000,
  everyMs = 100,
): Promise<T> {
  const end = Date.now() + timeoutMs;
  let v = await fn();
  while (!done(v) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, everyMs));
    v = await fn();
  }
  return v;
}
