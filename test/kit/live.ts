import { randomUUID } from 'crypto';
import * as matchTypes from '../../src/match/match.types';
import type { Item, QuizDocument } from '../../src/quiz/quiz-document';
import { QueueService } from '../../src/queue/queue.service';
import { QUEUES } from '../../src/queue/queue.constants';
import type { TestApp } from './app';
import { Actor, client } from './actors';
import { connect, GameClient } from './socket';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const phaseMs = matchTypes.PHASE_MS as Mutable<typeof matchTypes.PHASE_MS>;

/**
 * The engine reads PHASE_MS on every transition and the app runs in this
 * process, so shrinking the fixed screen times keeps a full match to a few
 * seconds without changing any rule the client can observe. QUESTION length
 * still comes from the mode, and LOCKED stays real because it is also the
 * late-answer grace.
 */
export function fastPhases(
  overrides: Partial<typeof matchTypes.PHASE_MS> = {},
): () => void {
  const before = { ...phaseMs };
  Object.assign(phaseMs, {
    STARTING: 600,
    ROUND_INTRO: 500,
    ROUND_INTRO_MEDIA: 500,
    REVEAL: 500,
    LEADERBOARD: 500,
    PODIUM: 1500,
    ...overrides,
  });
  return () => Object.assign(phaseMs, before);
}

/** Sets one PHASE_MS entry for the rest of a test; returns the restore. */
export function phaseTime(
  phase: keyof typeof matchTypes.PHASE_MS,
  ms: number,
): () => void {
  const before = phaseMs[phase];
  phaseMs[phase] = ms as never;
  return () => {
    phaseMs[phase] = before as never;
  };
}

/** Same idea for the top-level engine constants (read through the module object at call time). */
export function engineConst(
  name: 'PAUSE_ABORT_MS' | 'HOST_CHECK_MS' | 'BOT_MIN_DELAY_MS',
  value: number,
): () => void {
  const mod = matchTypes as unknown as Record<string, number>;
  const before = mod[name];
  mod[name] = value;
  return () => {
    mod[name] = before;
  };
}

export interface FixtureQuiz {
  id: string;
  format: string;
  publishedVersion: number;
  doc: QuizDocument;
}

/** A seeded golden fixture quiz (tag `fixture:<name>`) with its published document. */
export async function fixtureQuiz(
  t: TestApp,
  name: string,
): Promise<FixtureQuiz> {
  const quiz = await t.prisma.quiz.findFirstOrThrow({
    where: { tags: { has: `fixture:${name}` } },
    select: { id: true, format: true, publishedVersion: true },
  });
  const version = await t.prisma.quizVersion.findUniqueOrThrow({
    where: {
      quizId_version: { quizId: quiz.id, version: quiz.publishedVersion },
    },
    select: { doc: true },
  });
  return { ...quiz, doc: version.doc as unknown as QuizDocument };
}

export function correctPayload(doc: QuizDocument, item: Item): object {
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
    case 'point_map':
      return { lat: inp.correctPoint!.lat, lng: inp.correctPoint!.lng };
    case 'drag_order': {
      const order = doc.items.map((i) => i.id).filter((id) => id !== item.id);
      order.splice(item.orderIndex ?? 0, 0, item.id);
      return { order };
    }
    case 'drag_bucket':
      return { assignments: { [item.id]: item.bucketId } };
    default:
      throw new Error(`no correct payload for ${String(inp.kind)}`);
  }
}

export function wrongPayload(doc: QuizDocument, item: Item): object {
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
    case 'point_map':
      return { lat: -inp.correctPoint!.lat, lng: inp.correctPoint!.lng + 180 };
    case 'tap_region':
      return {
        regionId:
          (doc.pool ?? []).find((o) => o.id !== item.poolOptionId)?.id ??
          'nowhere',
      };
    case 'drag_order':
      return { order: [] };
    case 'drag_bucket':
      return { assignments: { [item.id]: 'nowhere' } };
    default:
      return { text: 'definitely not it' };
  }
}

export interface AnswerAck {
  itemIdx: number;
  seq: number;
  ok: boolean;
  status?: string;
  error?: { code: string };
  at: number;
}

export interface PlayOptions {
  /** true → correct, false → wrong, null → do not answer. Default: always correct. */
  answer?: (item: Item, idx: number) => boolean | null;
  /** Wait after QUESTION before answering; qSeq is written just after the phase event. */
  delayMs?: number;
  /** Runs when a QUESTION is first seen; may hand back a replacement client (reconnect). */
  onQuestion?: (
    idx: number,
    c: GameClient,
  ) => Promise<GameClient | void> | GameClient | void;
  /** Runs after each answer ack (still inside that item's QUESTION or LOCKED). */
  afterAnswer?: (idx: number, c: GameClient, ack: any) => Promise<void> | void;
  /** Ignore items before this index (a test already drove them by hand). */
  fromItem?: number;
  timeoutMs?: number;
}

export interface PlayResult {
  podium: any;
  acks: AnswerAck[];
  client: GameClient;
}

/** Answers every QUESTION of a match from one client until PODIUM. */
export async function playMatch(
  t: TestApp,
  start: GameClient,
  matchId: string,
  opts: PlayOptions = {},
): Promise<PlayResult> {
  const match = await t.prisma.match.findUniqueOrThrow({
    where: { id: matchId },
    select: { quizId: true, quizVersion: true, itemOrder: true },
  });
  const version = await t.prisma.quizVersion.findUniqueOrThrow({
    where: {
      quizId_version: { quizId: match.quizId, version: match.quizVersion },
    },
    select: { doc: true },
  });
  const doc = version.doc as unknown as QuizDocument;
  const order = match.itemOrder as string[];
  const decide = opts.answer ?? (() => true);
  const deadline = Date.now() + (opts.timeoutMs ?? 90_000);
  const seen = new Set<number>();
  const acks: AnswerAck[] = [];
  let c = start;
  for (;;) {
    if (Date.now() > deadline)
      throw new Error(
        `match ${matchId} did not finish; saw ${c.events
          .filter((e) => e.event === 'match:phase')
          .map((e) => `${e.payload.phase}@${e.payload.itemIdx}`)
          .join(' ')}`,
      );
    const ev = c.events.find(
      (e) =>
        e.event === 'match:phase' &&
        e.payload.matchId === matchId &&
        ((e.payload.phase === 'QUESTION' && !seen.has(e.payload.phaseSeq)) ||
          e.payload.phase === 'PODIUM' ||
          e.payload.phase === 'ABORTED'),
    );
    if (!ev) {
      await sleep(20);
      continue;
    }
    if (ev.payload.phase === 'ABORTED')
      throw new Error(`match ${matchId} aborted`);
    if (ev.payload.phase === 'PODIUM') {
      const podium = await c.waitFor(
        'match:podium',
        (p) => p.matchId === matchId,
      );
      return { podium, acks, client: c };
    }
    const seq = ev.payload.phaseSeq as number;
    const idx = ev.payload.itemIdx as number;
    seen.add(seq);
    if (idx < (opts.fromItem ?? 0)) continue;
    if (opts.onQuestion) {
      const next = await opts.onQuestion(idx, c);
      if (next) {
        c = next;
        for (const e of c.events)
          if (e.event === 'match:phase' && e.payload.phase === 'QUESTION')
            seen.add(e.payload.phaseSeq);
      }
    }
    const item = doc.items.find((i) => i.id === order[idx])!;
    const verdict = decide(item, idx);
    if (verdict === null) continue;
    await sleep(opts.delayMs ?? 150);
    const ack = await c.emit('match:answer', {
      matchId,
      itemIdx: idx,
      seq,
      answerId: randomUUID(),
      payload: verdict ? correctPayload(doc, item) : wrongPayload(doc, item),
    });
    acks.push({ ...ack, itemIdx: idx, seq, at: Date.now() });
    if (opts.afterAnswer) await opts.afterAnswer(idx, c, ack);
  }
}

export interface OpenRoom {
  room: any;
  roomId: string;
  code: string;
  clients: GameClient[];
  joins: any[];
}

/** Creates a room as `host`, connects every actor and joins them (host first). */
export async function openRoom(
  t: TestApp,
  host: Actor,
  others: Actor[],
  body: Record<string, unknown> = {},
): Promise<OpenRoom> {
  const res = await client(t, host).post('/rooms', {
    title: 'Test room',
    lang: 'ar-EG',
    ...body,
  });
  if (res.status !== 201)
    throw new Error(`POST /rooms ${res.status}: ${JSON.stringify(res.body)}`);
  const room = res.body.room;
  const clients: GameClient[] = [];
  const joins: any[] = [];
  for (const a of [host, ...others]) {
    const c = await connect(t, a.accessToken);
    const ack = await c.emit('room:join', {
      roomId: room.id,
      ...(a !== host && { inviteCode: room.code }),
    });
    if (!ack.ok) throw new Error(`room:join ${JSON.stringify(ack)}`);
    clients.push(c);
    joins.push(ack);
  }
  return { room, roomId: room.id, code: room.code, clients, joins };
}

/** Phases a client saw for one match, in order. */
export function phasesOf(c: GameClient, matchId: string): string[] {
  return c.events
    .filter((e) => e.event === 'match:phase' && e.payload.matchId === matchId)
    .map((e) => e.payload.phase as string);
}

export function eventsOf(
  c: GameClient,
  event: string,
  matchId?: string,
): any[] {
  return c.events
    .filter(
      (e) => e.event === event && (!matchId || e.payload?.matchId === matchId),
    )
    .map((e) => e.payload);
}

export function closeAll(...cs: Array<GameClient | undefined>) {
  for (const c of cs) c?.close();
}

/**
 * Closes the given sockets and drops the engine's pending timer jobs so a
 * match still running when a suite ends cannot fire inside the next suite's
 * app (which shares the test Redis DB) while that app is shutting down.
 */
export async function quiesce(
  t: TestApp,
  sockets: Array<GameClient | undefined> = [],
): Promise<void> {
  closeAll(...sockets);
  const queues = t.app.get(QueueService);
  for (let round = 0; round < 2; round++) {
    await sleep(300);
    for (const name of [QUEUES.MATCH_PHASE, QUEUES.SHOWDOWN, QUEUES.RECAP])
      await queues.queue(name).drain(true);
  }
}
