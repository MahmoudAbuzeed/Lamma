/**
 * Streaks, leagues, badges, Daily Dose + missions, playlists, analytics.
 *   npx ts-node -P tsconfig.seed.json tools/smoke-gamification.ts --base http://localhost:3100/api
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { QuizDocument, Item } from '../src/quiz/quiz-document';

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
  await sleep(100);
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
function correctPayload(doc: QuizDocument, item: Item): Json {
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
    case 'slider':
      return { value: inp.correctValue };
    case 'drag_order':
      return {
        order: [...doc.items]
          .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
          .map((i) => i.id),
      };
    case 'drag_bucket':
      return {
        assignments: Object.fromEntries(
          doc.items.map((i) => [i.id, i.bucketId]),
        ),
      };
    default:
      return {};
  }
}

async function main() {
  const s = await api<Json>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'tester3@dev.local', password: 'Passw0rd!' }),
  });
  const t = s.accessToken as string;
  const admin = (
    await api<Json>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@dev.local', password: 'Passw0rd!' }),
    })
  ).accessToken as string;
  const fixtures = new Map<string, { doc: QuizDocument }>();
  for (const id of ['mcq-1', 'classic-1', 'map-1'])
    fixtures.set(
      id,
      JSON.parse(
        readFileSync(
          resolve(__dirname, `../contracts/fixtures/${id}.json`),
          'utf8',
        ),
      ),
    );
  const list = await api<Json>('/quizzes?limit=50&lang=ar-EG');
  const byTag = (tag: string) =>
    list.items.find((q: Json) => q.tags.includes(`fixture:${tag}`));

  const before = await api<Json>('/me/progress', {}, t);
  // Play a perfect quiz
  const q = byTag('mcq-1');
  const fx = fixtures.get('mcq-1')!;
  const play = await api<Json>(
    `/quizzes/${q.id}/plays`,
    {
      method: 'POST',
      body: JSON.stringify({
        version: q.publishedVersion,
        modeId: 'classic',
        durationMs: 12000,
        answers: fx.doc.items.map((i) => ({
          itemId: i.id,
          payload: correctPayload(fx.doc, i),
          latencyMs: 900,
        })),
      }),
    },
    t,
  );
  check(
    'play returns progress (streak, missions)',
    play.progress?.streak?.currentStreak >= 1 &&
      Array.isArray(play.progress?.missions),
    `streak=${play.progress?.streak?.currentStreak}`,
  );
  const streak = await api<Json>('/me/streak', {}, t);
  check(
    'streak endpoint',
    streak.currentStreak >= 1 && streak.playedToday === true,
  );
  await sleep(2500); // badge queue
  const badges = await api<Json[]>('/me/badges', {}, t);
  check(
    'badge catalogue has at least 120 definitions',
    badges.length >= 120,
    String(badges.length),
  );
  const firstPlay = badges.find((b) => b.slug === 'first-play');
  const perfect = badges.find((b) => b.slug === 'perfect');
  check(
    'badges unlocked after play',
    firstPlay?.level === 1 && (perfect?.level ?? 0) >= 1,
    `first-play=${firstPlay?.level} perfect=${perfect?.level}`,
  );
  const progress = await api<Json>('/me/progress', {}, t);
  check(
    'progress summary',
    progress.xp > before.xp &&
      progress.badgeCount >= 2 &&
      progress.league.enabled === true &&
      progress.league.league?.tier === 'BRONZE',
    `xp ${before.xp}→${progress.xp} league=${progress.league.league?.tier} rank=${progress.league.league?.myRank}`,
  );

  // Daily dose + missions
  const daily = await api<Json>('/daily?lang=ar-EG', {}, t);
  check(
    'daily dose today',
    !!daily.quiz && daily.missions.length === 3,
    `${daily.quiz?.title} missions=${daily.missions.map((m: Json) => m.slug).join(',')}`,
  );
  const dq = await api<Json>(`/quizzes/${daily.quiz.id}`, {}, t);
  const dfx =
    [...fixtures.values()].find(
      (f) =>
        f.doc.items.length === dq.doc.items.length &&
        f.doc.format === dq.format,
    ) ?? null;
  if (dfx) {
    const dp = await api<Json>(
      `/quizzes/${daily.quiz.id}/plays`,
      {
        method: 'POST',
        body: JSON.stringify({
          version: dq.publishedVersion,
          modeId: daily.modeId,
          durationMs: 15000,
          context: 'DAILY',
          answers: dfx.doc.items.map((i) => ({
            itemId: i.id,
            payload: correctPayload(dfx.doc, i),
            latencyMs: 1200,
          })),
        }),
      },
      t,
    );
    const dailyAfter = await api<Json>('/daily?lang=ar-EG', {}, t);
    check(
      'daily play recorded',
      dailyAfter.played?.score === dp.score &&
        dailyAfter.missions.some((m: Json) => m.progress > 0),
      `played score=${dailyAfter.played?.score}`,
    );
  } else {
    const dailyAfter = await api<Json>('/daily?lang=ar-EG', {}, t);
    check(
      'daily missions progress from the first play',
      dailyAfter.missions.some((m: Json) => m.progress > 0),
    );
  }

  // Playlists
  const ids = [byTag('mcq-1').id, byTag('classic-1').id, byTag('map-1').id];
  const pl = await api<Json>(
    '/playlists',
    {
      method: 'POST',
      body: JSON.stringify({ title: 'جولة سريعة', quizIds: ids }),
    },
    t,
  );
  check(
    'playlist create with items',
    pl.itemsCount === 3 && pl.progress.played >= 1,
    `played ${pl.progress.played}/${pl.progress.total}`,
  );
  const upd = await api<Json>(
    `/playlists/${pl.id}`,
    { method: 'PATCH', body: JSON.stringify({ quizIds: [ids[2], ids[0]] }) },
    t,
  );
  check(
    'playlist reorder',
    upd.items[0].quiz.id === ids[2] && upd.itemsCount === 2,
  );
  const pub = await api<Json>('/playlists');
  check(
    'public playlists list',
    pub.items.some((p: Json) => p.id === pl.id),
  );
  await api(`/playlists/${pl.id}`, { method: 'DELETE' }, t);

  // Analytics
  const ing = await api<Json>(
    '/analytics/events',
    {
      method: 'POST',
      body: JSON.stringify({
        events: [
          { name: 'screen_view', props: { screen: 'home' }, ts: Date.now() },
          { name: 'quiz_start', props: { quizId: q.id }, ts: Date.now() },
        ],
      }),
    },
    t,
  );
  const sum = await api<Json>('/admin/analytics/summary?days=1', {}, admin);
  check(
    'analytics ingest + summary',
    ing.accepted === 2 &&
      sum.events.some((e: Json) => e.name === 'screen_view'),
    `${sum.events.length} rows`,
  );

  // Leagues
  const league = await api<Json>('/leagues/me', {}, t);
  check(
    'league membership with weekly xp',
    league.enabled &&
      league.league?.members?.some((m: Json) => m.isMe && m.weeklyXp > 0),
  );

  console.log(
    failures ? `\n${failures} failure(s)` : '\nGAMIFICATION SMOKE PASSED',
  );
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
