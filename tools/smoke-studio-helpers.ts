/**
 * Creator helpers: aliases, grid numbering/clues, image suggestion, collaborators, version
 * history, creator analytics and the AI referee. AI-backed calls accept 503 when no key is set.
 *   npx ts-node -P tsconfig.seed.json tools/smoke-studio-helpers.ts --base http://localhost:3100/api
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import sharp from 'sharp';
import type { QuizDocument } from '../src/quiz/quiz-document';

const BASE = process.argv.includes('--base')
  ? process.argv[process.argv.indexOf('--base') + 1]
  : 'http://localhost:3100/api';
type Json = Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (label: string, ok: boolean, detail = '') => {
  if (!ok) failures += 1;
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` ${detail}` : ''}`);
};
async function raw(
  path: string,
  init: RequestInit = {},
  token?: string,
): Promise<{ status: number; body: Json }> {
  await sleep(120);
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: `Bearer ${token}` }),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Json) : {} };
}
async function api<T = Json>(
  path: string,
  init: RequestInit = {},
  token?: string,
): Promise<T> {
  const r = await raw(path, init, token);
  if (r.status >= 400)
    throw new Error(
      `${init.method ?? 'GET'} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`,
    );
  return r.body as T;
}
const login = (email: string) =>
  api<Json>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'Passw0rd!' }),
  });
const aiOk = (status: number) =>
  status === 200 || status === 201 || status === 503;

async function main() {
  const [s1, s2] = await Promise.all([
    login('tester1@dev.local'),
    login('tester2@dev.local'),
  ]);
  const t1 = s1.accessToken as string;
  const t2 = s2.accessToken as string;

  // ── Aliases (rule-based always; AI when configured)
  const al = await api<Json>(
    '/studio/aliases',
    {
      method: 'POST',
      body: JSON.stringify({
        lang: 'ar-EG',
        items: [
          { id: 'a', canonical: 'عبد الله' },
          { id: 'b', canonical: 'The Godfather (1972)' },
          { id: 'c', canonical: 'القاهرة', aliases: ['كايرو'] },
        ],
      }),
    },
    t1,
  );
  const sug = (id: string) =>
    (al.items.find((i: Json) => i.id === id)?.suggestions ?? []) as Json[];
  check(
    'rule alias: joined particle name',
    sug('a').some((x) => x.text === 'عبدالله' && x.source === 'rule'),
    JSON.stringify(sug('a')),
  );
  check(
    'rule alias: parenthetical stripped',
    sug('b').some((x) => x.text === 'The Godfather'),
    JSON.stringify(sug('b')),
  );
  check(
    'no redundant alias for forms the matcher already folds',
    !sug('c').some((x) => x.source === 'rule'),
    JSON.stringify(sug('c')),
  );
  check('ai flag reported', typeof al.ai === 'boolean', String(al.ai));

  // ── Grid numbering + clues
  const slots = await api<Json>(
    '/studio/grid/slots',
    {
      method: 'POST',
      body: JSON.stringify({
        rows: 3,
        cols: 3,
        cells: [{ row: 1, col: 1, block: true }],
      }),
    },
    t1,
  );
  check(
    'grid numbering',
    JSON.stringify(slots.numbers.map((n: Json) => n.number)) === '[1,2,3]' &&
      slots.slots.length === 4,
    JSON.stringify(
      slots.slots.map((s: Json) => `${s.number}${s.direction[0]}`),
    ),
  );
  const clues = await raw(
    '/studio/grid/clues',
    {
      method: 'POST',
      body: JSON.stringify({
        lang: 'ar-EG',
        words: [
          { id: 'w1', answer: 'القاهرة' },
          { id: 'w2', answer: 'النيل' },
        ],
      }),
    },
    t1,
  );
  check(
    'grid clues: AI or 503',
    aiOk(clues.status) &&
      (clues.status === 503 || clues.body.clues.length === 2),
    `${clues.status} ${clues.body.code ?? ''}`,
  );

  // ── Image → item suggestion (needs a processed image)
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
  const presign = await api<Json>(
    '/media/presign',
    {
      method: 'POST',
      body: JSON.stringify({
        kind: 'IMAGE',
        mime: 'image/png',
        bytes: png.length,
        attribution: 'smoke',
      }),
    },
    t1,
  );
  const put = await fetch(presign.uploadUrl, {
    method: presign.method,
    headers: presign.headers,
    body: new Uint8Array(png),
  });
  if (!put.ok) throw new Error(`upload ${put.status}`);
  let asset = await api<Json>(
    `/media/${presign.assetId}/complete`,
    { method: 'POST', body: '{}' },
    t1,
  );
  for (let i = 0; i < 40 && asset.status === 'PROCESSING'; i++) {
    await sleep(500);
    asset = await api<Json>(`/media/${presign.assetId}`, {}, t1);
  }
  check(
    'image processed with a moderation verdict',
    asset.status === 'READY' &&
      ['ok', 'skipped'].includes(asset.moderation?.status),
    `${asset.status} ${asset.moderation?.status}`,
  );
  const sg = await raw(
    `/studio/images/${presign.assetId}/suggest`,
    { method: 'POST', body: JSON.stringify({ lang: 'ar-EG' }) },
    t1,
  );
  check(
    'image suggestion: AI or 503',
    aiOk(sg.status) &&
      (sg.status === 503 || typeof sg.body.answer === 'string'),
    `${sg.status}`,
  );
  const notMine = await raw(
    `/studio/images/${presign.assetId}/suggest`,
    { method: 'POST', body: JSON.stringify({}) },
    t2,
  );
  check(
    "image suggestion refuses someone else's asset",
    notMine.status === 403 || notMine.status === 404,
    String(notMine.status),
  );

  // ── Draft with a Latin alias, collaborators, versions
  const src = JSON.parse(
    readFileSync(
      resolve(__dirname, '../contracts/fixtures/classic-1.json'),
      'utf8',
    ),
  ) as { doc: QuizDocument };
  const doc = JSON.parse(JSON.stringify(src.doc)) as QuizDocument;
  doc.items[0].answer = { canonical: 'القاهرة', aliases: ['Cairo'] };
  const draft = await api<Json>(
    '/studio/quizzes',
    {
      method: 'POST',
      body: JSON.stringify({
        title: `Helpers ${Date.now() % 100000}`,
        format: 'CLASSIC',
        lang: 'ar-EG',
      }),
    },
    t1,
  );
  await api(
    `/studio/quizzes/${draft.id}/draft`,
    { method: 'PUT', body: JSON.stringify({ doc, tags: ['smoke-helpers'] }) },
    t1,
  );
  const before = await raw(`/studio/quizzes/${draft.id}`, {}, t2);
  const added = await api<Json[]>(
    `/studio/quizzes/${draft.id}/collaborators`,
    {
      method: 'POST',
      body: JSON.stringify({ userId: s2.user.id, role: 'EDITOR' }),
    },
    t1,
  );
  const after = await raw(`/studio/quizzes/${draft.id}`, {}, t2);
  check(
    'collaborator gains draft access',
    before.status === 403 &&
      added.some((c) => c.id === s2.user.id && c.role === 'EDITOR') &&
      after.status === 200,
    `${before.status}/${after.status}`,
  );
  const self = await raw(
    `/studio/quizzes/${draft.id}/collaborators`,
    { method: 'POST', body: JSON.stringify({ userId: s1.user.id }) },
    t1,
  );
  const notAuthor = await raw(
    `/studio/quizzes/${draft.id}/collaborators`,
    { method: 'POST', body: JSON.stringify({ username: 'nobody' }) },
    t2,
  );
  check(
    'author-only and no self-add',
    self.status === 400 && notAuthor.status === 403,
    `${self.status}/${notAuthor.status}`,
  );
  await api(
    `/studio/quizzes/${draft.id}/collaborators/${s2.user.id}`,
    { method: 'DELETE' },
    t1,
  );
  const gone = await raw(`/studio/quizzes/${draft.id}`, {}, t2);
  check(
    'removed collaborator loses access',
    gone.status === 403,
    String(gone.status),
  );

  const pub = await api<Json>(
    `/studio/quizzes/${draft.id}/publish`,
    { method: 'POST' },
    t1,
  );
  const v1 = pub.quiz?.publishedVersion ?? pub.publishedVersion ?? 1;
  await api(
    `/studio/quizzes/${draft.id}/draft`,
    { method: 'PUT', body: JSON.stringify({ title: 'Helpers v2 draft' }) },
    t1,
  );
  const versions = await api<Json[]>(
    `/studio/quizzes/${draft.id}/versions`,
    {},
    t1,
  );
  check(
    'version history lists live + draft',
    versions.length === 2 &&
      versions.some((v) => v.isLive && v.version === v1) &&
      versions.some((v) => v.isDraft && v.version === v1 + 1),
    JSON.stringify(versions.map((v) => [v.version, v.isLive, v.isDraft])),
  );
  const one = await api<Json>(
    `/studio/quizzes/${draft.id}/versions/${v1}`,
    {},
    t1,
  );
  check(
    'a version returns its document',
    one.doc?.items?.length === doc.items.length,
  );
  const restored = await api<Json>(
    `/studio/quizzes/${draft.id}/versions/${v1}/restore`,
    { method: 'POST' },
    t1,
  );
  check(
    'restore copies the version into the draft',
    restored.draftVersion === v1 + 1 &&
      restored.doc.items[0].answer.canonical === 'القاهرة',
  );

  // ── Plays feed creator analytics
  const live = await api<Json>(`/quizzes/${draft.id}`, {}, t2);
  const version = live.quiz?.publishedVersion ?? live.publishedVersion ?? v1;
  const correct = doc.items.map((i) => ({
    itemId: i.id,
    payload: { text: i.answer!.canonical },
    latencyMs: 1200,
  }));
  await api(
    `/quizzes/${draft.id}/plays`,
    {
      method: 'POST',
      body: JSON.stringify({
        version,
        modeId: 'classic',
        durationMs: 20000,
        answers: correct,
      }),
    },
    t2,
  );
  const oneWrong = correct.map((a, i) =>
    i === 0 ? { ...a, payload: { text: 'xx' } } : a,
  );
  await api(
    `/quizzes/${draft.id}/plays`,
    {
      method: 'POST',
      body: JSON.stringify({
        version,
        modeId: 'classic',
        durationMs: 25000,
        answers: oneWrong,
      }),
    },
    t2,
  );
  const an = await api<Json>(
    `/studio/quizzes/${draft.id}/analytics?days=7`,
    {},
    t1,
  );
  const i1 = (an.items as Json[])?.find((x) => x.itemId === doc.items[0].id);
  check(
    'analytics counts plays and per-item correct rate',
    an.window.plays === 2 && i1?.shown === 2 && i1.correctRate === 50,
    JSON.stringify({ plays: an.window?.plays, i1 }),
  );
  check(
    'popular wrong answers listed',
    i1?.popularWrong?.[0]?.text === 'xx' && i1.popularWrong[0].count === 1,
  );
  check(
    'daily series present',
    Array.isArray(an.series) &&
      an.series.length >= 1 &&
      an.series[0].plays >= 2,
  );
  const stranger = await raw(`/studio/quizzes/${draft.id}/analytics`, {}, t2);
  check(
    'analytics are creator-only',
    stranger.status === 403,
    String(stranger.status),
  );

  // ── AI referee
  const near = await api<Json>(
    `/quizzes/${draft.id}/disputes`,
    {
      method: 'POST',
      body: JSON.stringify({ itemId: doc.items[0].id, typed: 'Cairoo' }),
    },
    t2,
  );
  check(
    'near miss accepted by fuzzy matching and stored as alias',
    near.accepted === true &&
      near.source === 'fuzzy' &&
      near.alias === 'Cairoo',
    JSON.stringify(near),
  );
  const nowOk = await api<Json>(
    `/quizzes/${draft.id}/check`,
    {
      method: 'POST',
      body: JSON.stringify({
        version,
        itemId: doc.items[0].id,
        payload: { text: 'cairoo' },
      }),
    },
    t2,
  );
  check(
    'the alias now counts for everyone',
    nowOk.isCorrect === true,
    JSON.stringify(nowOk).slice(0, 80),
  );
  await sleep(1100);
  const already = await api<Json>(
    `/quizzes/${draft.id}/disputes`,
    {
      method: 'POST',
      body: JSON.stringify({ itemId: doc.items[0].id, typed: 'القاهره' }),
    },
    t2,
  );
  check(
    'an answer the matcher already accepts is reported as such',
    already.accepted === true && already.source === 'match',
  );
  await sleep(1100);
  const far = await api<Json>(
    `/quizzes/${draft.id}/disputes`,
    {
      method: 'POST',
      body: JSON.stringify({ itemId: doc.items[0].id, typed: 'Paris' }),
    },
    t2,
  );
  check(
    'a different answer is not accepted (AI or rules)',
    far.accepted === false && ['ai', 'rules'].includes(far.source),
    JSON.stringify(far),
  );
  await sleep(1100);
  const mcqDispute = await raw(
    `/quizzes/${draft.id}/disputes`,
    { method: 'POST', body: JSON.stringify({ itemId: 'nope', typed: 'x' }) },
    t2,
  );
  check('unknown item → 404', mcqDispute.status === 404);

  await api(`/studio/quizzes/${draft.id}`, { method: 'DELETE' }, t1);
  console.log(
    failures ? `\n${failures} failure(s)` : '\nSTUDIO HELPERS SMOKE PASSED',
  );
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
