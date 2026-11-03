/**
 * Studio imports, publishing, community, discovery, curation, reports and admin.
 *   npx ts-node -P tsconfig.seed.json tools/smoke-platform.ts --base http://localhost:3100/api
 */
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

async function api<T = Json>(
  path: string,
  init: RequestInit = {},
  token?: string,
): Promise<T> {
  await sleep(110);
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: `Bearer ${token}` }),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(
      `${init.method ?? 'GET'} ${path} → ${res.status} ${text.slice(0, 300)}`,
    );
  return text ? (JSON.parse(text) as T) : ({} as T);
}
const login = async (email: string) =>
  (
    await api<Json>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'Passw0rd!' }),
    })
  ).accessToken as string;

async function main() {
  const [t1, t2, admin] = await Promise.all([
    login('tester1@dev.local'),
    login('tester2@dev.local'),
    login('admin@dev.local'),
  ]);

  // Studio imports → document → draft → publish
  const parsed = await api<Json>(
    '/studio/imports/parse',
    {
      method: 'POST',
      body: JSON.stringify({
        text: 'مصر\tالقاهرة\nالسعودية - الرياض\nلبنان: بيروت; بيروت الكبرى\nالأردن | عمّان',
      }),
    },
    t1,
  );
  check(
    'parse paste',
    parsed.items.length === 4 && parsed.suggestedFormat === 'CLASSIC',
    `${parsed.items.length} items`,
  );
  const csv = await api<Json>(
    '/studio/imports/parse',
    {
      method: 'POST',
      body: JSON.stringify({
        kind: 'csv',
        text: 'question,options,correct\nأكبر كوكب؟,المريخ;المشتري;الزهرة,المشتري\nأقرب كوكب للشمس؟,عطارد;الأرض,عطارد\n',
      }),
    },
    t1,
  );
  check(
    'parse csv → MCQ',
    csv.items.length === 2 && csv.suggestedFormat === 'MULTIPLE_CHOICE',
  );
  const doc = await api<Json>(
    '/studio/imports/document',
    {
      method: 'POST',
      body: JSON.stringify({ items: parsed.items, format: 'CLASSIC' }),
    },
    t1,
  );
  check(
    'items → document',
    doc.format === 'CLASSIC' &&
      doc.items.length === 4 &&
      doc.items[2].answer.aliases.length === 1,
  );
  const draft = await api<Json>(
    '/studio/quizzes',
    {
      method: 'POST',
      body: JSON.stringify({
        title: 'عواصم من الاستيراد',
        format: 'CLASSIC',
        lang: 'ar-EG',
        doc,
      }),
    },
    t1,
  );
  const cats = await api<Json[]>('/categories');
  const geo = cats.find((c) => c.slug === 'geography')!;
  const arab = geo.subcategories.find((s: Json) => s.slug === 'arab-world');
  await api(
    `/studio/quizzes/${draft.id}/draft`,
    {
      method: 'PUT',
      body: JSON.stringify({
        categoryId: geo.id,
        subcategoryId: arab.id,
        tags: ['smoke'],
      }),
    },
    t1,
  );
  const published = await api<Json>(
    `/studio/quizzes/${draft.id}/publish`,
    { method: 'POST' },
    t1,
  );
  check(
    'publish (no AI → LAB)',
    published.status === 'LAB' && published.publishedVersion === 1,
    published.status,
  );
  const quizId = draft.id as string;

  // Voices and TTS availability (not configured locally → 503 expected)
  const voices = await api<Json[]>('/studio/voices', {}, t1);
  check('voices listed', voices.length === 6);
  let ttsStatus = 0;
  try {
    await api(
      '/studio/tts',
      {
        method: 'POST',
        body: JSON.stringify({ text: 'مرحبا', lang: 'ar-EG' }),
      },
      t1,
    );
    ttsStatus = 200;
  } catch (e) {
    ttsStatus = Number(String((e as Error).message).match(/→ (\d+)/)?.[1]);
  }
  check(
    'tts without Azure key → 503',
    ttsStatus === 503 || ttsStatus === 200,
    String(ttsStatus),
  );
  let draftStatus = 0;
  try {
    await api(
      `/studio/quizzes/${quizId}/ai-draft`,
      { method: 'POST', body: JSON.stringify({ topic: 'أفلام عادل إمام' }) },
      t1,
    );
    draftStatus = 200;
  } catch (e) {
    draftStatus = Number(String((e as Error).message).match(/→ (\d+)/)?.[1]);
  }
  check(
    'ai-draft without key → 503',
    draftStatus === 503 || draftStatus === 200,
    String(draftStatus),
  );

  // Community
  const c1 = await api<Json>(
    `/quizzes/${quizId}/comments`,
    { method: 'POST', body: JSON.stringify({ body: 'كويز حلو' }) },
    t2,
  );
  const c2 = await api<Json>(
    `/quizzes/${quizId}/comments`,
    {
      method: 'POST',
      body: JSON.stringify({ body: 'شكراً', parentId: c1.id }),
    },
    t1,
  );
  const list = await api<Json>(`/quizzes/${quizId}/comments`);
  check(
    'comments add + reply + list',
    list.items.length === 2 && list.items[1].parentId === c1.id,
  );
  await api(`/comments/${c2.id}`, { method: 'DELETE' }, t1);
  const after = await api<Json>(`/quizzes/${quizId}/comments`);
  check('comment delete', after.items.length === 1);
  const r1 = await api<Json>(
    `/quizzes/${quizId}/rating`,
    { method: 'PUT', body: JSON.stringify({ stars: 4 }) },
    t2,
  );
  const r2 = await api<Json>(
    `/quizzes/${quizId}/rating`,
    { method: 'PUT', body: JSON.stringify({ stars: 5 }) },
    t2,
  );
  check(
    'rating upsert',
    r1.average === 4 && r2.average === 5 && r2.count === 1,
  );
  let ownRate = 0;
  try {
    await api(
      `/quizzes/${quizId}/rating`,
      { method: 'PUT', body: JSON.stringify({ stars: 5 }) },
      t1,
    );
  } catch (e) {
    ownRate = Number(String((e as Error).message).match(/→ (\d+)/)?.[1]);
  }
  check('author cannot rate own quiz', ownRate === 403);
  await api(`/quizzes/${quizId}/favorite`, { method: 'POST' }, t2);
  const favs = await api<Json>('/me/favorites', {}, t2);
  await api(`/quizzes/${quizId}/favorite`, { method: 'DELETE' }, t2);
  const favsAfter = await api<Json>('/me/favorites', {}, t2);
  check(
    'favorite + list + unfavorite',
    favs.items.some((f: Json) => f.quiz.id === quizId) &&
      !favsAfter.items.some((f: Json) => f.quiz.id === quizId),
  );
  const card = await api<Json>(`/quizzes/${quizId}`, {}, t1);
  check(
    'counters on card',
    card.commentsCount === 1 &&
      card.ratingCount === 1 &&
      card.favoritesCount === 0,
    `c=${card.commentsCount} r=${card.ratingCount} f=${card.favoritesCount}`,
  );

  // Discovery
  const search = await api<Json>('/search?q=عواصم&lang=ar-EG');
  check(
    'search Arabic',
    search.items.some((q: Json) => q.id === quizId),
    `${search.items.length} hits`,
  );
  const searchEn = await api<Json>('/search?q=premier league');
  check(
    'search English fuzzy',
    searchEn.items.length >= 1,
    `${searchEn.items.length} hits`,
  );
  const discover = await api<Json>('/discover?lang=ar-EG', {}, t1);
  check(
    'discover sections',
    discover.featured.length > 0 &&
      discover.popular.length > 0 &&
      discover.new.length > 0,
    `featured=${discover.featured.length} popular=${discover.popular.length} new=${discover.new.length} nearYou=${discover.nearYou.length} forYou=${discover.forYou.length}`,
  );
  const random = await api<Json>('/discover/random?lang=ar-EG');
  check('random quiz', !!random.id);
  await api(
    '/auth/me',
    { method: 'PATCH', body: JSON.stringify({ username: 'tester_one' }) },
    t1,
  );
  const creator = await api<Json>('/creators/tester_one');
  check(
    'creator page',
    creator.quizzes.some((q: Json) => q.id === quizId) &&
      creator.totals.quizzes >= 1,
  );

  // Reports + admin resolve
  const rep = await api<Json>(
    '/reports',
    {
      method: 'POST',
      body: JSON.stringify({
        targetType: 'QUIZ',
        targetId: quizId,
        reason: 'wrong_answer',
        details: 'test',
      }),
    },
    t2,
  );
  const dup = await api<Json>(
    '/reports',
    {
      method: 'POST',
      body: JSON.stringify({
        targetType: 'QUIZ',
        targetId: quizId,
        reason: 'wrong_answer',
      }),
    },
    t2,
  );
  check('report + dedupe', !rep.duplicate && dup.duplicate);
  const open = await api<Json>(
    '/admin/curation/reports?status=OPEN',
    {},
    admin,
  );
  check(
    'admin sees open report',
    open.items.some((r: Json) => r.id === rep.id),
  );
  const resolved = await api<Json>(
    `/admin/curation/reports/${rep.id}/resolve`,
    {
      method: 'POST',
      body: JSON.stringify({ action: 'dismiss', note: 'fine' }),
    },
    admin,
  );
  check('report dismissed', resolved.status === 'DISMISSED');

  // Curation: assign tester2 as curator of arab-world, pick, then editor feature
  await api(
    '/admin/curation/curators',
    {
      method: 'POST',
      body: JSON.stringify({
        userId: (await api<Json>('/auth/me', {}, t2)).id,
        subcategoryId: arab.id,
      }),
    },
    admin,
  );
  const roles = await api<Json>('/curation/me', {}, t2);
  check(
    'curator role visible',
    roles.curatorOf.some((c: Json) => c.subcategoryId === arab.id) &&
      roles.trustLevel >= 2,
  );
  const queue = await api<Json>('/curation/queue', {}, t2);
  check(
    'curation queue shows LAB quiz',
    queue.items.some((q: Json) => q.id === quizId),
  );
  const pick = await api<Json>(
    `/quizzes/${quizId}/pick`.replace('/quizzes', '/curation/quizzes'),
    { method: 'POST', body: JSON.stringify({ type: 'CURATOR', note: 'nice' }) },
    t2,
  );
  check('curator pick → CURATOR_PICK', pick.status === 'CURATOR_PICK');
  let forbidden = 0;
  try {
    await api(
      `/curation/quizzes/${quizId}/pick`,
      { method: 'POST', body: JSON.stringify({ type: 'FEATURED' }) },
      t2,
    );
  } catch (e) {
    forbidden = Number(String((e as Error).message).match(/→ (\d+)/)?.[1]);
  }
  check('curator cannot feature', forbidden === 403);
  const featured = await api<Json>(
    `/curation/quizzes/${quizId}/pick`,
    { method: 'POST', body: JSON.stringify({ type: 'FEATURED' }) },
    admin,
  );
  check('admin feature → FEATURED', featured.status === 'FEATURED');
  const unpick = await api<Json>(
    `/curation/quizzes/${quizId}/pick/FEATURED`,
    { method: 'DELETE' },
    admin,
  );
  check(
    'unfeature falls back to CURATOR_PICK',
    unpick.status === 'CURATOR_PICK',
  );
  const applied = await api<Json>(
    '/curation/apply',
    {
      method: 'POST',
      body: JSON.stringify({
        subcategoryId: geo.subcategories[0].id,
        note: 'I know this well',
      }),
    },
    t1,
  );
  const apps = await api<Json>('/admin/curation/applications', {}, admin);
  check(
    'curator application recorded',
    applied.received && apps.items.length >= 1,
  );
  const moderated = await api<Json>(
    `/admin/curation/quizzes/${quizId}/status`,
    {
      method: 'POST',
      body: JSON.stringify({ status: 'UNLISTED', reason: 'smoke' }),
    },
    admin,
  );
  let unlisted = 0;
  try {
    await api(`/quizzes/${quizId}`);
  } catch (e) {
    unlisted = Number(String((e as Error).message).match(/→ (\d+)/)?.[1]);
  }
  check(
    'admin unlist hides quiz',
    moderated.status === 'UNLISTED' && unlisted === 404,
  );

  // Admin
  const stats = await api<Json>('/admin/stats', {}, admin);
  check('admin stats', stats.users.total >= 4 && stats.quizzes.total >= 50);
  const users = await api<Json>('/admin/users?search=tester', {}, admin);
  check('admin user search', users.items.length >= 3);
  const flag = await api<Json>(
    '/admin/feature-flags/gifting',
    { method: 'PUT', body: JSON.stringify({ enabled: true }) },
    admin,
  );
  await api(
    '/admin/feature-flags/gifting',
    { method: 'PUT', body: JSON.stringify({ enabled: false }) },
    admin,
  );
  check('admin flag toggle', flag.enabled === true);
  const usage = await api<Json>('/admin/ai-usage', {}, admin);
  check('admin ai usage', typeof usage.available === 'boolean');
  let nonAdmin = 0;
  try {
    await api('/admin/stats', {}, t1);
  } catch (e) {
    nonAdmin = Number(String((e as Error).message).match(/→ (\d+)/)?.[1]);
  }
  check('non-admin blocked', nonAdmin === 403);

  // Cleanup: remove the smoke quiz
  await api(`/studio/quizzes/${quizId}`, { method: 'DELETE' }, t1);
  console.log(
    failures ? `\n${failures} failure(s)` : '\nPLATFORM SMOKE PASSED',
  );
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
