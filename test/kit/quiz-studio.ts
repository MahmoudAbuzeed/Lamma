import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import sharp from 'sharp';
import type { Response } from 'supertest';
import type { Item, QuizDocument } from '../../src/quiz/quiz-document';
import { JsonSchemaService } from '../../src/common/schema/json-schema.service';
import type { TestApp } from './app';
import { client, type Actor } from './actors';

const FIXTURE_DIR = resolve(__dirname, '../../contracts/fixtures');

export interface Fixture {
  id: string;
  title: string;
  format: QuizDocument['format'];
  category: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD' | 'EXPERT';
  status: string;
  tags: string[];
  doc: QuizDocument;
}

/** contracts/fixtures/*.json keyed by fixture id, in file order. */
export function loadFixtures(): Map<string, Fixture> {
  const out = new Map<string, Fixture>();
  for (const f of readdirSync(FIXTURE_DIR)
    .filter((n) => n.endsWith('.json'))
    .sort()) {
    const fx = JSON.parse(
      readFileSync(resolve(FIXTURE_DIR, f), 'utf8'),
    ) as Fixture;
    out.set(fx.id, fx);
  }
  return out;
}

export const fixtureDoc = (id: string): QuizDocument =>
  JSON.parse(JSON.stringify(loadFixtures().get(id)!.doc)) as QuizDocument;

/** Seeded quiz id per fixture id (each seeded quiz carries a `fixture:<id>` tag). */
export async function fixtureQuizIds(t: TestApp): Promise<Map<string, string>> {
  const rows = await t.prisma.quiz.findMany({
    where: { tags: { hasSome: [...loadFixtures().keys()].map(tagOf) } },
    select: { id: true, tags: true },
  });
  const out = new Map<string, string>();
  for (const r of rows) {
    const tag = r.tags.find((x) => x.startsWith('fixture:'));
    if (tag) out.set(tag.slice('fixture:'.length), r.id);
  }
  return out;
}
const tagOf = (id: string) => `fixture:${id}`;

/** The payload a player who knows every answer sends for this item. */
export function correctPayload(
  item: Item,
  doc: QuizDocument,
): Record<string, unknown> {
  const inp = item.input;
  switch (inp.kind) {
    case 'typed':
    case 'handwriting':
    case 'voice':
      return { text: item.answer!.canonical };
    case 'mcq':
      return { optionId: inp.correctOptionId };
    case 'true_false':
      return { value: inp.correct };
    case 'tap_region':
      return { regionId: item.regionId ?? item.poolOptionId };
    case 'emoji':
      return { emoji: inp.correctEmoji };
    case 'drag_bucket':
      return {
        assignments: Object.fromEntries(
          doc.items.map((i) => [i.id, i.bucketId]),
        ),
      };
    case 'drag_order':
      return {
        order: [...doc.items]
          .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
          .map((i) => i.id),
      };
    case 'slider':
      return { value: inp.correctValue };
    case 'point_map':
      return { lat: inp.correctPoint!.lat, lng: inp.correctPoint!.lng };
    default:
      return {};
  }
}

/** A payload that is wrong for this item (and, for whole-quiz inputs, for every item). */
export function wrongPayload(
  item: Item,
  doc: QuizDocument,
): Record<string, unknown> {
  const inp = item.input;
  switch (inp.kind) {
    case 'typed':
    case 'handwriting':
    case 'voice':
      return { text: 'xx-wrong-xx' };
    case 'mcq':
      return {
        optionId: inp.options!.find((o) => o.id !== inp.correctOptionId)!.id,
      };
    case 'true_false':
      return { value: !inp.correct };
    case 'tap_region':
      return { regionId: 'nope' };
    case 'emoji':
      return { emoji: inp.emojiOptions!.find((e) => e !== inp.correctEmoji) };
    case 'drag_bucket':
      return {
        assignments: Object.fromEntries(doc.items.map((i) => [i.id, 'nope'])),
      };
    case 'drag_order': {
      // Rotating by one moves every item off its slot (a reversal keeps the middle one).
      const order = [...doc.items]
        .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
        .map((i) => i.id);
      return { order: [...order.slice(1), order[0]] };
    }
    case 'slider':
      return { value: (inp.range?.max ?? 0) + 1000 };
    case 'point_map':
      return {
        lat: -inp.correctPoint!.lat,
        lng: inp.correctPoint!.lng > 0 ? inp.correctPoint!.lng - 180 : 179,
      };
    default:
      return {};
  }
}

const SECRET_FIELDS = [
  'answer',
  'regionId',
  'orderIndex',
  'bucketId',
  'gridCells',
  'poolOptionId',
  'explanation',
];
const SECRET_INPUT = [
  'correctOptionId',
  'correct',
  'correctValue',
  'correctPoint',
  'correctEmoji',
];

/** Every answer-bearing field found in a client copy of a document. */
export function leaksOf(doc: QuizDocument): string[] {
  const leaks: string[] = [];
  for (const it of doc.items) {
    for (const f of SECRET_FIELDS) if (f in it) leaks.push(`${it.id}.${f}`);
    if (doc.format === 'PICTURE_BOX' && 'mediaId' in it)
      leaks.push(`${it.id}.mediaId`);
    for (const f of SECRET_INPUT)
      if (f in it.input) leaks.push(`${it.id}.input.${f}`);
  }
  for (const c of doc.grid?.cells ?? [])
    if ('answer' in c) leaks.push(`grid(${c.row},${c.col}).answer`);
  return leaks;
}

const schemas = new JsonSchemaService();
/** Ajv against contracts/schemas/quiz-document.schema.json; empty when valid. */
export const quizDocumentErrors = (doc: unknown): string[] =>
  schemas.validate('quiz-document', doc);

/** Asserts a coded error body. */
export function expectCoded(res: Response, status: number, code: string) {
  if (res.status !== status || res.body?.code !== code)
    throw new Error(
      `expected ${status} ${code}, got ${res.status} ${JSON.stringify(res.body).slice(0, 400)}`,
    );
}

/** A minimal valid CLASSIC document with typed answers. */
export function classicDoc(n = 3): QuizDocument {
  return {
    version: 1,
    format: 'CLASSIC',
    settings: { defaultInput: 'typed', allowedInputs: ['typed'] },
    items: Array.from({ length: n }, (_, i) => ({
      id: `i${i + 1}`,
      prompt: { kind: 'text', text: `Question ${i + 1}` },
      input: { kind: 'typed' },
      answer: { canonical: `answer${i + 1}`, aliases: [] },
    })),
  };
}

/**
 * Uploads a generated PNG through presign → PUT → complete and waits until the
 * media worker finishes. The presigned URL names the configured public origin,
 * so the PUT goes to the test server under the same path.
 */
export async function uploadImage(
  t: TestApp,
  owner: Actor,
): Promise<{ assetId: string; asset: Record<string, any> }> {
  const png = await sharp({
    create: {
      width: 640,
      height: 480,
      channels: 3,
      background: { r: 30, g: 120, b: 200 },
    },
  })
    .png()
    .toBuffer();
  const c = client(t, owner);
  const presign = await c.post('/media/presign', {
    kind: 'IMAGE',
    mime: 'image/png',
    bytes: png.length,
    attribution: 'e2e',
  });
  if (presign.status !== 201)
    throw new Error(
      `presign ${presign.status} ${JSON.stringify(presign.body)}`,
    );
  const url = new URL(presign.body.uploadUrl as string);
  let put = t.http[String(presign.body.method ?? 'PUT').toLowerCase() as 'put'](
    `${url.pathname}${url.search}`,
  );
  for (const [k, v] of Object.entries(
    (presign.body.headers ?? {}) as Record<string, string>,
  ))
    put = put.set(k, v);
  const up = await put.send(png);
  if (up.status >= 300) throw new Error(`upload ${up.status}`);
  const assetId = presign.body.assetId as string;
  let asset = (await c.post(`/media/${assetId}/complete`, {})).body;
  for (let i = 0; i < 80 && asset.status === 'PROCESSING'; i++) {
    await new Promise((r) => setTimeout(r, 250));
    asset = (await c.get(`/media/${assetId}`)).body;
  }
  return { assetId, asset };
}
