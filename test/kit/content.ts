import { randomBytes } from 'crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { Response } from 'supertest';
import {
  computeAnswerKeys,
  type QuizDocument,
} from '../../src/quiz/quiz-document';
import { seedCatalog } from '../../prisma/seed-catalog';
import {
  bucketAssetId,
  CATALOG_DIR,
  CATALOG_MEDIA_DIR,
  loadCatalog,
  mediaAssetId,
  POLICY_KEPT_PATH,
  renditionKey,
} from '../../src/catalog/catalog';
import type { DifficultyLevel } from '../../src/mode/difficulty';
import { TOPIC_TAG } from '../../src/quiz/bank-draw';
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

/** `n` text-only multiple-choice questions: two easy, two medium, one hard, and so on. */
export function bankDoc(n: number, prefix = 'b'): QuizDocument {
  const levels = ['EASY', 'EASY', 'MEDIUM', 'MEDIUM', 'HARD'] as const;
  return {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: {
      defaultInput: 'mcq',
      allowedInputs: ['mcq'],
      shuffleOptions: true,
    },
    items: Array.from({ length: n }, (_, i) => ({
      id: `${prefix}${i}`,
      prompt: { kind: 'text', text: `Bank question ${i}?` },
      input: {
        kind: 'mcq',
        options: ['a', 'b', 'c', 'd'].map((o) => ({
          id: `${prefix}${i}${o}`,
          text: `Option ${o}`,
        })),
        correctOptionId: `${prefix}${i}a`,
      },
      explanation: `Because ${i}.`,
      difficulty: levels[i % levels.length],
    })),
  };
}

export interface SeededBank {
  id: string;
  version: number;
  drawCount: number;
  doc: QuizDocument;
}

/**
 * A published question bank, written straight to the database the way the
 * catalogue seed does it: the test database seeds no catalogue. Remove it
 * with `removeBank` when the suite ends, so later suites list no stray topic.
 */
export async function seedBank(
  prisma: PrismaClient,
  opts: {
    items?: number;
    drawCount?: number;
    lang?: string;
    /** Every question of this level shows a picture, stored as the catalogue seed stores a bank's. */
    pictures?: DifficultyLevel;
  } = {},
): Promise<SeededBank> {
  const doc = bankDoc(opts.items ?? 40);
  const drawCount = opts.drawCount ?? 10;
  const [author, classic] = await Promise.all([
    prisma.user.findFirstOrThrow({
      where: { username: 'lamma' },
      select: { id: true },
    }),
    prisma.mode.findUniqueOrThrow({
      where: { slug: 'classic' },
      select: { id: true },
    }),
  ]);
  if (opts.pictures) await withPictures(prisma, doc, opts.pictures, author.id);
  const json = doc as unknown as Prisma.InputJsonValue;
  const now = new Date();
  const quiz = await prisma.quiz.create({
    data: {
      authorId: author.id,
      title: `Test topic ${randomBytes(4).toString('hex')}`,
      lang: opts.lang ?? 'ar-EG',
      format: 'MULTIPLE_CHOICE',
      tags: [TOPIC_TAG, 'e2e-bank'],
      difficulty: 'MEDIUM',
      status: 'LAB',
      defaultModeId: classic.id,
      publishedVersion: 1,
      draftVersion: 2,
      itemCount: doc.items.length,
      drawCount,
      estimatedSeconds: drawCount * 10,
      publishedAt: now,
      versions: {
        create: [
          {
            version: 1,
            doc: json,
            answerKeys: computeAnswerKeys(
              doc,
            ) as unknown as Prisma.InputJsonValue,
            itemCount: doc.items.length,
            publishedAt: now,
          },
          { version: 2, doc: json, itemCount: doc.items.length },
        ],
      },
    },
    select: { id: true },
  });
  return { id: quiz.id, version: 1, drawCount, doc };
}

/** The packs of the games shelf, as the real seed stores them; the test setup seeds no catalogue. */
export async function seedGamePacks(prisma: PrismaClient): Promise<void> {
  const from = resolve(__dirname, '../..');
  const root = mkdtempSync(join(tmpdir(), 'lamma-games-'));
  const copy = (path: string) => {
    if (!existsSync(join(from, path))) return;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    cpSync(join(from, path), join(root, path), { recursive: true });
  };
  const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    copy(POLICY_KEPT_PATH);
    for (const e of loadCatalog(from).filter((x) => x.file.game)) {
      copy(`${CATALOG_DIR}/${e.slug}`);
      for (const m of e.media)
        if (m.inRepo)
          copy(`${CATALOG_MEDIA_DIR}/${mediaAssetId(e.slug, e.file, m)}`);
    }
    await seedCatalog(prisma, { root });
  } finally {
    log.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
}

/** Turns the questions of `level` into picture questions, with a READY asset each. */
async function withPictures(
  prisma: PrismaClient,
  doc: QuizDocument,
  level: DifficultyLevel,
  ownerId: string,
): Promise<void> {
  const salt = randomBytes(4).toString('hex');
  doc.media = [];
  for (const item of doc.items) {
    if (item.difficulty !== level) continue;
    const id = `p${doc.media.length + 1}`;
    const assetId = bucketAssetId(`File:e2e ${salt} ${item.id}.jpg`);
    await prisma.mediaAsset.create({
      data: {
        id: assetId,
        ownerId,
        kind: 'IMAGE',
        s3Key: renditionKey(assetId, '800'),
        mime: 'image/webp',
        bytes: 1000,
        width: 800,
        height: 600,
        status: 'READY',
        attribution: 'E2E Author, CC BY-SA 4.0, Wikimedia Commons',
        variants: {
          '800': renditionKey(assetId, '800'),
          thumb: renditionKey(assetId, 'thumb'),
        },
      },
    });
    doc.media.push({ id, assetId, kind: 'image' });
    item.prompt = { kind: 'image', mediaId: id, text: item.prompt.text };
  }
}

/** Publishes `doc` as the next version of a seeded bank, as a re-seed of a changed file does. */
export async function republishBank(
  prisma: PrismaClient,
  bank: SeededBank,
  doc: QuizDocument,
): Promise<SeededBank> {
  const version = bank.version + 1;
  const json = doc as unknown as Prisma.InputJsonValue;
  await prisma.$transaction([
    prisma.quizVersion.upsert({
      where: { quizId_version: { quizId: bank.id, version } },
      update: {
        doc: json,
        answerKeys: computeAnswerKeys(doc) as unknown as Prisma.InputJsonValue,
        itemCount: doc.items.length,
        publishedAt: new Date(),
      },
      create: {
        quizId: bank.id,
        version,
        doc: json,
        answerKeys: computeAnswerKeys(doc) as unknown as Prisma.InputJsonValue,
        itemCount: doc.items.length,
        publishedAt: new Date(),
      },
    }),
    prisma.quiz.update({
      where: { id: bank.id },
      data: {
        publishedVersion: version,
        draftVersion: version + 1,
        itemCount: doc.items.length,
      },
    }),
  ]);
  return { ...bank, version, doc };
}

export async function removeBank(
  prisma: PrismaClient,
  bank: SeededBank | undefined,
): Promise<void> {
  if (!bank) return;
  await prisma.quiz.update({
    where: { id: bank.id },
    data: { status: 'REMOVED', removedAt: new Date() },
  });
}
