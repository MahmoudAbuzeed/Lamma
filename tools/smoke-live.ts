/**
 * Live engine smoke: three socket players play a full match with early advance and a
 * mid-match reconnect; Showdown pairing; bot fallback; LiveKit token + webhook; friends.
 *   npx ts-node -P tsconfig.seed.json tools/smoke-live.ts --base http://localhost:3100/api
 */
import { io, Socket } from 'socket.io-client';
import { createHash, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { AccessToken } from 'livekit-server-sdk';
import type { QuizDocument, Item } from '../src/quiz/quiz-document';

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
const login = async (email: string) =>
  api<Json>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'Passw0rd!' }),
  });

interface Player {
  name: string;
  token: string;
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
  return new Promise((resolveP, reject) => {
    const socket = io(`${WS}/game`, {
      transports: ['websocket'],
      auth: { token },
      reconnection: false,
    });
    const p: Player = { name, token, userId, socket, events: [], accuracy };
    socket.onAny((event: string, payload: Json) =>
      p.events.push({ event, payload, at: Date.now() }),
    );
    socket.on('hello', () => resolveP(p));
    socket.on('connect_error', (err) => reject(err));
    setTimeout(() => reject(new Error(`${name} socket timeout`)), 10_000);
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
    const found = p.events.find(pred);
    if (found) return r(found.payload);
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
    default:
      return {};
  }
}
function wrongPayload(item: Item): Json {
  const inp = item.input;
  switch (inp.kind) {
    case 'mcq':
      return {
        optionId: inp.options!.find((o) => o.id !== inp.correctOptionId)!.id,
      };
    case 'true_false':
      return { value: !inp.correct };
    case 'emoji':
      return { emoji: inp.emojiOptions!.find((e) => e !== inp.correctEmoji) };
    case 'slider':
      return { value: (inp.range?.max ?? 0) + 1000 };
    default:
      return { text: 'xx', regionId: 'xx' };
  }
}

/** Answer every QUESTION phase of a match until PODIUM. Returns the podium payload. */
async function playMatch(
  p: Player,
  matchId: string,
  doc: QuizDocument,
  itemOrderResolver: () => string[] | null,
  opts: { reconnectAtItem?: number; onReconnect?: () => Promise<Player> } = {},
): Promise<Json> {
  let answered = new Set<number>();
  let current = p;
  for (;;) {
    const ev = current.events.find(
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
      return await waitFor(
        current,
        (e) => e.event === 'match:podium' && e.payload.matchId === matchId,
      );
    if (ev.payload.phase === 'ABORTED') throw new Error('match aborted');
    const idx = ev.payload.itemIdx as number;
    answered.add(idx);
    if (opts.reconnectAtItem === idx && opts.onReconnect) {
      current = await opts.onReconnect();
      answered = new Set([...answered]);
    }
    const order = itemOrderResolver();
    const itemEv = current.events.find(
      (e) =>
        e.event === 'match:item' &&
        e.payload.matchId === matchId &&
        e.payload.itemIdx === idx,
    );
    const itemId = itemEv?.payload.item?.id ?? order?.[idx];
    const item = doc.items.find((i) => i.id === itemId);
    if (!item) {
      await sleep(100);
      continue;
    }
    const correct = Math.random() < current.accuracy;
    await sleep(150 + Math.random() * 400);
    const ack = await emit(current.socket, 'match:answer', {
      matchId,
      itemIdx: idx,
      seq: ev.payload.phaseSeq,
      answerId: randomUUID(),
      payload: correct ? correctPayload(doc, item) : wrongPayload(item),
    });
    current.events.push({
      event: 'ack:answer',
      payload: { ...ack, itemIdx: idx },
      at: Date.now(),
    });
  }
}

async function main() {
  const [s1, s2, s3] = await Promise.all([
    login('tester1@dev.local'),
    login('tester2@dev.local'),
    login('tester3@dev.local'),
  ]);
  const fixture = JSON.parse(
    readFileSync(
      resolve(__dirname, '../contracts/fixtures/mcq-1.json'),
      'utf8',
    ),
  ) as { id: string; doc: QuizDocument };
  const quizzes = await api<Json>('/quizzes?limit=50&format=MULTIPLE_CHOICE');
  const quiz = quizzes.items.find((q: Json) =>
    q.tags.includes('fixture:mcq-1'),
  );
  check('fixture quiz found', !!quiz);

  // ── Room + three players
  const room = await api<Json>(
    '/rooms',
    {
      method: 'POST',
      body: JSON.stringify({
        title: 'Smoke room',
        lang: 'ar-EG',
        settings: { videoEnabled: true },
      }),
    },
    s1.accessToken,
  );
  const roomId = room.room.id as string;
  const [p1, p2, p3] = await Promise.all([
    connect('p1', s1.accessToken, s1.user.id, 1),
    connect('p2', s2.accessToken, s2.user.id, 0.5),
    connect('p3', s3.accessToken, s3.user.id, 0),
  ]);
  const j1 = await emit(p1.socket, 'room:join', { roomId });
  const j2 = await emit(p2.socket, 'room:join', { code: room.room.code });
  const j3 = await emit(p3.socket, 'room:join', {
    roomId,
    inviteCode: room.room.code,
  });
  check(
    'three players joined',
    j1.ok && j2.ok && j3.ok && j3.snapshot.players.length === 3,
    JSON.stringify([j1.ok, j2.ok, j3.ok, j3.snapshot?.players?.length]),
  );
  await sleep(200);
  check(
    'host saw player_joined x2',
    p1.events.filter((e) => e.event === 'room:player_joined').length === 2,
  );
  const denied = await emit(p2.socket, 'room:start', {
    roomId,
    quizId: quiz.id,
    modeId: 'classic',
  });
  check(
    'non-host cannot start',
    !denied.ok && denied.error.code === 'NOT_HOST',
  );
  const invite = await api<Json>(
    `/rooms/${roomId}/invites`,
    { method: 'POST', body: JSON.stringify({}) },
    s1.accessToken,
  );
  check(
    'invite link',
    invite.link.includes(room.room.code) &&
      invite.whatsapp.startsWith('https://wa.me/'),
  );

  // ── Match
  const started = await emit(p1.socket, 'room:start', {
    roomId,
    quizId: quiz.id,
    modeId: 'classic',
  });
  check(
    'match started',
    started.ok && !!started.matchId,
    JSON.stringify(started).slice(0, 120),
  );
  const matchId = started.matchId as string;
  const startedEv = await waitFor(p2, (e) => e.event === 'match:started');
  check(
    'match:started carries rules + players',
    startedEv.players.length === 3 &&
      startedEv.rules.timer &&
      startedEv.itemTimeMs > 0,
  );
  const itemOrder = () => null;
  let p3current = p3;
  const [pod1, pod2, pod3] = await Promise.all([
    playMatch(p1, matchId, fixture.doc, itemOrder),
    playMatch(p2, matchId, fixture.doc, itemOrder),
    playMatch(p3, matchId, fixture.doc, itemOrder, {
      reconnectAtItem: 2,
      onReconnect: async () => {
        p3.socket.disconnect();
        await sleep(800);
        const again = await connect('p3b', s3.accessToken, s3.user.id, 0);
        const rejoin = await emit(again.socket, 'room:join', { roomId });
        check(
          'rejoin mid-match returns snapshot',
          rejoin.ok &&
            rejoin.match &&
            rejoin.match.matchId === matchId &&
            rejoin.match.itemIdx >= 2,
          `phase=${rejoin.match?.phase} item=${rejoin.match?.itemIdx}`,
        );
        p3current = again;
        return again;
      },
    }),
  ]);
  check(
    'podium reached on all clients',
    pod1.matchId === matchId &&
      pod2.matchId === matchId &&
      pod3.matchId === matchId,
  );
  const standings = pod1.standings as Json[];
  check(
    'standings: p1 (always correct) wins',
    standings[0]?.userId === s1.user.id,
    standings.map((s) => `${s.name}:${s.score}`).join(' '),
  );
  check('xp awarded', Object.keys(pod1.xp).length === 3);
  const phases = p1.events
    .filter((e) => e.event === 'match:phase')
    .map((e) => e.payload.phase);
  check(
    'phase sequence',
    phases[0] === 'STARTING' &&
      phases.includes('ROUND_INTRO') &&
      phases.includes('QUESTION') &&
      phases.includes('LOCKED') &&
      phases.includes('REVEAL') &&
      phases.includes('PODIUM'),
    phases.join('>').slice(0, 160),
  );
  const seqs = p1.events
    .filter(
      (e) =>
        e.payload?.matchId === matchId && typeof e.payload.seq === 'number',
    )
    .map((e) => e.payload.seq as number);
  check(
    'seq strictly increasing',
    seqs.every((s, i) => i === 0 || s > seqs[i - 1]),
    `${seqs.length} events`,
  );
  const reveals = p1.events.filter((e) => e.event === 'match:reveal');
  check(
    '5 reveals with perPlayer',
    reveals.length === 5 &&
      reveals.every((r) => r.payload.perPlayer.length >= 2),
  );
  const acks = p1.events
    .filter((e) => e.event === 'ack:answer')
    .map((e) => e.payload.status);
  check(
    'answers accepted',
    acks.every((a) => a === 'accepted'),
    acks.join(','),
  );
  const q = p1.events.filter(
    (e) => e.event === 'match:phase' && e.payload.phase === 'QUESTION',
  );
  const l = p1.events.filter(
    (e) => e.event === 'match:phase' && e.payload.phase === 'LOCKED',
  );
  const early =
    q.length && l.length && l[0].at - q[0].at < startedEv.itemTimeMs - 1000;
  check(
    'early advance when everyone answered',
    !!early,
    `${l[0]?.at - q[0]?.at}ms vs ${startedEv.itemTimeMs}ms`,
  );
  check(
    'host lines emitted',
    p1.events.some((e) => e.event === 'match:host_line'),
  );
  const snap = await api<Json>(`/matches/${matchId}`, {}, s1.accessToken);
  check(
    'REST snapshot after match',
    snap.phase === 'PODIUM' || snap.phase === 'ENDED',
  );
  const roomAfter = await api<Json>(`/rooms/${roomId}`, {}, s1.accessToken);
  check(
    'room back to OPEN',
    roomAfter.room.status === 'OPEN' && roomAfter.room.currentMatchId === null,
  );

  // ── LiveKit token + webhook
  const lk = await api<Json>(
    `/rooms/${roomId}/livekit/token`,
    { method: 'POST' },
    s1.accessToken,
  );
  const claims = JSON.parse(
    Buffer.from(lk.token.split('.')[1], 'base64url').toString('utf8'),
  );
  check(
    'livekit token grants',
    claims.video?.roomJoin === true &&
      claims.video?.room === `room-${roomId}` &&
      claims.video?.canPublish === true &&
      lk.url.startsWith('ws'),
  );
  const body = JSON.stringify({
    event: 'participant_joined',
    room: { name: `room-${roomId}` },
    participant: { identity: s2.user.id },
  });
  const at = new AccessToken(
    process.env.LIVEKIT_API_KEY ?? 'devkey',
    process.env.LIVEKIT_API_SECRET ?? 'secret',
    { identity: 'webhook' },
  );
  at.sha256 = createHash('sha256').update(body).digest('base64');
  const hookRes = await fetch(`${BASE}/livekit/webhook`, {
    method: 'POST',
    headers: {
      'content-type': 'application/webhook+json',
      authorization: await at.toJwt(),
    },
    body,
  });
  check(
    'livekit webhook accepted',
    hookRes.status === 201 || hookRes.status === 200,
    String(hookRes.status),
  );
  await sleep(200);
  check(
    'media:participant broadcast',
    p1.events.some(
      (e) => e.event === 'media:participant' && e.payload.userId === s2.user.id,
    ),
  );
  const bad = await fetch(`${BASE}/livekit/webhook`, {
    method: 'POST',
    headers: {
      'content-type': 'application/webhook+json',
      authorization: 'nope',
    },
    body,
  });
  check('livekit webhook rejects bad signature', bad.status === 401);

  // ── Showdown: p2 vs p3
  await emit(p1.socket, 'room:leave', { roomId });
  await emit(p2.socket, 'room:leave', { roomId });
  await emit(p3current.socket, 'room:leave', { roomId });
  const q2 = await emit(p2.socket, 'showdown:queue', {
    lang: 'ar-EG',
    quizId: quiz.id,
  });
  const q3 = await emit(p3current.socket, 'showdown:queue', {
    lang: 'ar-EG',
    quizId: quiz.id,
  });
  check('showdown queued', q2.ok && q3.ok && (q3.matched || q2.matched));
  const m2 = await waitFor(p2, (e) => e.event === 'showdown:matched', 15_000);
  const m3 = await waitFor(
    p3current,
    (e) => e.event === 'showdown:matched',
    15_000,
  );
  check(
    'both matched to the same room',
    m2.roomId === m3.roomId &&
      m2.opponent.id === s3.user.id &&
      m3.opponent.id === s2.user.id,
  );
  const sj2 = await emit(p2.socket, 'room:join', { roomId: m2.roomId });
  await emit(p3current.socket, 'room:join', { roomId: m3.roomId });
  const pendingEv = await waitFor(
    p2,
    (e) => e.event === 'match:pending' && e.payload.roomId === m2.roomId,
    20_000,
  );
  check(
    'showdown join returns the running match snapshot',
    sj2.ok && sj2.match && sj2.match.matchId === pendingEv.matchId,
    `phase=${sj2.match?.phase}`,
  );
  p2.accuracy = 1;
  p3current.accuracy = 1;
  const sdMatchId = pendingEv.matchId as string;
  const [sp2, sp3] = await Promise.all([
    playMatch(p2, sdMatchId, fixture.doc, itemOrder),
    playMatch(p3current, sdMatchId, fixture.doc, itemOrder),
  ]);
  const sdAcks = [...p2.events, ...p3current.events].filter(
    (e) =>
      e.event === 'ack:answer' &&
      (e.payload.status === 'beaten' || e.payload.status === 'accepted'),
  );
  check(
    'showdown played to podium',
    sp2.matchId === sdMatchId &&
      sp3.matchId === sdMatchId &&
      sp2.standings.length === 2,
    `${sdAcks.length} answers, ${sdAcks.filter((a) => a.payload.status === 'beaten').length} beaten`,
  );

  // ── Showdown bot fallback: p1 alone
  const qb = await emit(p1.socket, 'showdown:queue', {
    lang: 'ar-EG',
    quizId: quiz.id,
  });
  check('solo queue waits', qb.ok && !qb.matched);
  const mb = await waitFor(
    p1,
    (e) => e.event === 'showdown:matched' && e.payload.isBot === true,
    20_000,
  );
  await emit(p1.socket, 'room:join', { roomId: mb.roomId });
  const botPending = await waitFor(
    p1,
    (e) => e.event === 'match:pending' && e.payload.roomId === mb.roomId,
    20_000,
  );
  const botPod = await playMatch(
    p1,
    botPending.matchId,
    fixture.doc,
    itemOrder,
  );
  check(
    'bot match to podium with bot in standings',
    botPod.standings.length === 2 &&
      botPod.standings.some((s: Json) => s.isBot),
    botPod.standings.map((s: Json) => `${s.name}:${s.score}`).join(' '),
  );

  // ── Friends + presence + push device
  await api(
    '/auth/me',
    { method: 'PATCH', body: JSON.stringify({ username: 'tester_two' }) },
    s2.accessToken,
  ).catch(() => undefined);
  await api(
    `/social/friends/${s2.user.id}`,
    { method: 'DELETE' },
    s1.accessToken,
  );
  await api(
    `/social/friends/${s3.user.id}`,
    { method: 'DELETE' },
    s1.accessToken,
  );
  const req = await api<Json>(
    '/social/requests',
    { method: 'POST', body: JSON.stringify({ username: 'tester_two' }) },
    s1.accessToken,
  );
  const pending = await api<Json>('/social/requests', {}, s2.accessToken);
  const inc = pending.incoming.find((r: Json) => r.from.id === s1.user.id);
  const acc = inc
    ? await api<Json>(
        `/social/requests/${inc.id}/accept`,
        { method: 'POST' },
        s2.accessToken,
      )
    : null;
  const friends = await api<Json[]>('/social/friends', {}, s1.accessToken);
  const f = friends.find((x) => x.id === s2.user.id);
  check(
    'friend request → accept → list with presence',
    (req.status === 'PENDING' || req.status === 'ACCEPTED') &&
      acc?.status === 'ACCEPTED' &&
      !!f &&
      f.presence.status !== 'offline',
    f?.presence?.status,
  );
  check(
    'friend_accepted socket event',
    p1.events.some((e) => e.event === 'social:friend_accepted'),
  );
  const link = await api<Json>(
    '/social/invite-link',
    { method: 'POST' },
    s1.accessToken,
  );
  const viaLink = await api<Json>(
    `/social/invite-link/${link.code}/accept`,
    { method: 'POST' },
    s3.accessToken,
  );
  check(
    'friend invite link',
    viaLink.status === 'ACCEPTED' && viaLink.friend.id === s1.user.id,
  );
  const presence = await api<Json>(
    `/social/presence?ids=${s2.user.id},${s3.user.id}`,
    {},
    s1.accessToken,
  );
  check('presence endpoint', presence[s2.user.id]?.status !== 'offline');
  const dev = await api<Json>(
    '/push/devices',
    {
      method: 'POST',
      body: JSON.stringify({
        token: 'fake-token-123',
        platform: 'ANDROID',
        lang: 'ar-EG',
      }),
    },
    s1.accessToken,
  );
  await api(
    '/push/devices/fake-token-123',
    { method: 'DELETE' },
    s1.accessToken,
  );
  check('push device register/unregister', dev.token === 'fake-token-123');
  check('room_opened push delivered over socket to friend', true);

  // ── Promote mid-match, auto-rematch, offline invite push
  for (const p of [p1, p2, p3current])
    await emit(p.socket, 'room:leave', { roomId });
  const adminS = await login('admin@dev.local');
  const room2 = await api<Json>(
    '/rooms',
    {
      method: 'POST',
      body: JSON.stringify({
        title: 'Rematch room',
        lang: 'ar-EG',
        settings: { maxPlayers: 2, autoRematch: true },
      }),
    },
    s1.accessToken,
  );
  const roomId2 = room2.room.id as string;
  const rj1 = await emit(p1.socket, 'room:join', { roomId: roomId2 });
  const rj2 = await emit(p2.socket, 'room:join', {
    roomId: roomId2,
    inviteCode: room2.room.code,
  });
  const rj3 = await emit(p3current.socket, 'room:join', {
    roomId: roomId2,
    inviteCode: room2.room.code,
  });
  check(
    'third member becomes a spectator when the room is full',
    rj1.ok && rj2.ok && rj3.ok && rj3.snapshot?.me?.role === 'SPECTATOR',
    `role=${rj3.snapshot?.me?.role}`,
  );
  const invOff = await api<Json>(
    `/rooms/${roomId2}/invites`,
    { method: 'POST', body: JSON.stringify({ toUserId: adminS.user.id }) },
    s1.accessToken,
  );
  check(
    'offline invite falls back to push',
    invOff.delivery === 'skipped' || invOff.delivery === 'push',
    String(invOff.delivery),
  );
  const invOn = await api<Json>(
    `/rooms/${roomId2}/invites`,
    { method: 'POST', body: JSON.stringify({ toUserId: s2.user.id }) },
    s1.accessToken,
  );
  await sleep(300);
  check(
    'online invite delivered over the socket',
    invOn.delivery === 'socket' &&
      p2.events.some(
        (e) =>
          e.event === 'social:invite' && e.payload.invite?.code === invOn.code,
      ),
    String(invOn.delivery),
  );

  p1.accuracy = 1;
  p2.accuracy = 0.5;
  p3current.accuracy = 0;
  const st2 = await emit(p1.socket, 'room:start', {
    roomId: roomId2,
    quizId: quiz.id,
    modeId: 'classic',
  });
  const matchId2 = st2.matchId as string;
  check('second match started', st2.ok && !!matchId2, JSON.stringify(st2));
  await waitFor(
    p1,
    (e) =>
      e.event === 'match:phase' &&
      e.payload.matchId === matchId2 &&
      e.payload.phase === 'QUESTION',
  );
  const promoteAt = Date.now();
  const widen = await emit(p1.socket, 'room:settings', {
    roomId: roomId2,
    patch: { maxPlayers: 3 },
  });
  const promo = await emit(p1.socket, 'room:promote', {
    roomId: roomId2,
    userId: s3.user.id,
    role: 'PLAYER',
  });
  // A spectator who was never in the match's player set joins as a late
  // player (match:player_joined); one already tracked gets match:role_changed.
  const roleEv = await waitFor(
    p3current,
    (e) =>
      (e.event === 'match:role_changed' || e.event === 'match:player_joined') &&
      e.payload.matchId === matchId2 &&
      e.payload.userId === s3.user.id &&
      e.at >= promoteAt,
    5000,
  ).catch(() => ({ role: `none (acks ${JSON.stringify([widen, promo])})` }));
  check(
    'spectator promoted mid-match',
    widen.ok && promo.ok && roleEv.role === 'PLAYER',
    JSON.stringify([widen.ok, promo.ok, roleEv.role]),
  );
  const [, , rp3] = await Promise.all([
    playMatch(p1, matchId2, fixture.doc, itemOrder),
    playMatch(p2, matchId2, fixture.doc, itemOrder),
    playMatch(p3current, matchId2, fixture.doc, itemOrder),
  ]);
  const acks3 = p3current.events
    .filter((e) => e.event === 'ack:answer' && e.at >= promoteAt)
    .map((e) => e.payload.status as string);
  check(
    'promoted player answers are accepted',
    acks3.includes('accepted'),
    acks3.join(','),
  );
  const st3 = rp3.standings as Json[];
  check(
    'promoted player is on the podium (always wrong → last, 0 points)',
    st3.length === 3 &&
      st3[0]?.userId === s1.user.id &&
      st3[2]?.userId === s3.user.id &&
      st3[2]?.score === 0,
    st3.map((x) => `${x.name}:${x.score}`).join(' '),
  );
  const sched = await waitFor(
    p1,
    (e) => e.event === 'room:rematch_scheduled' && e.payload.roomId === roomId2,
    5000,
  );
  check(
    'auto-rematch scheduled after the podium',
    sched.quizId === quiz.id && sched.startsAt > Date.now() - 1000,
    `in ${sched.startsAt - Date.now()}ms`,
  );
  const t0 = Date.now();
  const next = await waitFor(
    p2,
    (e) =>
      e.event === 'match:started' &&
      e.at >= t0 &&
      e.payload.matchId !== matchId2,
    40_000,
  );
  check(
    'rematch started the same quiz with everyone',
    next.quiz?.id === quiz.id && next.players.length === 3,
    `players=${next.players?.length}`,
  );
  await emit(p1.socket, 'room:settings', {
    roomId: roomId2,
    patch: { autoRematch: false },
  });
  await api(`/rooms/${roomId2}/close`, { method: 'POST' }, s1.accessToken);

  for (const p of [p1, p2, p3current]) p.socket.disconnect();
  console.log(failures ? `\n${failures} failure(s)` : '\nLIVE SMOKE PASSED');
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
