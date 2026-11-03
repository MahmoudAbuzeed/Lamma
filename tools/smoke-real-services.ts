/**
 * Runs the AI and speech paths against the real providers. Needs the API started with
 * ANTHROPIC_API_KEY and AZURE_SPEECH_KEY/REGION in its environment; spends a few cents.
 *   npx ts-node -P tsconfig.seed.json tools/smoke-real-services.ts --base http://localhost:3100/api
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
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
  await sleep(150);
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
const has = (hay: unknown, needles: string[]) =>
  needles.some((n) =>
    JSON.stringify(hay ?? '')
      .toLowerCase()
      .includes(n.toLowerCase()),
  );

async function upload(token: string, png: Buffer) {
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
    token,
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
    token,
  );
  for (let i = 0; i < 60 && asset.status === 'PROCESSING'; i++) {
    await sleep(500);
    asset = await api<Json>(`/media/${presign.assetId}`, {}, token);
  }
  return asset;
}

async function main() {
  const [s1, s2] = await Promise.all([
    login('tester1@dev.local'),
    login('tester2@dev.local'),
  ]);
  const t1 = s1.accessToken as string;
  const t2 = s2.accessToken as string;
  const health = await api<Json>(
    '/admin/ai-usage',
    {},
    (await login('admin@dev.local')).accessToken,
  ).catch(() => ({}));
  console.log('ai-health:', JSON.stringify(health).slice(0, 200));

  // ── Aliases with the AI pass
  const al = await api<Json>(
    '/studio/aliases',
    {
      method: 'POST',
      body: JSON.stringify({
        lang: 'ar-EG',
        items: [
          { id: 'a', canonical: 'القاهرة' },
          { id: 'b', canonical: 'عادل إمام' },
        ],
      }),
    },
    t1,
  );
  const aiSug = (al.items as Json[]).flatMap((i) =>
    (i.suggestions as Json[]).filter((x) => x.source === 'ai'),
  );
  check(
    'aliases: AI pass ran and proposed transliterations',
    al.ai === true && aiSug.length >= 1,
    JSON.stringify(aiSug).slice(0, 160),
  );

  // ── Crossword clues
  const clues = await api<Json>(
    '/studio/grid/clues',
    {
      method: 'POST',
      body: JSON.stringify({
        lang: 'ar-EG',
        theme: 'مصر',
        words: [
          { id: 'w1', answer: 'القاهرة' },
          { id: 'w2', answer: 'النيل' },
        ],
      }),
    },
    t1,
  );
  check(
    'grid clues: two clues without the answer inside',
    clues.clues.length === 2 &&
      clues.clues.every(
        (c: Json) =>
          c.clue.length > 3 &&
          !c.clue.includes('القاهرة') &&
          !c.clue.includes('النيل'),
      ),
    JSON.stringify(clues.clues),
  );

  // ── Image: Egyptian flag → moderation + item suggestion
  const flag = await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="900" height="200" fill="#CE1126"/><rect y="200" width="900" height="200" fill="#fff"/><rect y="400" width="900" height="200" fill="#000"/><circle cx="450" cy="300" r="60" fill="#C09300"/></svg>',
    ),
  )
    .png()
    .toBuffer();
  const asset = await upload(t1, flag);
  check(
    'image moderation verdict from the AI',
    asset.status === 'READY' &&
      asset.moderation?.status === 'ok' &&
      Array.isArray(asset.moderation.tags),
    JSON.stringify(asset.moderation),
  );
  const sg = await api<Json>(
    `/studio/images/${asset.id}/suggest`,
    { method: 'POST', body: JSON.stringify({ lang: 'ar-EG' }) },
    t1,
  );
  check(
    'image suggestion recognises the flag',
    has(sg, ['مصر', 'egypt']) && sg.decoys.length >= 1,
    JSON.stringify({
      subject: sg.subject,
      answer: sg.answer,
      tags: sg.tags,
    }).slice(0, 200),
  );

  // ── Handwriting fallback (printed text is the easy case)
  const ink = await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="600" height="200" fill="#fff"/><text x="40" y="130" font-family="Helvetica, Arial" font-size="96" fill="#111">Cairo</text></svg>',
    ),
  )
    .png()
    .toBuffer();
  const hw = await api<Json>(
    '/recognition/handwriting',
    {
      method: 'POST',
      body: JSON.stringify({
        imageBase64: ink.toString('base64'),
        mime: 'image/png',
        lang: 'en',
      }),
    },
    t2,
  );
  check(
    'handwriting candidates via vision',
    (hw.candidates as Json[]).some((c) => c.normalized === 'cairo'),
    JSON.stringify(hw.candidates),
  );

  // ── TTS (Azure) → STT (Azure)
  const tts = await api<Json>(
    '/studio/tts',
    {
      method: 'POST',
      body: JSON.stringify({
        text: 'عاصمة مصر هي القاهرة',
        lang: 'ar-EG',
        style: 'cheerful',
      }),
    },
    t1,
  );
  const url = (JSON.stringify(tts).match(/https?:\/\/[^"\\]+/) ?? [])[0];
  check(
    'tts rendered an audio asset',
    !!url,
    JSON.stringify(tts).slice(0, 160),
  );
  const mp3 = Buffer.from(await (await fetch(url!)).arrayBuffer());
  check('tts audio has bytes', mp3.length > 2000, `${mp3.length} bytes`);
  const dir = mkdtempSync(join(tmpdir(), 'tts-'));
  writeFileSync(join(dir, 'in.mp3'), mp3);
  execFileSync('ffmpeg', [
    '-y',
    '-loglevel',
    'error',
    '-i',
    join(dir, 'in.mp3'),
    '-ac',
    '1',
    '-ar',
    '16000',
    join(dir, 'out.wav'),
  ]);
  const wav = readFileSync(join(dir, 'out.wav'));
  const stt = await api<Json>(
    '/recognition/voice',
    {
      method: 'POST',
      body: JSON.stringify({
        audioBase64: wav.toString('base64'),
        mime: 'audio/wav',
        lang: 'ar-EG',
      }),
    },
    t2,
  );
  check(
    'stt transcribed the synthesized sentence',
    has(stt.candidates, ['القاهرة', 'القاهره']),
    JSON.stringify(stt.candidates),
  );

  // ── Quiz: AI draft, publish → pre-review → LAB, referee
  const draft = await api<Json>(
    '/studio/quizzes',
    {
      method: 'POST',
      body: JSON.stringify({
        title: `Real AI ${Date.now() % 100000}`,
        format: 'CLASSIC',
        lang: 'ar-EG',
      }),
    },
    t1,
  );
  const drafted = await api<Json>(
    `/studio/quizzes/${draft.id}/ai-draft`,
    {
      method: 'POST',
      body: JSON.stringify({
        topic: 'عواصم الدول العربية',
        count: 5,
        lang: 'ar-EG',
        difficulty: 'EASY',
      }),
    },
    t1,
  );
  const items = (drafted.doc?.items ?? drafted.items ?? []) as Json[];
  check(
    'ai draft produced items with answers',
    items.length >= 3 &&
      items.every((i) => i.answer?.canonical || i.input?.correctOptionId),
    `${items.length} items`,
  );
  const src = JSON.parse(
    readFileSync(
      resolve(__dirname, '../contracts/fixtures/classic-1.json'),
      'utf8',
    ),
  ) as { doc: QuizDocument };
  const doc = JSON.parse(JSON.stringify(src.doc)) as QuizDocument;
  doc.items[0].answer = { canonical: 'القاهرة', aliases: ['Cairo'] };
  await api(
    `/studio/quizzes/${draft.id}/draft`,
    { method: 'PUT', body: JSON.stringify({ doc, tags: ['smoke-real'] }) },
    t1,
  );
  await api(`/studio/quizzes/${draft.id}/publish`, { method: 'POST' }, t1);
  let status = 'REVIEW';
  for (let i = 0; i < 60; i++) {
    const d = await api<Json>(`/studio/quizzes/${draft.id}`, {}, t1);
    status = d.status;
    if (status !== 'REVIEW') break;
    await sleep(1000);
  }
  check('pre-review passed the quiz into the Lab', status === 'LAB', status);
  const live = await api<Json>(`/quizzes/${draft.id}`, {}, t2);
  const version = live.quiz?.publishedVersion ?? live.publishedVersion ?? 1;
  const translit = await api<Json>(
    `/quizzes/${draft.id}/disputes`,
    {
      method: 'POST',
      body: JSON.stringify({ itemId: doc.items[0].id, typed: 'Al Qahira' }),
    },
    t2,
  );
  check(
    'referee accepts a transliteration',
    translit.accepted === true && translit.source === 'ai',
    JSON.stringify(translit),
  );
  await sleep(1100);
  const wrongCity = await api<Json>(
    `/quizzes/${draft.id}/disputes`,
    {
      method: 'POST',
      body: JSON.stringify({ itemId: doc.items[0].id, typed: 'Alexandria' }),
    },
    t2,
  );
  check(
    'referee rejects a different city',
    wrongCity.accepted === false && wrongCity.source === 'ai',
    JSON.stringify(wrongCity),
  );
  const nowOk = await api<Json>(
    `/quizzes/${draft.id}/check`,
    {
      method: 'POST',
      body: JSON.stringify({
        version,
        itemId: doc.items[0].id,
        payload: { text: 'al qahira' },
      }),
    },
    t2,
  );
  check('accepted alias is live', nowOk.isCorrect === true);
  await api(`/studio/quizzes/${draft.id}`, { method: 'DELETE' }, t1);

  // AI pack: theme pick (Haiku), one generated quiz (Sonnet) and the verifier pass.
  const ta = (await login('admin@dev.local')).accessToken as string;
  const flagWas = (
    (await api<Json[]>('/admin/feature-flags', {}, ta)).find(
      (f) => f.key === 'ai_packs',
    ) ?? { enabled: false }
  ).enabled as boolean;
  await api(
    '/admin/feature-flags/ai_packs',
    { method: 'PUT', body: JSON.stringify({ enabled: true }) },
    ta,
  );
  let pack = await api<Json>(
    '/packs/ai',
    { method: 'POST', body: JSON.stringify({ lang: 'ar-EG' }) },
    t2,
  );
  for (let i = 0; i < 90 && pack.status === 'PENDING'; i++) {
    await sleep(2000);
    pack = await api<Json>(`/packs/ai/${pack.id}`, {}, t2);
  }
  check(
    'AI pack is READY',
    pack.status === 'READY' && pack.generator === 'AI',
    `${pack.status} ${pack.generator} ${pack.failReason ?? ''} ${pack.degradedReason ?? ''}`,
  );
  const made = (pack.items ?? []).find((i: Json) => i.source === 'GENERATED');
  check(
    'pack has a generated quiz, or says why not',
    !!made || !!pack.degradedReason || (pack.items ?? []).length >= 4,
    `items=${(pack.items ?? []).map((i: Json) => i.source).join(',')}`,
  );
  if (made) {
    const mine = await api<Json>(`/quizzes/${made.quiz.id}`, {}, t2);
    check(
      'generated quiz is readable by its recipient with answer keys',
      !!mine.doc && !!mine.answerKeys && mine.isAiGenerated === true,
    );
    const leak = await raw(`/quizzes/${made.quiz.id}`, {}, t1);
    check(
      'generated quiz is hidden from others',
      leak.status === 404,
      `${leak.status}`,
    );
  }
  await api(
    '/admin/feature-flags/ai_packs',
    { method: 'PUT', body: JSON.stringify({ enabled: flagWas }) },
    ta,
  );

  const usage = await api<Json>('/admin/ai-usage', {}, ta).catch(() => null);
  if (usage) console.log('ai usage:', JSON.stringify(usage).slice(0, 300));
  console.log(
    failures ? `\n${failures} failure(s)` : '\nREAL SERVICES SMOKE PASSED',
  );
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
