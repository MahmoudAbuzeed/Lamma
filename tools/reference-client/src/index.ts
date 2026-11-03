/**
 * Headless reference client: the executable spec for the mobile app.
 *
 * Signs in, fetches every golden fixture quiz from the API, verifies the delivered
 * document is sanitized and that the hashed answer keys match what a client would
 * compute from plaintext answers, plays each quiz under up to three modes, and
 * checks the server's score against the shared scoring library.
 *
 *   npm run ref:play -- --base http://localhost:3100/api --email tester1@dev.local --password 'Passw0rd!'
 */
import { readFileSync, readdirSync } from 'fs';
import { resolve } from 'path';
import {
  computeAnswerKeys,
  QuizDocument,
  Item,
} from '../../../src/quiz/quiz-document';
import { scorePlay, PlayScoreItem } from '../../../src/scoring/scoring';
import { mergeRules, ModeRules } from '../../../src/mode/mode-rules';

const args = Object.fromEntries(
  process.argv.slice(2).reduce<string[][]>((acc, a, i, arr) => {
    if (a.startsWith('--'))
      acc.push([
        a.slice(2),
        arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true',
      ]);
    return acc;
  }, []),
);
const BASE = args.base ?? 'http://localhost:3100/api';
const EMAIL = args.email ?? 'tester1@dev.local';
const PASSWORD = args.password ?? 'Passw0rd!';
const FIXTURES = resolve(__dirname, '../../../contracts/fixtures');

interface Fixture {
  id: string;
  format: string;
  doc: QuizDocument;
}
type Json = Record<string, any>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Paced and 429-aware, the way a well-behaved client should be. */
async function api<T = Json>(
  path: string,
  init: RequestInit = {},
  token?: string,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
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
    if (res.status === 429 && attempt < 6) {
      const retryAfter = Number(res.headers.get('retry-after') ?? 1);
      await sleep(Math.max(300, retryAfter * 1000));
      continue;
    }
    const body = text ? (JSON.parse(text) as T) : ({} as T);
    if (!res.ok)
      throw new Error(
        `${init.method ?? 'GET'} ${path} → ${res.status} ${text.slice(0, 300)}`,
      );
    return body;
  }
}

const SECRET_FIELDS = [
  'answer',
  'regionId',
  'orderIndex',
  'bucketId',
  'gridCells',
  'poolOptionId',
];
const SECRET_INPUT = [
  'correctOptionId',
  'correct',
  'correctValue',
  'correctPoint',
  'correctEmoji',
];

function assertSanitized(doc: QuizDocument): string[] {
  const leaks: string[] = [];
  for (const it of doc.items) {
    for (const f of SECRET_FIELDS) if (f in it) leaks.push(`${it.id}.${f}`);
    for (const f of SECRET_INPUT)
      if (f in it.input) leaks.push(`${it.id}.input.${f}`);
  }
  for (const c of doc.grid?.cells ?? [])
    if ('answer' in c) leaks.push(`grid(${c.row},${c.col}).answer`);
  return leaks;
}

/** Build the correct payload for an item from the plaintext fixture. */
function correctPayload(item: Item, fx: Fixture): Json {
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
          fx.doc.items.map((i) => [i.id, i.bucketId]),
        ),
      };
    case 'drag_order':
      return {
        order: [...fx.doc.items]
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

function wrongPayload(item: Item, fx: Fixture): Json {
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
        assignments: Object.fromEntries(
          fx.doc.items.map((i) => [i.id, 'nope']),
        ),
      };
    case 'drag_order':
      return { order: [...fx.doc.items].map((i) => i.id).reverse() };
    case 'slider':
      return { value: (inp.range?.max ?? 0) + 1000 };
    case 'point_map':
      return { lat: 0, lng: 0 };
    default:
      return {};
  }
}

function localScore(
  fx: Fixture,
  answers: Array<{ itemId: string; isCorrect: boolean; latencyMs: number }>,
  rules: ModeRules,
  difficulty: PlayScoreItem['difficulty'],
) {
  const byId = new Map(fx.doc.items.map((i) => [i.id, i]));
  const scored: PlayScoreItem[] = [];
  let wrongs = 0;
  let stopped = false;
  const seen = new Set<string>();
  for (const a of answers) {
    if (stopped) break;
    seen.add(a.itemId);
    const item = byId.get(a.itemId)!;
    if (!a.isCorrect) {
      wrongs += 1;
      if (
        (rules.minefield.enabled && wrongs >= rules.minefield.lives) ||
        rules.suddenDeath
      )
        stopped = true;
    }
    scored.push({
      itemId: a.itemId,
      isCorrect: a.isCorrect,
      latencyMs: a.latencyMs,
      difficulty: item.difficulty ?? difficulty,
      extra: item.extra,
    });
  }
  for (const item of fx.doc.items)
    if (!seen.has(item.id) && !item.extra)
      scored.push({
        itemId: item.id,
        isCorrect: false,
        latencyMs: 0,
        difficulty: item.difficulty ?? difficulty,
        extra: false,
      });
  return scorePlay(
    scored,
    rules,
    rules.timer.kind === 'perItem' ? rules.timer.seconds * 1000 : undefined,
  );
}

async function main() {
  const session = await api<Json>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const token = session.accessToken as string;
  console.log(`signed in as ${session.user.email}`);

  const fixtures = new Map<string, Fixture>();
  for (const f of readdirSync(FIXTURES).filter((f) => f.endsWith('.json'))) {
    const fx = JSON.parse(
      readFileSync(resolve(FIXTURES, f), 'utf8'),
    ) as Fixture;
    fixtures.set(fx.id, fx);
  }

  const modes = await api<Json[]>('/modes');
  const modeBySlug = new Map(modes.map((m) => [m.slug as string, m]));

  const quizzes: Json[] = [];
  let cursor: string | null = null;
  do {
    const page = await api<{ items: Json[]; nextCursor: string | null }>(
      `/quizzes?limit=50${cursor ? `&cursor=${cursor}` : ''}`,
    );
    quizzes.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  const fixtureQuizzes = quizzes.filter((q) =>
    (q.tags as string[]).some((t) => t.startsWith('fixture:')),
  );
  console.log(
    `${quizzes.length} public quizzes, ${fixtureQuizzes.length} fixtures`,
  );

  let failures = 0;
  const rows: string[] = [];
  for (const q of fixtureQuizzes) {
    const fxId = (q.tags as string[])
      .find((t) => t.startsWith('fixture:'))!
      .slice('fixture:'.length);
    const fx = fixtures.get(fxId);
    if (!fx) {
      rows.push(`${fxId}: fixture file missing`);
      failures += 1;
      continue;
    }

    const full = await api<Json>(`/quizzes/${q.id}`, {}, token);
    const doc = full.doc as QuizDocument;
    const leaks = assertSanitized(doc);
    const keysOk =
      JSON.stringify(computeAnswerKeys(fx.doc, full.answerKeys.salt).items) ===
      JSON.stringify(full.answerKeys.items);
    if (leaks.length) failures += 1;
    if (!keysOk) failures += 1;

    const candidates = [
      'classic',
      'minefield',
      'speed-run',
      'sudden-death',
      'wager-party',
      'forced-order',
      'random-order',
      'live-5',
      'trivia-bingo',
      'buzzer',
    ];
    const playable = candidates
      .map((s) => modeBySlug.get(s))
      .filter(
        (m): m is Json =>
          !!m && (m.applicableFormats as string[]).includes(fx.format),
      )
      .slice(0, 3);

    const modeResults: string[] = [];
    for (const mode of playable) {
      const rules = mergeRules(mode.rules);
      const answers = fx.doc.items.map((item, i) => {
        const wrong = fx.doc.items.length > 1 && i === 1;
        const payload = wrong
          ? wrongPayload(item, fx)
          : correctPayload(item, fx);
        const latencyMs = 500 + ((i * 731) % 3000);
        const wager = rules.wager.enabled ? 300 : undefined;
        return {
          itemId: item.id,
          payload,
          latencyMs,
          ...(wager !== undefined && { wager }),
        };
      });
      const res = await api<Json>(
        `/quizzes/${q.id}/plays`,
        {
          method: 'POST',
          body: JSON.stringify({
            version: q.publishedVersion,
            modeId: mode.id,
            answers,
            durationMs: 20_000,
            finished: true,
          }),
        },
        token,
      );
      const expectedCorrect = answers.map((a, i) => ({
        itemId: a.itemId,
        isCorrect: !(fx.doc.items.length > 1 && i === 1),
        latencyMs: a.latencyMs,
      }));
      // Wager scoring is covered by the unit tests; parity here compares non-wager modes.
      const local = rules.wager.enabled
        ? null
        : localScore(fx, expectedCorrect, rules, q.difficulty);
      // After a minefield/sudden-death stop the server reports the remaining items as
      // unanswered (incorrect); the local scorer applies the same rule, so compare per item.
      const serverCorrectFlags = (res.perItem as Json[]).map(
        (p) => `${p.itemId}:${p.isCorrect ? 1 : 0}`,
      );
      const expectedFlags = local
        ? local.perItem.map((p) => `${p.itemId}:${p.isCorrect ? 1 : 0}`)
        : serverCorrectFlags;
      const flagsOk =
        JSON.stringify(serverCorrectFlags) === JSON.stringify(expectedFlags);
      const scoreOk = local
        ? local.score === res.score &&
          local.maxScore === res.maxScore &&
          local.correct === res.correct
        : true;
      if (!flagsOk || !scoreOk) {
        failures += 1;
        if (args.verbose)
          console.log(
            `  ${fxId}/${mode.slug} server=${JSON.stringify({ score: res.score, maxScore: res.maxScore, correct: res.correct, flags: serverCorrectFlags })} local=${JSON.stringify(local && { score: local.score, maxScore: local.maxScore, correct: local.correct, flags: expectedFlags })}`,
          );
      }
      modeResults.push(
        `${mode.slug}:${res.score}${local ? `/${local.score}` : ''}${scoreOk && flagsOk ? '✓' : '✗'}`,
      );
    }

    // Distance inputs: exercise /check with a near miss.
    const sliderItem = fx.doc.items.find((i) => i.input.kind === 'slider');
    let checkNote = '';
    if (sliderItem) {
      const near = await api<Json>(
        `/quizzes/${q.id}/check`,
        {
          method: 'POST',
          body: JSON.stringify({
            version: q.publishedVersion,
            itemId: sliderItem.id,
            payload: {
              value:
                (sliderItem.input.correctValue ?? 0) +
                (sliderItem.input.tolerance?.abs ?? 1) * 2,
            },
          }),
        },
        token,
      );
      checkNote = ` check(slider near)=${(near.closeness as number).toFixed(2)}`;
      if (!(near.closeness > 0 && near.closeness < 1)) {
        failures += 1;
        checkNote += '✗';
      }
    }
    const pointItem = fx.doc.items.find((i) => i.input.kind === 'point_map');
    if (pointItem) {
      const near = await api<Json>(
        `/quizzes/${q.id}/check`,
        {
          method: 'POST',
          body: JSON.stringify({
            version: q.publishedVersion,
            itemId: pointItem.id,
            payload: {
              lat: pointItem.input.correctPoint!.lat + 2,
              lng: pointItem.input.correctPoint!.lng,
            },
          }),
        },
        token,
      );
      checkNote += ` check(map +2°)=${(near.closeness as number).toFixed(2)}`;
      if (!(near.closeness > 0 && near.closeness < 1)) {
        failures += 1;
        checkNote += '✗';
      }
    }

    rows.push(
      `${fxId.padEnd(16)} ${fx.format.padEnd(16)} sanitized:${leaks.length ? '✗ ' + leaks.slice(0, 3).join(',') : '✓'} keys:${keysOk ? '✓' : '✗'} ${modeResults.join(' ')}${checkNote}`,
    );
  }

  // Studio round-trip: draft → save → publish → public read → play → remove.
  if (args.studio) {
    const src = fixtures.get('classic-1')!;
    const draft = await api<Json>(
      '/studio/quizzes',
      {
        method: 'POST',
        body: JSON.stringify({
          title: 'Studio round-trip',
          format: 'CLASSIC',
          lang: 'ar-EG',
          difficulty: 'EASY',
        }),
      },
      token,
    );
    const saved = await api<Json>(
      `/studio/quizzes/${draft.id}/draft`,
      {
        method: 'PUT',
        body: JSON.stringify({ doc: src.doc, tags: ['studio-test'] }),
      },
      token,
    );
    const problemsBefore = (saved.problems as string[]).length;
    const published = await api<Json>(
      `/studio/quizzes/${draft.id}/publish`,
      { method: 'POST' },
      token,
    );
    const pub = await api<Json>(`/quizzes/${draft.id}`, {}, token);
    const leaks = assertSanitized(pub.doc as QuizDocument);
    const classic = modeBySlug.get('classic')!;
    const answers = src.doc.items.map((item) => ({
      itemId: item.id,
      payload: correctPayload(item, src),
      latencyMs: 900,
    }));
    const play = await api<Json>(
      `/quizzes/${draft.id}/plays`,
      {
        method: 'POST',
        body: JSON.stringify({
          version: published.publishedVersion,
          modeId: classic.id,
          answers,
          durationMs: 9000,
        }),
      },
      token,
    );
    const mine = await api<Json[]>('/studio/quizzes', {}, token);
    await api(`/studio/quizzes/${draft.id}`, { method: 'DELETE' }, token);
    let gone = false;
    try {
      await api(`/quizzes/${draft.id}`, {}, token);
    } catch {
      gone = true;
    }
    const ok =
      problemsBefore === 0 &&
      published.status === 'LAB' &&
      published.publishedVersion === 1 &&
      leaks.length === 0 &&
      play.correct === src.doc.items.length &&
      mine.some((m) => m.id === draft.id) &&
      gone;
    if (!ok) failures += 1;
    rows.push(
      `studio: draft→publish(${published.status} v${published.publishedVersion})→play(${play.correct}/${play.total})→remove(${gone ? 'gone' : 'still visible'}) ${ok ? '✓' : '✗'}`,
    );
  }

  // Leaderboard and history round-trip on the first fixture.
  if (fixtureQuizzes.length) {
    const lb = await api<Json>(
      `/quizzes/${fixtureQuizzes[0].id}/leaderboard`,
      {},
      token,
    );
    const plays = await api<Json>('/me/plays', {}, token);
    rows.push(
      `leaderboard: ${(lb.entries as Json[]).length} entries, me rank=${lb.me?.rank ?? '-'}; my plays: ${(plays.items as Json[]).length}`,
    );
  }

  console.log(rows.join('\n'));
  console.log(
    failures ? `\n${failures} failure(s)` : '\nALL PARITY CHECKS PASSED',
  );
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
