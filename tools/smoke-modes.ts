/**
 * Modes that need their own live checks: Trivia Bingo (solo card + scoring, live 1v1 where the
 * first line ends the match) and team mode (teams assigned at start, podium ranks teams).
 *   npx ts-node -P tsconfig.seed.json tools/smoke-modes.ts --base http://localhost:3100/api
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { randomUUID } from 'crypto';
import { io, Socket } from 'socket.io-client';
import type { QuizDocument } from '../src/quiz/quiz-document';

const BASE = process.argv.includes('--base')
  ? process.argv[process.argv.indexOf('--base') + 1]
  : 'http://localhost:3100/api';
const WS = BASE.replace(/\/api$/, '');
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
  await sleep(80);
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
const login = (email: string) =>
  api<Json>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'Passw0rd!' }),
  });
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      resolve(__dirname, `../contracts/fixtures/${name}.json`),
      'utf8',
    ),
  ) as { id: string; doc: QuizDocument };
const correct = (doc: QuizDocument, item: Json): Json => {
  const inp = item.input;
  switch (inp.kind) {
    case 'mcq':
      return { optionId: inp.correctOptionId };
    case 'true_false':
      return { value: inp.correct };
    case 'tap_region':
      return { regionId: item.regionId ?? item.poolOptionId };
    default:
      return { text: item.answer?.canonical };
  }
};
const wrong = (doc: QuizDocument, item: Json): Json => {
  const inp = item.input;
  switch (inp.kind) {
    case 'mcq':
      return {
        optionId: inp.options.find((o: Json) => o.id !== inp.correctOptionId)
          .id,
      };
    case 'true_false':
      return { value: !inp.correct };
    case 'tap_region':
      return {
        regionId: (doc.pool ?? []).find((o) => o.id !== item.poolOptionId)?.id,
      };
    default:
      return { text: 'xx' };
  }
};

interface Player {
  name: string;
  userId: string;
  socket: Socket;
  events: Array<{ event: string; payload: Json; at: number }>;
  accuracy: number;
}
function connect(
  name: string,
  token: string,
  userId: string,
  accuracy: number,
): Promise<Player> {
  return new Promise((ok, fail) => {
    const socket = io(`${WS}/game`, {
      transports: ['websocket'],
      auth: { token },
      reconnection: false,
    });
    const p: Player = { name, userId, socket, events: [], accuracy };
    socket.onAny((event: string, payload: Json) =>
      p.events.push({ event, payload, at: Date.now() }),
    );
    socket.on('hello', () => ok(p));
    socket.on('connect_error', (err) => fail(err));
    setTimeout(() => fail(new Error(`${name} socket timeout`)), 10_000);
  });
}
const emit = (s: Socket, event: string, body: Json): Promise<Json> =>
  new Promise((r) => s.emit(event, body, (ack: Json) => r(ack)));
const waitFor = (
  p: Player,
  pred: (e: { event: string; payload: Json; at: number }) => boolean,
  timeoutMs = 60_000,
): Promise<Json> =>
  new Promise((r, rej) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const f = p.events.find(pred);
      if (f) {
        clearInterval(iv);
        r(f.payload);
      } else if (Date.now() - t0 > timeoutMs) {
        clearInterval(iv);
        rej(new Error(`timeout waiting: ${p.name}`));
      }
    }, 50);
  });

async function playMatch(
  p: Player,
  matchId: string,
  doc: QuizDocument,
): Promise<Json> {
  const answered = new Set<number>();
  for (;;) {
    const ev = p.events.find(
      (e) =>
        e.event === 'match:phase' &&
        e.payload.matchId === matchId &&
        ((e.payload.phase === 'QUESTION' && !answered.has(e.payload.itemIdx)) ||
          e.payload.phase === 'PODIUM' ||
          e.payload.phase === 'ABORTED'),
    );
    if (!ev) {
      await sleep(50);
      continue;
    }
    if (ev.payload.phase === 'PODIUM')
      return waitFor(
        p,
        (e) => e.event === 'match:podium' && e.payload.matchId === matchId,
      );
    if (ev.payload.phase === 'ABORTED') throw new Error('match aborted');
    const idx = ev.payload.itemIdx as number;
    answered.add(idx);
    const itemEv = p.events.find(
      (e) =>
        e.event === 'match:item' &&
        e.payload.matchId === matchId &&
        e.payload.itemIdx === idx,
    );
    const item = doc.items.find((i) => i.id === itemEv?.payload.item?.id);
    if (!item) {
      await sleep(100);
      continue;
    }
    await sleep(150 + Math.random() * 300);
    const ack = await emit(p.socket, 'match:answer', {
      matchId,
      itemIdx: idx,
      seq: ev.payload.phaseSeq,
      answerId: randomUUID(),
      payload:
        Math.random() < p.accuracy ? correct(doc, item) : wrong(doc, item),
    });
    p.events.push({
      event: 'ack:answer',
      payload: { ...ack, itemIdx: idx },
      at: Date.now(),
    });
  }
}

async function main() {
  const [s1, s2] = await Promise.all([
    login('tester1@dev.local'),
    login('tester2@dev.local'),
  ]);
  const list = await api<Json>('/quizzes?limit=50&format=CLICKABLE');
  const byTag = (tag: string) =>
    list.items.find((q: Json) => q.tags.includes(`fixture:${tag}`));

  // ── Solo: 5x5 card on the 25-item clickable fixture
  const q5 = byTag('clickable-5');
  const f5 = fixture('clickable-5');
  check('clickable-5 fixture quiz found', !!q5);
  const card = await api<Json>(
    `/quizzes/${q5.id}/bingo-card?modeId=trivia-bingo`,
    {},
    s1.accessToken,
  );
  check(
    'card dealt: 5x5 with 25 distinct pool cells',
    card.size === 5 &&
      card.cells.length === 25 &&
      new Set(card.cells.map((c: Json) => c.id)).size === 25 &&
      card.cardSeed.length >= 8 &&
      card.lineBonus === 5000,
    JSON.stringify({ size: card.size, n: card.cells?.length }),
  );
  const again = await api<Json>(
    `/quizzes/${q5.id}/bingo-card?modeId=trivia-bingo`,
    {},
    s1.accessToken,
  );
  check('each deal has its own seed', again.cardSeed !== card.cardSeed);
  const answers = f5.doc.items.map((i) => ({
    itemId: i.id,
    payload: correct(f5.doc, i),
    latencyMs: 1500,
  }));
  const noSeed = await fetch(`${BASE}/quizzes/${q5.id}/plays`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${s1.accessToken}`,
    },
    body: JSON.stringify({
      version: q5.publishedVersion,
      modeId: 'trivia-bingo',
      durationMs: 30000,
      answers,
    }),
  });
  const noSeedBody = (await noSeed.json()) as Json;
  check(
    'play without cardSeed → 400 BINGO_CARD_REQUIRED',
    noSeed.status === 400 && noSeedBody.code === 'BINGO_CARD_REQUIRED',
    `${noSeed.status} ${noSeedBody.code}`,
  );
  const play = await api<Json>(
    `/quizzes/${q5.id}/plays`,
    {
      method: 'POST',
      body: JSON.stringify({
        version: q5.publishedVersion,
        modeId: 'trivia-bingo',
        durationMs: 30000,
        answers,
        cardSeed: card.cardSeed,
      }),
    },
    s1.accessToken,
  );
  check(
    'first line ends the play with a bonus',
    play.bingo?.lines >= 1 &&
      play.bingo.bingoAtItem >= 5 &&
      play.bingo.bingoAtItem <= 25 &&
      play.bingo.bonus >= 5000,
    JSON.stringify(
      play.bingo && {
        lines: play.bingo.lines,
        at: play.bingo.bingoAtItem,
        bonus: play.bingo.bonus,
      },
    ),
  );
  check(
    'answers after the line are not scored',
    play.correct === play.bingo?.bingoAtItem && play.total === 25,
    `correct=${play.correct} total=${play.total}`,
  );
  check(
    'score includes the line bonus',
    play.score > play.bingo?.bonus && play.maxScore > 25 * 1000,
    `score=${play.score} max=${play.maxScore}`,
  );
  const sameCard =
    play.bingo.cells.join() === card.cells.map((c: Json) => c.id).join();
  check('server rebuilt the same card from the seed', sameCard);
  const classic = await api<Json>(
    `/quizzes/${q5.id}/plays`,
    {
      method: 'POST',
      body: JSON.stringify({
        version: q5.publishedVersion,
        modeId: 'classic',
        durationMs: 30000,
        answers,
      }),
    },
    s1.accessToken,
  );
  check(
    'non-bingo play unaffected',
    classic.bingo === null && classic.correct === 25,
  );
  const small = byTag('clickable-4'); // pool of 8 → 2x2 card
  const smallCard = await api<Json>(
    `/quizzes/${small.id}/bingo-card?modeId=trivia-bingo`,
    {},
    s1.accessToken,
  );
  check(
    'card shrinks to what the pool can fill',
    smallCard.size === 2 && smallCard.cells.length === 4,
    `size=${smallCard.size}`,
  );

  // ── Live: 3x3 card (user mode) on the 10-item fixture; p1 always right, p2 always wrong
  const mode = await api<Json>(
    '/modes',
    {
      method: 'POST',
      body: JSON.stringify({
        name: `Bingo 3 ${Date.now() % 100000}`,
        rules: {
          bingo: { enabled: true, size: 3 },
          timer: { kind: 'perItem', seconds: 8 },
        },
        applicableFormats: ['CLICKABLE'],
        publish: true,
      }),
    },
    s1.accessToken,
  );
  check(
    'user Bingo mode created',
    !!mode.id && mode.rules.bingo.size === 3,
    JSON.stringify(mode).slice(0, 100),
  );
  const q2 = byTag('clickable-2');
  const f2 = fixture('clickable-2');
  const room = await api<Json>(
    '/rooms',
    {
      method: 'POST',
      body: JSON.stringify({ title: 'Bingo room', lang: 'ar-EG' }),
    },
    s1.accessToken,
  );
  const roomId = room.room.id as string;
  const [p1, p2] = await Promise.all([
    connect('p1', s1.accessToken, s1.user.id, 1),
    connect('p2', s2.accessToken, s2.user.id, 0),
  ]);
  await emit(p1.socket, 'room:join', { roomId });
  await emit(p2.socket, 'room:join', { roomId, inviteCode: room.room.code });
  const started = await emit(p1.socket, 'room:start', {
    roomId,
    quizId: q2.id,
    modeId: mode.id,
  });
  check(
    'bingo match started in a room',
    started.ok && !!started.matchId,
    JSON.stringify(started),
  );
  const matchId = started.matchId as string;
  const [c1, c2] = await Promise.all([
    waitFor(
      p1,
      (e) => e.event === 'match:bingo_card' && e.payload.matchId === matchId,
      10_000,
    ),
    waitFor(
      p2,
      (e) => e.event === 'match:bingo_card' && e.payload.matchId === matchId,
      10_000,
    ),
  ]);
  check(
    'each player got a private 3x3 card',
    c1.size === 3 &&
      c1.cells.length === 9 &&
      c2.cells.length === 9 &&
      c1.cells.join() !== c2.cells.join(),
  );
  const snap = await emit(p2.socket, 'match:resync', { matchId });
  check(
    'snapshot carries my card',
    snap.ok && snap.snapshot?.bingo?.cells?.join() === c2.cells.join(),
  );
  const [pod1] = await Promise.all([
    playMatch(p1, matchId, f2.doc),
    playMatch(p2, matchId, f2.doc),
  ]);
  const bingoEv = p1.events.find(
    (e) => e.event === 'match:bingo' && e.payload.matchId === matchId,
  );
  check(
    'p1 completed a line',
    bingoEv?.payload.userId === s1.user.id && bingoEv?.payload.lines >= 1,
    JSON.stringify(bingoEv?.payload),
  );
  const podiumPhase = p1.events.find(
    (e) =>
      e.event === 'match:phase' &&
      e.payload.matchId === matchId &&
      e.payload.phase === 'PODIUM',
  );
  check(
    'match ended at the item that made the line',
    !!podiumPhase && podiumPhase.payload.itemIdx === bingoEv?.payload.itemIdx,
    `podium@${podiumPhase?.payload.itemIdx} line@${bingoEv?.payload.itemIdx}`,
  );
  const st = pod1.standings as Json[];
  check(
    'p1 wins with the line bonus included',
    st[0]?.userId === s1.user.id && st[0].score >= 3000 + 1000,
    st.map((x) => `${x.name}:${x.score}`).join(' '),
  );
  await api(`/rooms/${roomId}/close`, { method: 'POST' }, s1.accessToken);
  p1.socket.disconnect();
  p2.socket.disconnect();

  // ── Team mode: 3 players, size 2 → two teams (p1+p3 vs p2); p1 always right, p2 always wrong
  const s3 = await login('tester3@dev.local');
  const mcqList = await api<Json>('/quizzes?limit=50&format=MULTIPLE_CHOICE');
  const mcq = mcqList.items.find((q: Json) => q.tags.includes('fixture:mcq-1'));
  const fm = fixture('mcq-1');
  const teamMode = await api<Json>(
    '/modes',
    {
      method: 'POST',
      body: JSON.stringify({
        name: `Teams ${Date.now() % 100000}`,
        rules: { team: { enabled: true, size: 2 } },
        applicableFormats: ['MULTIPLE_CHOICE'],
        publish: true,
      }),
    },
    s1.accessToken,
  );
  check(
    'user team mode created',
    !!teamMode.id && teamMode.rules.team.enabled === true,
  );
  const room3 = await api<Json>(
    '/rooms',
    {
      method: 'POST',
      body: JSON.stringify({ title: 'Team room', lang: 'ar-EG' }),
    },
    s1.accessToken,
  );
  const roomId3 = room3.room.id as string;
  const [t1, t2, t3] = await Promise.all([
    connect('t1', s1.accessToken, s1.user.id, 1),
    connect('t2', s2.accessToken, s2.user.id, 0),
    connect('t3', s3.accessToken, s3.user.id, 0.5),
  ]);
  await emit(t1.socket, 'room:join', { roomId: roomId3 });
  await emit(t2.socket, 'room:join', {
    roomId: roomId3,
    inviteCode: room3.room.code,
  });
  await emit(t3.socket, 'room:join', {
    roomId: roomId3,
    inviteCode: room3.room.code,
  });
  const ts = await emit(t1.socket, 'room:start', {
    roomId: roomId3,
    quizId: mcq.id,
    modeId: teamMode.id,
  });
  check('team match started', ts.ok && !!ts.matchId, JSON.stringify(ts));
  const tStarted = await waitFor(
    t2,
    (e) => e.event === 'match:started' && e.payload.matchId === ts.matchId,
    10_000,
  );
  const teamOf = (userId: string) =>
    (tStarted.players as Json[]).find((p) => p.userId === userId)?.team;
  check(
    'teams assigned round-robin at start',
    teamOf(s1.user.id) === 0 &&
      teamOf(s2.user.id) === 1 &&
      teamOf(s3.user.id) === 0,
    JSON.stringify((tStarted.players as Json[]).map((p) => [p.name, p.team])),
  );
  const [tp1] = await Promise.all([
    playMatch(t1, ts.matchId, fm.doc),
    playMatch(t2, ts.matchId, fm.doc),
    playMatch(t3, ts.matchId, fm.doc),
  ]);
  const teams = tp1.teams as Json[];
  const standings = tp1.standings as Json[];
  const sumOf = (members: string[]) =>
    standings
      .filter((x) => members.includes(x.userId))
      .reduce((a, x) => a + x.score, 0);
  check(
    'podium ranks two teams with summed member scores',
    teams?.length === 2 &&
      teams[0].score >= teams[1].score &&
      teams.every((t) => t.score === sumOf(t.members)),
    JSON.stringify(teams?.map((t) => [t.team, t.score, t.members.length])),
  );
  check(
    'team with the always-right player wins',
    teams?.[0]?.members.includes(s1.user.id) &&
      teams[0].members.includes(s3.user.id) &&
      teams[1].members[0] === s2.user.id,
  );
  const tSnap = await api<Json>(`/matches/${ts.matchId}`, {}, s1.accessToken);
  check(
    'REST snapshot carries teams',
    Array.isArray(tSnap.teams) && tSnap.teams.length === 2,
  );
  await api(`/rooms/${roomId3}/close`, { method: 'POST' }, s1.accessToken);
  for (const t of [t1, t2, t3]) t.socket.disconnect();

  console.log(failures ? `\n${failures} failure(s)` : '\nMODES SMOKE PASSED');
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
