/**
 * AI packs: flag gate, request (the rules fallback when no AI key is set; the AI build is polled
 * when a key is present), read, isolation, play with context PACK, feedback, listing, throttle,
 * admin list and retract.
 *   npx ts-node -P tsconfig.seed.json tools/smoke-packs.ts --base http://localhost:3100/api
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
const setFlag = (token: string, enabled: boolean) =>
  api(
    '/admin/feature-flags/ai_packs',
    { method: 'PUT', body: JSON.stringify({ enabled }) },
    token,
  );
/** Polls a PENDING pack (an AI build when a key is configured) until it settles. */
async function settled(id: string, token: string): Promise<Json> {
  let pack = await api<Json>(`/packs/ai/${id}`, {}, token);
  for (let i = 0; i < 90 && pack.status === 'PENDING'; i++) {
    await sleep(2000);
    pack = await api<Json>(`/packs/ai/${id}`, {}, token);
  }
  return pack;
}

async function main() {
  const [admin, s2, s3] = await Promise.all([
    login('admin@dev.local'),
    login('tester2@dev.local'),
    login('tester3@dev.local'),
  ]);
  const ta = admin.accessToken as string;
  const t2 = s2.accessToken as string;
  const t3 = s3.accessToken as string;

  // The flag is seeded off and fail-closed. Probed as tester3 because the
  // per-route throttle (one request per 10 s) runs before the flag check.
  await setFlag(ta, false);
  const off = await raw('/packs/ai', { method: 'POST', body: '{}' }, t3);
  check(
    'flag off → 403 AI_PACKS_OFF',
    off.status === 403 && off.body.code === 'AI_PACKS_OFF',
    `${off.status} ${off.body.code ?? ''}`,
  );

  await setFlag(ta, true);
  // POST /packs/ai allows one request per 10 s; let the probe's window pass.
  await sleep(10_200);
  const created = await api<Json>(
    '/packs/ai',
    { method: 'POST', body: JSON.stringify({ lang: 'ar-EG' }) },
    t2,
  );
  check(
    'pack created',
    !!created.id && ['READY', 'PENDING'].includes(created.status),
    `${created.status} ${created.generator}`,
  );
  let pack = await settled(created.id, t2);
  check(
    'pack READY',
    pack.status === 'READY',
    `${pack.status} ${pack.failReason ?? ''} ${pack.degradedReason ?? ''}`,
  );
  check(
    'pack has at least 2 items',
    pack.items.length >= 2,
    String(pack.items.length),
  );
  check(
    'pack carries a theme and a title',
    !!pack.title && !!pack.theme?.subcategory?.id && !!pack.theme?.category?.id,
    `${pack.title} / ${pack.theme?.subcategory?.slug}`,
  );
  check(
    'items are unplayed quiz cards',
    pack.items.every(
      (i: Json) =>
        i.played === false && i.quiz?.id && i.quiz?.title && i.quiz?.author,
    ),
  );
  check(
    'AI-written items are labelled',
    pack.items.every(
      (i: Json) =>
        i.source === 'CATALOGUE' ||
        (i.quiz.isAiGenerated === true &&
          i.quiz.author.username === 'lamma_ai'),
    ),
    pack.items.map((i: Json) => i.source).join(','),
  );
  console.log(
    `  generator=${pack.generator} degraded=${pack.degradedReason ?? '-'} items=${pack.items
      .map((i: Json) => i.source)
      .join(',')}`,
  );

  const other = await raw(`/packs/ai/${pack.id}`, {}, t3);
  check(
    'another user cannot read the pack',
    other.status === 404,
    `${other.status}`,
  );
  const generated = pack.items.find((i: Json) => i.source !== 'CATALOGUE');
  if (generated) {
    const leak = await raw(`/quizzes/${generated.quiz.id}`, {}, t3);
    check(
      'an AI-written quiz is hidden from other users',
      leak.status === 404,
      `${leak.status}`,
    );
    const search = await api<Json>(
      `/search?q=${encodeURIComponent(generated.quiz.title.slice(0, 12))}&lang=ar-EG`,
    );
    const hits: Json[] = Array.isArray(search) ? search : (search.items ?? []);
    check(
      'an AI-written quiz is absent from search',
      !hits.some((q) => q.id === generated.quiz.id),
    );
  }

  // Play the first item through the normal play flow with the pack context.
  const item = pack.items[0];
  const quiz = await api<Json>(`/quizzes/${item.quiz.id}`, {}, t2);
  const mode =
    quiz.modes.find((m: Json) => m.slug === 'classic') ??
    quiz.modes.find((m: Json) => !m.rules?.bingo?.enabled) ??
    quiz.modes[0];
  const play = await api<Json>(
    `/quizzes/${item.quiz.id}/plays`,
    {
      method: 'POST',
      body: JSON.stringify({
        version: quiz.publishedVersion,
        modeId: mode.id,
        durationMs: 5000,
        finished: true,
        context: 'PACK',
        packId: pack.id,
        answers: [],
      }),
    },
    t2,
  );
  check('pack play is scored', typeof play.score === 'number' && !!play.playId);
  pack = await api<Json>(`/packs/ai/${pack.id}`, {}, t2);
  check(
    'played item is marked and progress moves',
    pack.items[0].played === true && pack.progress.played === 1,
    JSON.stringify(pack.progress),
  );

  const fb = await api<Json>(
    `/packs/ai/${pack.id}/feedback`,
    {
      method: 'POST',
      body: JSON.stringify({
        reaction: 'down',
        quizId: item.quiz.id,
        reason: 'wrong_answer',
      }),
    },
    t2,
  );
  check(
    'quiz feedback recorded; a report opens only for AI-written quizzes',
    fb.ok === true && fb.reported === (item.source !== 'CATALOGUE'),
    JSON.stringify(fb),
  );
  const fbPack = await api<Json>(
    `/packs/ai/${pack.id}/feedback`,
    { method: 'POST', body: JSON.stringify({ reaction: 'up' }) },
    t2,
  );
  check('pack feedback recorded', fbPack.ok === true);
  pack = await api<Json>(`/packs/ai/${pack.id}`, {}, t2);
  check(
    'reactions are returned',
    pack.reaction === 'up' && pack.items[0].reaction === 'down',
    `${pack.reaction} ${pack.items[0].reaction}`,
  );
  const stranger = await raw(
    `/packs/ai/${pack.id}/feedback`,
    { method: 'POST', body: JSON.stringify({ reaction: 'up' }) },
    t3,
  );
  check(
    'strangers cannot rate the pack',
    stranger.status === 404,
    `${stranger.status}`,
  );

  const mine = await api<Json>('/packs/ai/mine', {}, t2);
  check(
    'mine lists the pack',
    mine.items.some((p: Json) => p.id === pack.id) && 'nextCursor' in mine,
  );

  const again = await raw('/packs/ai', { method: 'POST', body: '{}' }, t2);
  check(
    'a second request within 10 s is throttled',
    again.status === 429,
    `${again.status}`,
  );

  const list = await api<Json>('/admin/ai-packs?status=READY', {}, ta);
  const row = list.items.find((p: Json) => p.id === pack.id);
  check(
    'admin list shows the pack with its user',
    !!row && row.user?.id === s2.user.id,
  );
  await api(`/admin/ai-packs/${pack.id}/retract`, { method: 'POST' }, ta);
  pack = await api<Json>(`/packs/ai/${pack.id}`, {}, t2);
  check('retract expires the pack', pack.status === 'EXPIRED', pack.status);
  if (generated) {
    const gone = await raw(`/quizzes/${generated.quiz.id}`, {}, t2);
    check(
      'retract removes the AI-written quiz',
      gone.status === 404,
      `${gone.status}`,
    );
  }

  await setFlag(ta, false);
  console.log(failures ? `\n${failures} failure(s)` : '\nPACKS SMOKE PASSED');
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
