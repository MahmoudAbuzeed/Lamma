/**
 * Live-engine helpers for unit specs: an in-memory Redis that also emulates
 * the `matchTransition` and `matchAnswerCas` Lua compare-and-sets (the real
 * scripts are covered in test/integration/match-state.int-spec.ts), a
 * MatchEngine wired to the kit mocks, and builders for quiz documents,
 * players and running matches.
 */
import {
  DEFAULT_RULES,
  ModeRules,
  mergeRules,
} from '../../src/mode/mode-rules';
import type { Item, QuizDocument } from '../../src/quiz/quiz-document';
import { MatchState } from '../../src/match/match-state';
import { MatchEngine } from '../../src/match/match.engine';
import type {
  MatchContext,
  MatchMeta,
  PlayerState,
} from '../../src/match/match.types';
import {
  makeFlags,
  makePrisma,
  makeQueue,
  makeRealtime,
  makeRedis,
} from './mocks';

export type MatchRedis = ReturnType<typeof makeMatchRedis>;

export function makeMatchRedis() {
  const redis = makeRedis();
  const { hashes } = redis.store;
  const c = redis.client;
  c.defineCommand = jest.fn();
  c.hsetnx = jest.fn((k: string, f: string, v: string) => {
    const m = hashes.get(k) ?? hashes.set(k, new Map()).get(k)!;
    if (m.has(f)) return Promise.resolve(0);
    m.set(f, String(v));
    return Promise.resolve(1);
  });
  c.matchTransition = jest.fn(
    (
      key: string,
      expected: string,
      phase: string,
      startedAt: string,
      endsAt: string,
      itemIdx: string,
      roundIdx: string,
    ) => {
      const h = hashes.get(key);
      const seq = h?.get('phaseSeq');
      if (!h || seq === undefined || seq !== expected)
        return Promise.resolve(0);
      const next = Number(seq) + 1;
      h.set('phase', phase);
      h.set('phaseSeq', String(next));
      h.set('phaseStartedAt', startedAt);
      h.set('phaseEndsAt', endsAt);
      h.set('itemIdx', itemIdx);
      h.set('roundIdx', roundIdx);
      return Promise.resolve(next);
    },
  );
  c.matchAnswerCas = jest.fn(
    (key: string, field: string, expected: string, next: string) => {
      const h = hashes.get(key);
      if (!h || h.get(field) !== expected) return Promise.resolve(0);
      h.set(field, next);
      return Promise.resolve(1);
    },
  );
  c.keys = jest.fn((pattern: string) => {
    const prefix = pattern.replace(/\*$/, '');
    const all = [
      ...redis.store.kv.keys(),
      ...hashes.keys(),
      ...redis.store.sets.keys(),
      ...redis.store.zsets.keys(),
    ];
    return Promise.resolve(
      [...new Set(all)].filter((k) => k.startsWith(prefix)),
    );
  });
  return redis;
}

export function mcqItem(n: number, patch: Partial<Item> = {}): Item {
  return {
    id: `i${n}`,
    prompt: { kind: 'text', text: `Question ${n}?` },
    input: {
      kind: 'mcq',
      options: [1, 2, 3].map((o) => ({ id: `i${n}o${o}`, text: `Opt ${o}` })),
      correctOptionId: `i${n}o1`,
    },
    ...patch,
  };
}

export function mcqDoc(count: number, patch: Partial<QuizDocument> = {}) {
  return {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
    items: Array.from({ length: count }, (_, i) => mcqItem(i + 1)),
    ...patch,
  } as QuizDocument;
}

export const right = (n: number) => ({ optionId: `i${n}o1` });
export const wrong = (n: number) => ({ optionId: `i${n}o2` });

export function player(
  userId: string,
  patch: Partial<PlayerState> = {},
): PlayerState {
  return {
    userId,
    name: userId,
    avatarUrl: null,
    role: 'PLAYER',
    team: null,
    connected: true,
    isBot: false,
    joinedAtItem: 0,
    score: 0,
    streak: 0,
    bestStreak: 0,
    lives: 999,
    eliminated: false,
    lockedOut: false,
    wager: 0,
    correct: 0,
    answered: 0,
    ...patch,
  };
}

export function makeRooms() {
  return {
    assertHost: jest.fn().mockResolvedValue({ id: 'room-1', settings: {} }),
    currentMatchId: jest.fn().mockResolvedValue(null),
    settingsOf: jest.fn((room: { settings?: Record<string, unknown> }) => ({
      lang: 'ar',
      autoRematch: false,
      ...(room?.settings ?? {}),
    })),
    setCurrentMatch: jest.fn().mockResolvedValue(undefined),
    setStatus: jest.fn().mockResolvedValue(undefined),
    hostHasPremiumPacks: jest.fn().mockResolvedValue(false),
    connectedSet: jest.fn().mockResolvedValue(new Set<string>()),
    migrateHost: jest.fn().mockResolvedValue(null),
    markConnected: jest.fn().mockResolvedValue(undefined),
    setPendingRematch: jest.fn().mockResolvedValue(undefined),
    takePendingRematch: jest.fn().mockResolvedValue(true),
    teamsOf: jest.fn().mockResolvedValue({}),
    saveTeams: jest.fn().mockResolvedValue(undefined),
    storedTeamInfo: jest.fn().mockResolvedValue({
      names: [null, null] as Array<string | null>,
      captains: [null, null] as Array<string | null>,
    }),
    silence: jest.fn().mockResolvedValue(undefined),
    unsilence: jest.fn().mockResolvedValue(undefined),
    silencedIn: jest.fn().mockResolvedValue(null),
  };
}

export function makeModes(
  mode: Partial<{
    id: string;
    slug: string;
    applicableFormats: string[];
    rules: unknown;
  }> = {},
) {
  const m = {
    id: 'mode-1',
    slug: 'classic',
    name: 'Classic',
    isOfficial: false,
    applicableFormats: ['MULTIPLE_CHOICE'],
    rules: {},
    ...mode,
  };
  return {
    mode: m,
    getBySlugOrId: jest.fn().mockResolvedValue(m),
    rulesOf: jest.fn((x: { rules: unknown }) =>
      mergeRules(x.rules as Parameters<typeof mergeRules>[0]),
    ),
  };
}

export function makeEngine(
  opts: { flags?: Record<string, boolean>; redis?: MatchRedis } = {},
) {
  const prisma = makePrisma();
  prisma.answer.findMany.mockResolvedValue([]);
  const redis = opts.redis ?? makeMatchRedis();
  const flags = makeFlags({ ai_host: false, ...opts.flags });
  const queue = makeQueue();
  const realtime = makeRealtime();
  const modes = makeModes();
  const media = {
    manifestFor: jest.fn().mockResolvedValue([]),
    urlFor: jest.fn((k: string) => Promise.resolve(`url:${k}`)),
    createFromBuffer: jest.fn(),
  };
  const tts = { isConfigured: jest.fn(() => false), synthesize: jest.fn() };
  const ai = { isAvailable: jest.fn(() => false) };
  const rooms = makeRooms();
  const state = new MatchState(redis as any);
  const engine = new MatchEngine(
    prisma as any,
    redis as any,
    flags as any,
    queue as any,
    realtime as any,
    modes as any,
    media as any,
    tts as any,
    ai as any,
    rooms as any,
    state,
  );
  return {
    engine,
    state,
    prisma,
    redis,
    flags,
    queue,
    realtime,
    modes,
    media,
    tts,
    ai,
    rooms,
  };
}

export type EngineKit = ReturnType<typeof makeEngine>;

export interface SeedOpts {
  id?: string;
  roomId?: string;
  phase?: MatchMeta['phase'];
  phaseSeq?: number;
  itemIdx?: number;
  roundIdx?: number;
  kind?: MatchMeta['kind'];
  hostUserId?: string;
  rules?: Parameters<typeof mergeRules>[0];
  doc?: QuizDocument;
  players?: PlayerState[];
  /** Milliseconds since the question opened; sets qStart/qSeq like enterQuestion. */
  questionAgoMs?: number;
  /** The quiz is a question bank. */
  bank?: boolean;
}

/** Writes a running match straight into MatchState, skipping `start`. */
export async function seedMatch(k: EngineKit, o: SeedOpts = {}) {
  const doc = o.doc ?? mcqDoc(3);
  const rules: ModeRules = o.rules ? mergeRules(o.rules) : DEFAULT_RULES;
  const now = Date.now();
  const ctx: MatchContext = {
    meta: {
      id: o.id ?? 'm1',
      roomId: o.roomId ?? 'room-1',
      quizId: 'quiz-1',
      quizVersion: 1,
      modeId: 'mode-1',
      kind: o.kind ?? 'ROOM',
      lang: 'ar',
      difficulty: 'MEDIUM' as const,
      hostUserId: o.hostUserId ?? 'u1',
      itemCount: doc.items.filter((i) => !i.extra).length,
      phase: o.phase ?? 'QUESTION',
      phaseSeq: o.phaseSeq ?? 5,
      phaseStartedAt: now,
      phaseEndsAt: now + 10_000,
      itemIdx: o.itemIdx ?? 0,
      roundIdx: o.roundIdx ?? 0,
      pausedAt: 0,
    },
    rules,
    doc,
    itemOrder: doc.items.filter((i) => !i.extra).map((i) => i.id),
    ...(o.bank && { bank: true }),
  };
  const players = o.players ?? [player('u1'), player('u2')];
  await k.state.create(ctx, players);
  if (o.questionAgoMs !== undefined || ctx.meta.phase === 'QUESTION')
    await k.redis.client.hset(
      k.state.key(ctx.meta.id),
      'qStart',
      String(now - (o.questionAgoMs ?? 0)),
      'qSeq',
      String(ctx.meta.phaseSeq),
    );
  k.redis.client.matchTransition.mockClear();
  k.queue.add.mockClear();
  return ctx;
}

/** Phase and seq as stored in Redis. */
export async function phaseOf(k: EngineKit, id = 'm1') {
  const m = await k.state.meta(id);
  return { phase: m?.phase, seq: m?.phaseSeq, itemIdx: m?.itemIdx };
}

/** Every jobId passed to queue.add so far. */
export function jobIds(k: EngineKit): string[] {
  return k.queue.add.mock.calls
    .map((c) => c[3]?.jobId)
    .filter((id): id is string => !!id);
}
