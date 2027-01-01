import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Difficulty,
  MatchKind,
  Prisma,
  QuizFormat,
  QuizStatus,
} from '@prisma/client';
import { Job } from 'bullmq';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { QueueService } from '../queue/queue.service';
import { QUEUES } from '../queue/queue.constants';
import { RealtimeService } from '../realtime/realtime.service';
import { ModeService } from '../mode/mode.service';
import { MediaService } from '../media/media.service';
import { TtsService } from '../tts/tts.service';
import { AiService } from '../ai/ai.service';
import { RoomService } from '../room/room.service';
import {
  ModeRules,
  TEAM_PLAY_FLAG,
  isTable,
  isTeamPlay,
  type AnswerWay,
  type BoardLength,
  type PartyFlow,
} from '../mode/mode-rules';
import {
  applyDifficulty,
  isDifficultyChoice,
  resolveDifficultyChoice,
  type DifficultyChoice,
  type DifficultyLevel,
} from '../mode/difficulty';
import { clampWager, partyPoints, scoreItem } from '../scoring/scoring';
import { bingoSize, buildCard, countLines, lineBonus } from '../mode/bingo';
import {
  AnswerPayload,
  Item,
  QuizDocument,
  checkAnswer,
  itemDifficulty,
  revealFor,
  sanitizeDocument,
} from '../quiz/quiz-document';
import { PUBLIC_STATUSES } from '../quiz/quiz.service';
import { gameOf, playsGame } from '../games/games';
import {
  bankPool,
  drawFromBank,
  liveSeen,
  mergeSeen,
  roundDocument,
  type SeenMap,
} from '../quiz/bank-draw';
import { countLiveRound, playersSeen } from '../quiz/quiz-bank.service';
import { MatchState, tallyVotes } from './match-state';
import { AflamEngine, type AflamActorJob } from './aflam/aflam.engine';
import { aflamTitles } from './aflam/aflam-titles';
import { BoardEngine } from './board/board.engine';
import { EVENING_MODE } from './evening/evening';
import { EveningEngine, type EveningJob } from './evening/evening.engine';
import { TeamPlayEngine } from './team-play/team-play.engine';
import type { TeamRow } from './team-play/team-play.types';
import {
  PEER_FEED_MAX_PLAYERS,
  sampleItems,
  startOptionErrors,
  withStartOptions,
} from './start-options';
import {
  buildFinaleCandidates,
  lowestUnused,
  nearestDifficulty,
  remainingPicks,
  resolveDifficulty,
  resumeTarget,
} from './party-finale';
import { hostLine, HostMoment } from './host-lines';
import { coded, localeLabel, t, toLocale } from '../i18n';
import {
  CONTENT_RULES_PROMPT,
  checkContent,
} from '../content-policy/content-policy';
import { quranIndex } from '../content-policy/quran-corpus';
import { localizeMode } from '../mode/mode-i18n';
import {
  BOT_MIN_DELAY_MS,
  FinaleCandidate,
  FinaleDifficulty,
  FinaleState,
  HOST_CHECK_MS,
  MatchContext,
  PAUSE_ABORT_MS,
  Phase,
  PHASE_MS,
  PlayerState,
  ROUND_SIZE,
  Standing,
  StoredAnswer,
} from './match.types';

export const BOT_USER_EMAIL = 'bot@system.invalid';

interface AdvanceJob {
  matchId: string;
  expectedSeq: number;
}
interface BotJob {
  matchId: string;
  itemIdx: number;
  userId: string;
  expectedSeq: number;
}
interface CheckJob {
  matchId: string;
  userId?: string;
}
interface RematchJob {
  roomId: string;
  matchId: string;
  quizId: string;
  modeId: string;
  kind: MatchKind;
}
/** Gap between the podium leaving the screen and the next match's STARTING. */
const REMATCH_DELAY_MS = 5000;
/** How long a room remembers what it was dealt of a bank. */
const BANK_ROOM_TTL_S = 24 * 3600;

const RECAP_SYSTEM = `You are a witty trivia show host. Write a short, warm recap (2 sentences) of a finished match in the given locale and give each player a playful one-word-ish award title. Output JSON only: {"recap":"...","awards":[{"name":"...","title":"..."}]}.

${CONTENT_RULES_PROMPT}
The recap and the award titles keep to them: no title calls a player a god, a deity, a saint or a figure of myth.`;

export interface AnswerDto {
  itemIdx: number;
  seq: number;
  answerId: string;
  payload: AnswerPayload;
  /** Party: the confidence value sent with the answer instead of a `match:wager` before it. */
  wager?: number;
}
export type AnswerStatus =
  | 'accepted'
  | 'dup'
  | 'late'
  | 'wrong_phase'
  | 'locked'
  | 'not_player'
  | 'beaten'
  | 'bad_wager'
  | 'not_captain';

/** One player's answer as the others see it before the reveal: no verdict. */
export interface PeerAnswer {
  userId: string;
  payload: unknown;
  wager: number | null;
}

export interface AnswerResult {
  status: AnswerStatus;
  serverMs?: number;
  wager?: number;
  remaining?: number[];
  peers?: PeerAnswer[];
}

/** What the server holds about the caller leaving the app on the current item. */
export interface FocusResult {
  leftApp: boolean;
  /** The caller's question is lost to it (never in a party, where the host judges). */
  forfeited: boolean;
}

export interface RevealRow {
  userId: string;
  payload: unknown;
  isCorrect: boolean;
  ms: number;
  points: number;
  streak: number;
  wager?: number;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** What `start` may be asked for. */
interface StartOptions {
  /** Every mode but Aflam and the board games plays a quiz. */
  quizId?: string;
  modeId: string;
  kind?: MatchKind;
  startingMs?: number;
  botCount?: number;
  difficulty?: DifficultyChoice;
  itemCount?: number;
  itemSeconds?: number;
  partyFlow?: PartyFlow;
  hostPlays?: boolean;
  answerWay?: AnswerWay;
  /** Aflam only. */
  targetScore?: number;
  actSeconds?: number;
  /** Board games only. */
  length?: BoardLength;
  /** An extra set of a game with no quiz; `null` is the game's own content. */
  set?: string | null;
}

@Injectable()
export class MatchEngine {
  private readonly logger = new Logger(MatchEngine.name);
  /** Draws RANDOM levels; tests pin it. */
  rng: () => number = Math.random;
  private botUserId: string | null = null;
  /** The phases of a match that plays no quiz (the `aflam` mode). */
  readonly aflam: AflamEngine;
  /** The phases of the games the server deals a board for. */
  readonly boards: BoardEngine;
  /** What a team does instead of a player in a match two teams answer together. */
  readonly teamPlay: TeamPlayEngine;
  /** Four games in a row with one table. */
  readonly evening: EveningEngine;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly flags: FeatureFlagService,
    private readonly queues: QueueService,
    private readonly realtime: RealtimeService,
    private readonly modes: ModeService,
    private readonly media: MediaService,
    private readonly tts: TtsService,
    private readonly ai: AiService,
    private readonly rooms: RoomService,
    private readonly state: MatchState,
  ) {
    this.aflam = new AflamEngine({
      prisma: this.prisma,
      redis: this.redis.client,
      flags: this.flags,
      state: this.state,
      realtime: this.realtime,
      rooms: this.rooms,
      titles: aflamTitles,
      ayahIndex: quranIndex,
      rng: () => this.rng(),
      enter: (ctx, expectedSeq, phase, ms, itemIdx, roundIdx, extra) =>
        this.enter(ctx, expectedSeq, phase, ms, itemIdx, roundIdx, extra),
      emit: (ctx, event, payload) => this.emit(ctx, event, payload),
      emitTo: (ctx, userIds, event, payload) =>
        this.emitTo(ctx, userIds, event, payload),
      scheduleActorCheck: (job, delayMs) =>
        this.schedule(
          job.matchId,
          'aflamcheck',
          job,
          delayMs,
          `${job.matchId}-aflamcheck-${job.expectedSeq}`,
        ),
      abort: (ctx) => this.abort(ctx),
      finished: (matchId, results) => this.runFinishHooks(matchId, results),
    });
    this.boards = new BoardEngine({
      prisma: this.prisma,
      redis: this.redis.client,
      flags: this.flags,
      state: this.state,
      realtime: this.realtime,
      rooms: this.rooms,
      media: this.media,
      rng: () => this.rng(),
      enter: (ctx, expectedSeq, phase, ms, itemIdx, roundIdx, extra) =>
        this.enter(ctx, expectedSeq, phase, ms, itemIdx, roundIdx, extra),
      emit: (ctx, event, payload) => this.emit(ctx, event, payload),
      emitTo: (ctx, userIds, event, payload) =>
        this.emitTo(ctx, userIds, event, payload),
      ayahIndex: quranIndex,
      abort: (ctx) => this.abort(ctx),
      evening: (ctx, standings) => this.evening.finished(ctx, standings),
      finished: (matchId, results) => this.runFinishHooks(matchId, results),
    });
    this.evening = new EveningEngine({
      prisma: this.prisma,
      redis: this.redis.client,
      flags: this.flags,
      realtime: this.realtime,
      rooms: this.rooms,
      rng: () => this.rng(),
      start: (hostUserId, roomId, opts) =>
        this.startMatch(hostUserId, roomId, opts),
      schedule: (job, delayMs) =>
        this.schedule(
          job.eveningId,
          'evening',
          job,
          delayMs,
          `evening-${job.eveningId}-${job.idx}`,
        ),
    });
    this.teamPlay = new TeamPlayEngine({
      redis: this.redis.client,
      state: this.state,
      rooms: this.rooms,
      emit: (ctx, event, payload) => this.emit(ctx, event, payload),
      emitTo: (ctx, userIds, event, payload) =>
        this.emitTo(ctx, userIds, event, payload),
      lock: (ctx, expectedSeq) => this.enterLocked(ctx, expectedSeq),
      itemTimeMs: (rules, itemCount) => this.itemTimeMs(rules, itemCount),
      itemAt: (ctx, idx) => this.itemAt(ctx, idx),
      docAt: (ctx, idx) => this.docAt(ctx, idx),
    });
    this.queues.worker<
      AdvanceJob | BotJob | CheckJob | RematchJob | AflamActorJob | EveningJob
    >(
      QUEUES.MATCH_PHASE,
      async (job) => {
        switch (job.name) {
          case 'advance':
            return this.advance(
              (job.data as AdvanceJob).matchId,
              (job.data as AdvanceJob).expectedSeq,
            );
          case 'bot':
            return this.botAnswer(job.data as BotJob);
          case 'hostcheck':
            return this.hostCheck(job.data as CheckJob);
          case 'abortcheck':
            return this.abortCheck((job.data as CheckJob).matchId);
          case 'rematch':
            return this.rematch(job.data as RematchJob);
          case 'aflamcheck':
            return this.aflam.actorCheck(job.data as AflamActorJob);
          case 'evening':
            return this.evening.due(job.data as EveningJob);
          default:
            return;
        }
      },
      { concurrency: 16 },
    );
    this.queues.worker<{ matchId: string }>(
      QUEUES.RECAP,
      (job) => this.recap(job),
      { concurrency: 2 },
    );
  }

  // ─── Helpers ──────────────────────────────────────────────────────

  private itemTimeMs(rules: ModeRules, itemCount: number): number {
    if (rules.timer.kind === 'perItem') return rules.timer.seconds * 1000;
    if (rules.timer.kind === 'none') return 30_000;
    return clamp(
      Math.round((rules.timer.seconds * 1000) / Math.max(1, itemCount)),
      8_000,
      30_000,
    );
  }

  private itemAt(ctx: MatchContext, idx: number): Item {
    if (idx === ctx.meta.itemCount && ctx.finale?.item) return ctx.finale.item;
    const id = ctx.itemOrder[idx];
    const item = ctx.doc.items.find((i) => i.id === id);
    if (!item) throw new Error(`item ${id} missing`);
    return item;
  }

  /** The finale item is judged and preloaded against its own quiz's document. */
  private docAt(ctx: MatchContext, idx: number): QuizDocument {
    return idx === ctx.meta.itemCount && ctx.finale?.doc
      ? ctx.finale.doc
      : ctx.doc;
  }

  private isFinaleItem(ctx: MatchContext, idx: number): boolean {
    return ctx.rules.party.enabled && idx >= ctx.meta.itemCount;
  }

  private hasFinale(ctx: MatchContext): boolean {
    return (
      ctx.rules.party.enabled &&
      !!ctx.finale &&
      Object.keys(ctx.finale.candidates).length > 0
    );
  }

  private partyMs(ctx: MatchContext, fixed: number): number {
    return ctx.rules.party.enabled
      ? ctx.rules.party.reviewSeconds * 1000
      : fixed;
  }

  private humans(players: PlayerState[]): PlayerState[] {
    return this.active(players).filter((p) => !p.isBot);
  }

  /** The media an item is asked with: its prompt, its choices and the picture they tap. */
  private itemMedia(doc: QuizDocument, item: Item) {
    return (doc.media ?? []).filter(
      (m) =>
        m.id === item.prompt.mediaId ||
        m.id === item.mediaId ||
        m.id === doc.image?.mediaId ||
        (item.input.options ?? []).some((o) => o.mediaId === m.id),
    );
  }

  /** Media manifest for one item; PICTURE_BOX sends the whole scrambled set. */
  private preloadFor(doc: QuizDocument, item: Item) {
    // A PICTURE_BOX item's picture is its reward: preloading only that one
    // would give the answer away, so the whole (order-scrambled) set is sent.
    return this.media.manifestFor(
      doc.format === 'PICTURE_BOX'
        ? sanitizeDocument(doc)
        : { ...doc, media: this.itemMedia(doc, item) },
    );
  }

  /** A PICTURE_BOX shows its pictures only as rewards, so nobody waits for them. */
  private introMs(doc: QuizDocument, item: Item): number {
    return doc.format !== 'PICTURE_BOX' && this.itemMedia(doc, item).length > 0
      ? PHASE_MS.ROUND_INTRO_MEDIA
      : PHASE_MS.ROUND_INTRO;
  }

  /**
   * The finale stays on the played quiz's subject: its own items the match
   * did not draw first, then other published quizzes of the same category
   * (same format and language). Nothing else, so a quiz played whole with no
   * neighbour in its category has no finale.
   */
  private async pickFinaleCandidates(
    quiz: {
      id: string;
      format: QuizFormat;
      lang: string;
      difficulty: Difficulty;
      categoryId: string | null;
    },
    own: { versionId: string; doc: QuizDocument; played: string[] },
  ): Promise<FinaleState | null> {
    const state = (
      candidates: Partial<Record<FinaleDifficulty, FinaleCandidate>>,
    ): FinaleState | null =>
      Object.keys(candidates).length
        ? { candidates, difficulty: null, tally: null, item: null, doc: null }
        : null;
    const fromOwn = state(
      buildFinaleCandidates(
        [
          {
            quizId: quiz.id,
            versionId: own.versionId,
            quizDifficulty: quiz.difficulty,
            categoryId: quiz.categoryId,
            items: own.doc.items ?? [],
            skip: new Set(own.played),
          },
        ],
        quiz.categoryId,
      ),
    );
    if (fromOwn || !quiz.categoryId) return fromOwn;
    const quizzes = await this.prisma.quiz.findMany({
      where: {
        id: { not: quiz.id },
        status: { in: PUBLIC_STATUSES },
        format: quiz.format,
        lang: quiz.lang,
        categoryId: quiz.categoryId,
        publishedVersion: { gt: 0 },
      },
      select: {
        id: true,
        difficulty: true,
        categoryId: true,
        publishedVersion: true,
      },
      orderBy: { plays: 'desc' },
      take: 60,
    });
    if (!quizzes.length) return null;
    const picked = shuffle(quizzes).slice(0, 12);
    const versions = await this.prisma.quizVersion.findMany({
      where: {
        OR: picked.map((q) => ({ quizId: q.id, version: q.publishedVersion })),
      },
      select: { id: true, quizId: true, doc: true },
    });
    const byQuiz = new Map(picked.map((q) => [q.id, q]));
    return state(
      buildFinaleCandidates(
        versions.flatMap((v) => {
          const q = byQuiz.get(v.quizId);
          if (!q) return [];
          return [
            {
              quizId: v.quizId,
              versionId: v.id,
              quizDifficulty: q.difficulty,
              categoryId: q.categoryId,
              items: (v.doc as unknown as QuizDocument).items ?? [],
            },
          ];
        }),
        quiz.categoryId,
      ),
    );
  }

  private bankKey(roomId: string, quizId: string): string {
    return `room:${roomId}:bank:${quizId}`;
  }

  /**
   * What the people in the room were dealt of a bank: their own views, and
   * this room's earlier matches on it (which also hold a match that never
   * reached its podium).
   */
  private async roomSeen(
    roomId: string,
    quizId: string,
    userIds: string[],
  ): Promise<SeenMap> {
    const [players, dealt] = await Promise.all([
      playersSeen(this.prisma, [...new Set(userIds)], quizId),
      this.redis.client.smembers(this.bankKey(roomId, quizId)),
    ]);
    return mergeSeen([
      players,
      Object.fromEntries((dealt ?? []).map((id) => [id, 1])),
    ]);
  }

  private async noteDealt(roomId: string, quizId: string, itemIds: string[]) {
    if (!itemIds.length) return;
    const key = this.bankKey(roomId, quizId);
    await this.redis.client.sadd(key, ...itemIds);
    await this.redis.client.expire(key, BANK_ROOM_TTL_S);
  }

  /** The questions a bank match asked count toward every person's views of it, the host's too. */
  private async countBankRound(ctx: MatchContext, players: PlayerState[]) {
    if (!ctx.bank) return;
    const asked = ctx.itemOrder.slice(0, Math.max(0, ctx.meta.itemIdx + 1));
    const pick = ctx.finale?.difficulty
      ? ctx.finale.candidates[ctx.finale.difficulty]
      : null;
    if (ctx.finale?.item && pick?.quizId === ctx.meta.quizId)
      asked.push(ctx.finale.item.id);
    const people = players
      .filter((p) => !p.isBot)
      .map((p) => p.userId)
      .concat(ctx.meta.hostUserId);
    try {
      await countLiveRound(this.prisma, people, ctx.meta.quizId, asked);
    } catch (err) {
      this.logger.warn(`bank views: ${(err as Error).message}`);
    }
  }

  private async emit(
    ctx: MatchContext,
    event: string,
    payload: Record<string, unknown>,
  ) {
    const seq = await this.state.nextSeq(ctx.meta.id);
    this.realtime.toRoom(ctx.meta.roomId, event, {
      matchId: ctx.meta.id,
      ...payload,
      seq,
      serverNow: Date.now(),
    });
  }

  /** Like `emit`, for the listed users only; they see a gap in `seq`, never a repeat. */
  private async emitTo(
    ctx: MatchContext,
    userIds: string[],
    event: string,
    payload: Record<string, unknown>,
  ) {
    if (!userIds.length) return;
    const seq = await this.state.nextSeq(ctx.meta.id);
    this.realtime.toUsers(userIds, event, {
      matchId: ctx.meta.id,
      ...payload,
      seq,
      serverNow: Date.now(),
    });
  }

  private peerRows(
    answers: Record<string, StoredAnswer>,
    exceptUserId?: string,
  ): PeerAnswer[] {
    return Object.entries(answers)
      .filter(([userId]) => userId !== exceptUserId)
      .map(([userId, a]) => ({
        userId,
        payload: a.payload,
        wager: a.wager ?? null,
      }));
  }

  /** Table flow: answers are closed, so everyone sees what everyone sent; no verdicts yet. */
  private async emitAnswers(ctx: MatchContext) {
    const idx = ctx.meta.itemIdx;
    const [answers, players] = await Promise.all([
      this.state.answers(ctx.meta.id, idx),
      this.state.players(ctx.meta.id),
    ]);
    const alive = this.active(players);
    await this.emit(ctx, 'match:answers', {
      itemIdx: idx,
      answers: players
        .filter((p) => p.role === 'PLAYER' && !p.eliminated)
        .map((p) => ({
          userId: p.userId,
          payload: answers[p.userId]?.payload ?? null,
          wager: answers[p.userId]?.wager ?? null,
        })),
      answered: alive.filter((p) => answers[p.userId]).length,
      total: alive.length,
    });
  }

  private async schedule(
    matchId: string,
    name:
      | 'advance'
      | 'bot'
      | 'hostcheck'
      | 'abortcheck'
      | 'rematch'
      | 'aflamcheck'
      | 'evening',
    data: object,
    delay: number,
    jobId: string,
  ) {
    await this.queues.add(QUEUES.MATCH_PHASE, name, data, {
      delay,
      jobId,
      removeOnComplete: true,
      removeOnFail: 50,
      attempts: 1,
    });
  }

  /** Humans who played (the party referee and bots never count as plays). */
  private scorers(players: PlayerState[]): PlayerState[] {
    return players.filter((p) => p.role === 'PLAYER' && !p.isBot);
  }

  private active(players: PlayerState[]): PlayerState[] {
    return players.filter(
      (p) => p.role === 'PLAYER' && !p.eliminated && (p.connected || p.isBot),
    );
  }

  private standings(
    players: PlayerState[],
    rules: ModeRules,
  ): {
    standings: Standing[];
    teams?: Array<{ team: number; score: number; members: string[] }>;
  } {
    const sorted = [...players]
      .filter((p) => p.role === 'PLAYER')
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.bestStreak - a.bestStreak ||
          a.joinedAtItem - b.joinedAtItem,
      );
    const standings = sorted.map((p, i) => ({
      userId: p.userId,
      name: p.name,
      avatarUrl: p.avatarUrl,
      score: p.score,
      rank: i + 1,
      team: p.team,
      streak: p.streak,
      eliminated: p.eliminated,
      isBot: p.isBot,
    }));
    if (!rules.team.enabled) return { standings };
    const teams = new Map<
      number,
      { team: number; score: number; members: string[] }
    >();
    for (const p of sorted) {
      const t = teams.get(p.team ?? 0) ?? {
        team: p.team ?? 0,
        score: 0,
        members: [],
      };
      t.score += p.score;
      t.members.push(p.userId);
      teams.set(p.team ?? 0, t);
    }
    return {
      standings,
      teams: [...teams.values()].sort((a, b) => b.score - a.score),
    };
  }

  /** The standings and the team table of a running match, whoever scores in it. */
  private async board(
    ctx: MatchContext,
    players: PlayerState[],
  ): Promise<{
    standings: Standing[];
    teams?: Array<{ team: number; score: number; members: string[] }>;
  }> {
    return isTeamPlay(ctx.rules)
      ? this.teamPlay.table(ctx.meta.id, players)
      : this.standings(players, ctx.rules);
  }

  private bingoSizeOf(ctx: MatchContext): number {
    return ctx.rules.bingo.enabled
      ? bingoSize((ctx.doc.pool ?? []).length, ctx.rules.bingo.size)
      : 0;
  }

  private dealCard(ctx: MatchContext, p: PlayerState, size: number) {
    const answers = ctx.itemOrder
      .map((id) => ctx.doc.items.find((i) => i.id === id)?.poolOptionId)
      .filter((id): id is string => !!id);
    const card = buildCard(
      `${ctx.meta.id}:${p.userId}`,
      size,
      answers,
      (ctx.doc.pool ?? []).map((o) => o.id),
    );
    p.card = card.cells;
    p.marked = [];
    p.bingoLines = 0;
  }

  private sendCard(ctx: MatchContext, p: PlayerState) {
    this.realtime.toUser(p.userId, 'match:bingo_card', {
      matchId: ctx.meta.id,
      size: Math.round(Math.sqrt(p.card?.length ?? 0)),
      cells: p.card ?? [],
      marked: p.marked ?? [],
      lines: p.bingoLines ?? 0,
      serverNow: Date.now(),
    });
  }

  private async hostSay(
    ctx: MatchContext,
    moment: HostMoment,
    vars: Record<string, string | number> = {},
  ) {
    if (!this.flags.isEnabled('ai_host')) return;
    const rules = ctx.rules;
    const speedScores =
      !rules.party.enabled &&
      !rules.wager.enabled &&
      rules.scoring.speed.minFraction < 1;
    const text = hostLine(ctx.meta.lang, moment, vars, speedScores);
    const audioUrl = await this.hostAudio(ctx, text);
    await this.emit(ctx, 'match:host_line', { text, mood: moment, audioUrl });
  }

  /**
   * A public quiz plays in any room; a host's own unlisted or in-review quiz in
   * theirs. A private pack, or one waiting for the admins, plays while its
   * author is in the room, so a rematch after the author handed over the host
   * still starts.
   */
  private async mayPlayInRoom(
    quiz: {
      status: QuizStatus;
      authorId: string;
      tags: string[];
      drawCount: number | null;
    },
    hostUserId: string,
    roomId: string,
  ): Promise<boolean> {
    if (PUBLIC_STATUSES.includes(quiz.status)) return true;
    const game = gameOf(quiz);
    if (game) return this.flags.isExplicitlyEnabled(game.flag);
    if (quiz.authorId === hostUserId) return true;
    if (quiz.status !== 'PRIVATE' && quiz.status !== 'REVIEW') return false;
    const member = await this.prisma.roomMember.findFirst({
      where: { roomId, userId: quiz.authorId, leftAt: null },
      select: { id: true },
    });
    return !!member;
  }
  /** Cached by text hash; rendered lazily so the first play of a line has text only. */
  private async hostAudio(
    ctx: MatchContext,
    text: string,
  ): Promise<string | null> {
    if (!this.tts.isConfigured()) return null;
    const voice = ctx.meta.hostVoice ?? '';
    const key = `tts:line:${createHash('sha1').update(`${ctx.meta.lang}|${voice}|${text}`).digest('hex')}`;
    const cached = await this.redis.client.get(key);
    if (cached) return this.media.urlFor(cached);
    void (async () => {
      try {
        const buf = await this.tts.synthesize(
          text,
          ctx.meta.lang,
          ctx.meta.hostVoice,
          'cheerful',
        );
        const asset = await this.media.createFromBuffer(
          ctx.meta.hostUserId,
          'AUDIO',
          buf,
          'audio/mpeg',
          { attribution: 'host' },
        );
        await this.redis.client.set(key, asset.s3Key, 'EX', 30 * 24 * 3600);
      } catch (err) {
        this.logger.warn(`host line audio failed: ${(err as Error).message}`);
      }
    })();
    return null;
  }

  private async botId(): Promise<string> {
    if (this.botUserId) return this.botUserId;
    const bot = await this.prisma.user.findUnique({
      where: { email: BOT_USER_EMAIL },
      select: { id: true },
    });
    if (!bot) throw new Error('bot user missing; run the seed');
    this.botUserId = bot.id;
    return bot.id;
  }

  // ─── Start ────────────────────────────────────────────────────────

  /** A match, or a night of four (`modeId` is `evening`). Any match ends the night before it. */
  async start(
    hostUserId: string,
    roomId: string,
    opts: StartOptions,
  ): Promise<{ matchId: string }> {
    if (opts.modeId === EVENING_MODE) {
      if (!this.flags.isEnabled('rooms'))
        throw new ForbiddenException(coded('ROOMS_OFF'));
      return this.evening.begin(hostUserId, roomId);
    }
    const started = await this.startMatch(hostUserId, roomId, opts);
    await this.evening.drop(roomId);
    return started;
  }

  private async startMatch(
    hostUserId: string,
    roomId: string,
    opts: StartOptions,
  ): Promise<{ matchId: string }> {
    if (!this.flags.isEnabled('rooms'))
      throw new ForbiddenException(coded('ROOMS_OFF'));
    const room = await this.rooms.assertHost(hostUserId, roomId);
    if (await this.rooms.currentMatchId(roomId))
      throw new BadRequestException(coded('MATCH_RUNNING'));

    const kind: MatchKind = opts.kind ?? 'ROOM';
    const mode = await this.modes.getBySlugOrId(
      kind === 'LIVE5' ? 'live-5' : opts.modeId,
    );
    const modeRules = this.modes.rulesOf(mode);
    if (modeRules.aflam.enabled) {
      if (kind !== 'ROOM')
        throw new BadRequestException(coded('MODE_NOT_APPLICABLE'));
      return this.aflam.start(hostUserId, roomId, room, mode, modeRules, opts);
    }
    if (modeRules.board) {
      if (kind !== 'ROOM')
        throw new BadRequestException(coded('MODE_NOT_APPLICABLE'));
      return this.boards.start(hostUserId, roomId, room, mode, modeRules, opts);
    }
    const teamPlay = isTeamPlay(modeRules);
    if (teamPlay) {
      if (!this.flags.isExplicitlyEnabled(TEAM_PLAY_FLAG))
        throw new ForbiddenException(coded('TEAMS_OFF'));
      if (kind !== 'ROOM')
        throw new BadRequestException(coded('MODE_NOT_APPLICABLE'));
    }
    if (!opts.quizId)
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, { details: ['quizId is required'] }),
      );

    const quiz = await this.prisma.quiz.findUnique({
      where: { id: opts.quizId },
      select: {
        id: true,
        status: true,
        format: true,
        lang: true,
        difficulty: true,
        categoryId: true,
        publishedVersion: true,
        authorId: true,
        title: true,
        drawCount: true,
        isPremium: true,
        tags: true,
      },
    });
    if (
      !quiz ||
      quiz.publishedVersion === 0 ||
      !(await this.mayPlayInRoom(quiz, hostUserId, roomId))
    )
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    // The host's plan opens a premium pack to the whole room. Showdown pairs
    // strangers and never queues one (`ShowdownService`).
    if (
      quiz.isPremium &&
      kind !== 'SHOWDOWN' &&
      quiz.authorId !== hostUserId &&
      !(await this.rooms.hostHasPremiumPacks(hostUserId))
    )
      throw new ForbiddenException(coded('PREMIUM_REQUIRED'));
    const version = await this.prisma.quizVersion.findUnique({
      where: {
        quizId_version: { quizId: quiz.id, version: quiz.publishedVersion },
      },
      select: { id: true, doc: true },
    });
    if (!version) throw new NotFoundException(coded('QUIZ_VERSION_MISSING'));
    const doc = version.doc as unknown as QuizDocument;

    // A game's pack is played by its game's rules, and they by no other pack.
    if (
      !mode.applicableFormats.includes(quiz.format) ||
      !playsGame(mode.slug, quiz)
    )
      throw new BadRequestException(coded('MODE_NOT_APPLICABLE'));
    if (opts.difficulty !== undefined && !isDifficultyChoice(opts.difficulty))
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, {
          details: ['difficulty must be EASY, MEDIUM, HARD or RANDOM'],
        }),
      );
    const optionErrors = startOptionErrors(opts);
    if (optionErrors.length)
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, { details: optionErrors }),
      );
    const roomSettings = this.rooms.settingsOf(room);
    // Showdown pairs strangers, so it always plays the mode as written.
    const difficultyChoice =
      kind === 'SHOWDOWN'
        ? undefined
        : (opts.difficulty ?? roomSettings.nextDifficulty);
    const difficulty: DifficultyLevel =
      kind === 'SHOWDOWN'
        ? 'MEDIUM'
        : resolveDifficultyChoice(difficultyChoice, this.rng);
    // What the host chose for this match; a rematch finds it in the settings again.
    const chosen =
      kind === 'ROOM'
        ? {
            itemCount: opts.itemCount ?? roomSettings.nextItemCount,
            itemSeconds: opts.itemSeconds ?? roomSettings.nextItemSeconds,
            partyFlow: opts.partyFlow ?? roomSettings.nextPartyFlow,
            hostPlays: opts.hostPlays ?? roomSettings.nextHostPlays,
            answerWay: opts.answerWay ?? roomSettings.nextAnswerWay,
          }
        : {};
    const rules = withStartOptions(
      applyDifficulty(modeRules, difficulty),
      chosen,
    );
    const bingoSz = rules.bingo.enabled
      ? bingoSize((doc.pool ?? []).length, rules.bingo.size)
      : 0;
    if (rules.bingo.enabled && !bingoSz)
      throw new BadRequestException(coded('BINGO_POOL_TOO_SMALL'));

    const members = await this.prisma.roomMember.findMany({
      where: { roomId, leftAt: null, role: { not: 'SPECTATOR' } },
      orderBy: { joinedAt: 'asc' },
      include: { user: { select: { id: true, name: true, avatarUrl: true } } },
    });

    let itemOrder = doc.items.filter((i) => !i.extra).map((i) => i.id);
    const shuffled = rules.order === 'random' || !!doc.settings.shuffleItems;
    // A question bank is never played whole: a match is one round of its
    // pool, the size the host asked for or the bank's own. A level the host
    // chose picks the questions; with none the round is mixed.
    const bankRound = !!quiz.drawCount && !rules.bingo.enabled;
    if (bankRound) {
      itemOrder = drawFromBank(
        bankPool(doc, quiz.difficulty),
        liveSeen(
          await this.roomSeen(
            roomId,
            quiz.id,
            members.map((m) => m.userId).concat(hostUserId),
          ),
        ),
        kind === 'LIVE5' ? 5 : (chosen.itemCount ?? quiz.drawCount ?? 0),
        this.rng,
        difficultyChoice ? { level: difficulty } : {},
      );
      if (shuffled) itemOrder = shuffle(itemOrder);
    } else {
      if (shuffled) itemOrder = shuffle(itemOrder);
      if (kind === 'LIVE5') itemOrder = shuffle(itemOrder).slice(0, 5);
      // A Bingo card is dealt from every answer of the quiz, so it plays whole.
      if (!rules.bingo.enabled)
        itemOrder = sampleItems(itemOrder, chosen.itemCount, {
          alreadyRandom: shuffled,
          rng: this.rng,
        });
    }
    if (!itemOrder.length)
      throw new BadRequestException(coded('QUIZ_HAS_NO_ITEMS'));

    const party = rules.party.enabled;
    const hostPlays = !party || rules.party.hostPlays;
    const lang = toLocale(roomSettings.lang ?? quiz.lang);
    const connected = new Set(
      await this.redis.client.smembers(`room:${roomId}:connected`),
    );
    // Two teams that answer together sit as the lobby placed them.
    const seats = teamPlay
      ? await this.teamPlay.seats(
          roomId,
          members.map((m) => m.userId),
          connected,
        )
      : null;
    const players: PlayerState[] = members.map((m, i) => ({
      userId: m.userId,
      name: m.user.name,
      avatarUrl: m.user.avatarUrl,
      // The party referee keeps a seat (host checks, presence) but never scores.
      role: !hostPlays && m.userId === hostUserId ? 'SPECTATOR' : 'PLAYER',
      team: seats
        ? seats.teams[m.userId]
        : rules.team.enabled
          ? i % Math.max(2, Math.ceil(members.length / rules.team.size))
          : null,
      connected: connected.has(m.userId),
      isBot: false,
      joinedAtItem: 0,
      score: 0,
      streak: 0,
      bestStreak: 0,
      lives: rules.minefield.enabled ? rules.minefield.lives : 999,
      eliminated: false,
      lockedOut: false,
      wager: 0,
      correct: 0,
      answered: 0,
    }));
    for (let b = 0; b < (opts.botCount ?? 0); b++) {
      const id = await this.botId();
      players.push({
        userId: id,
        name: t(lang, 'host.name'),
        avatarUrl: null,
        role: 'PLAYER',
        team: null,
        connected: true,
        isBot: true,
        joinedAtItem: 0,
        score: 0,
        streak: 0,
        bestStreak: 0,
        lives: rules.minefield.enabled ? rules.minefield.lives : 999,
        eliminated: false,
        lockedOut: false,
        wager: 0,
        correct: 0,
        answered: 0,
      });
    }
    if (!players.some((p) => p.role === 'PLAYER' && (p.connected || p.isBot)))
      throw new BadRequestException(coded('NO_PLAYERS'));
    const finale =
      party && rules.party.finale.enabled
        ? await this.pickFinaleCandidates(quiz, {
            versionId: version.id,
            doc,
            played: itemOrder,
          })
        : null;

    const match = await this.prisma.match.create({
      data: {
        roomId,
        quizId: quiz.id,
        quizVersion: quiz.publishedVersion,
        modeId: mode.id,
        kind,
        difficulty,
        rules: rules as unknown as Prisma.InputJsonValue,
        itemOrder,
        status: 'RUNNING',
        startedAt: new Date(),
        players: {
          create: players
            .filter((p) => p.role === 'PLAYER')
            .map((p) => ({
              userId: p.userId,
              team: p.team,
              isBot: p.isBot,
            })),
        },
      },
      select: { id: true },
    });

    const now = Date.now();
    const ctx: MatchContext = {
      meta: {
        id: match.id,
        roomId,
        quizId: quiz.id,
        quizVersion: quiz.publishedVersion,
        modeId: mode.id,
        kind,
        lang,
        difficulty,
        hostVoice: roomSettings.hostVoice,
        hostUserId,
        itemCount: itemOrder.length,
        phase: 'LOBBY',
        phaseSeq: 0,
        phaseStartedAt: now,
        phaseEndsAt: now,
        itemIdx: -1,
        roundIdx: 0,
        pausedAt: 0,
      },
      rules,
      // The context is kept in Redis for the whole match and parsed on every
      // event: of a bank it carries the round, not the pool.
      doc: bankRound ? roundDocument(doc, itemOrder) : doc,
      itemOrder,
      finale,
      ...(bankRound && { bank: true }),
    };
    if (bingoSz) for (const p of players) this.dealCard(ctx, p, bingoSz);
    await this.state.create(ctx, players);
    if (seats) await this.teamPlay.begin(match.id, roomId, seats);
    if (bankRound) await this.noteDealt(roomId, quiz.id, itemOrder);
    await this.rooms.setCurrentMatch(roomId, match.id);
    await this.rooms.setStatus(roomId, 'IN_MATCH');
    await this.prisma.mode.update({
      where: { id: mode.id },
      data: { plays: { increment: 1 } },
    });
    for (const p of players)
      if (!p.isBot)
        await this.realtime.setPresence(p.userId, {
          status: 'in_match',
          roomId,
          matchId: match.id,
        });

    // Players paired by Showdown may not have joined the socket room yet: tell them directly too.
    for (const p of players)
      if (!p.isBot)
        this.realtime.toUser(p.userId, 'match:pending', {
          matchId: match.id,
          roomId,
          serverNow: Date.now(),
        });
    for (const p of players) if (p.card && !p.isBot) this.sendCard(ctx, p);
    const opening = seats
      ? this.teamPlay.openingTable(seats, players)
      : this.standings(players, rules);
    await this.emit(ctx, 'match:started', {
      quiz: {
        id: quiz.id,
        title: quiz.title,
        format: quiz.format,
        itemCount: itemOrder.length,
      },
      mode: {
        id: mode.id,
        slug: mode.slug,
        name: localizeMode(mode, lang).name,
      },
      rules,
      difficulty,
      players: opening.standings,
      ...(seats && { teams: opening.teams }),
      itemTimeMs: this.itemTimeMs(rules, itemOrder.length),
      hostUserId,
      finale: !!finale,
    });
    await this.enter(
      ctx,
      0,
      'STARTING',
      opts.startingMs ?? PHASE_MS.STARTING,
      -1,
      0,
    );
    await this.hostSay(ctx, 'start');
    return { matchId: match.id };
  }

  // ─── Phase machine ────────────────────────────────────────────────

  private async enter(
    ctx: MatchContext,
    expectedSeq: number,
    phase: MatchContext['meta']['phase'],
    ms: number,
    itemIdx: number,
    roundIdx: number,
    extra?: Record<string, unknown>,
  ): Promise<number> {
    const startedAt = Date.now();
    const endsAt = startedAt + ms;
    const seq = await this.state.transition(
      ctx.meta.id,
      expectedSeq,
      phase,
      startedAt,
      endsAt,
      itemIdx,
      roundIdx,
    );
    if (seq === 0) return 0;
    ctx.meta = {
      ...ctx.meta,
      phase,
      phaseSeq: seq,
      phaseStartedAt: startedAt,
      phaseEndsAt: endsAt,
      itemIdx,
      roundIdx,
    };
    await this.emit(ctx, 'match:phase', {
      phase,
      phaseSeq: seq,
      startedAt,
      endsAt,
      itemIdx,
      roundIdx,
      itemCount: ctx.meta.itemCount,
      ...extra,
    });
    if (phase !== 'ENDED' && phase !== 'ABORTED')
      await this.schedule(
        ctx.meta.id,
        'advance',
        { matchId: ctx.meta.id, expectedSeq: seq },
        ms,
        `${ctx.meta.id}-${seq}`,
      );
    return seq;
  }

  async advance(matchId: string, expectedSeq: number): Promise<void> {
    const ctx = await this.state.context(matchId);
    if (!ctx || ctx.meta.phaseSeq !== expectedSeq) return;
    const m = ctx.meta;
    if (ctx.rules.aflam.enabled && m.phase !== 'PODIUM' && m.phase !== 'PAUSED')
      return this.aflam.advance(ctx, expectedSeq);
    if (ctx.rules.board && m.phase !== 'PODIUM' && m.phase !== 'PAUSED')
      return this.boards.advance(ctx, expectedSeq);
    switch (m.phase) {
      case 'STARTING':
        return this.enterRoundIntro(ctx, expectedSeq, 0);
      case 'ROUND_INTRO':
        await this.enterQuestion(ctx, expectedSeq);
        return;
      case 'QUESTION':
        return this.enterLocked(ctx, expectedSeq);
      case 'LOCKED':
        return this.enterReveal(ctx, expectedSeq);
      case 'REVEAL': {
        if (this.isFinaleItem(ctx, m.itemIdx))
          return this.enterPodium(ctx, expectedSeq);
        const next = m.itemIdx + 1;
        const table = isTable(ctx.rules);
        if (next >= m.itemCount) {
          if (!this.hasFinale(ctx)) return this.enterPodium(ctx, expectedSeq);
          // The table flow shows the scores of the last item before the vote.
          return table
            ? this.enterLeaderboard(ctx, expectedSeq)
            : this.enterFinaleVote(ctx, expectedSeq);
        }
        if (await this.redis.client.hget(this.state.key(matchId), 'bingoWon'))
          return this.enterPodium(ctx, expectedSeq);
        const alive = this.active(await this.state.players(matchId));
        if (alive.length === 0) return this.enterPodium(ctx, expectedSeq);
        if (table || next % ROUND_SIZE === 0)
          return this.enterLeaderboard(ctx, expectedSeq);
        return this.enterRoundIntro(ctx, expectedSeq, next);
      }
      case 'LEADERBOARD': {
        const next = m.itemIdx + 1;
        if (next < m.itemCount)
          return this.enterRoundIntro(ctx, expectedSeq, next);
        return this.hasFinale(ctx)
          ? this.enterFinaleVote(ctx, expectedSeq)
          : this.enterPodium(ctx, expectedSeq);
      }
      case 'FINALE_VOTE':
        return this.enterFinaleWager(ctx, expectedSeq);
      case 'FINALE_WAGER':
        if (isTable(ctx.rules) && !(await this.state.wagersShown(matchId)))
          return this.enterFinaleWagers(ctx, expectedSeq);
        return this.enterFinaleQuestion(ctx, expectedSeq);
      case 'PODIUM':
        return this.enterEnded(ctx, expectedSeq);
      case 'PAUSED':
        return this.advancePaused(matchId);
      default:
        return;
    }
  }

  private async enterRoundIntro(
    ctx: MatchContext,
    expectedSeq: number,
    itemIdx: number,
  ) {
    const item = this.itemAt(ctx, itemIdx);
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'ROUND_INTRO',
      this.introMs(ctx.doc, item),
      itemIdx,
      Math.floor(itemIdx / ROUND_SIZE),
    );
    if (!seq) return;
    const sanitized = sanitizeDocument({ ...ctx.doc, items: [item] }).items[0];
    const preload = await this.preloadFor(ctx.doc, item);
    const players = await this.state.players(ctx.meta.id);
    for (const p of players)
      if (p.lockedOut || p.wager)
        await this.state.updatePlayer(ctx.meta.id, p.userId, {
          lockedOut: false,
          wager: 0,
        });
    await this.emit(ctx, 'match:item', {
      itemIdx,
      item: sanitized,
      timeLimitMs: this.itemTimeMs(ctx.rules, ctx.meta.itemCount),
      preload,
      pool: ctx.doc.pool,
      buckets: ctx.doc.buckets,
      regions: ctx.doc.regions,
      image: ctx.doc.image,
      mapAssetId: ctx.doc.mapAssetId,
    });
    if (isTeamPlay(ctx.rules))
      await this.teamPlay.openItem(
        ctx,
        players.map((p) => ({ ...p, lockedOut: false })),
      );
  }

  private async enterQuestion(
    ctx: MatchContext,
    expectedSeq: number,
    itemIdx = ctx.meta.itemIdx,
  ): Promise<number> {
    const ms = this.itemTimeMs(ctx.rules, ctx.meta.itemCount);
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'QUESTION',
      ms,
      itemIdx,
      ctx.meta.roundIdx,
    );
    if (!seq) return 0;
    await this.redis.client.hset(
      this.state.key(ctx.meta.id),
      'qStart',
      String(ctx.meta.phaseStartedAt),
      'qSeq',
      String(seq),
    );
    const players = await this.state.players(ctx.meta.id);
    for (const p of players) {
      if (!p.isBot || p.eliminated) continue;
      const delay =
        BOT_MIN_DELAY_MS + Math.floor(Math.random() * Math.min(ms - 700, 6000));
      await this.schedule(
        ctx.meta.id,
        'bot',
        {
          matchId: ctx.meta.id,
          itemIdx: ctx.meta.itemIdx,
          userId: p.userId,
          expectedSeq: seq,
        },
        delay,
        `${ctx.meta.id}-bot-${p.userId}-${ctx.meta.itemIdx}`,
      );
    }
    // A question asked again after a pause may have both answers already.
    if (isTeamPlay(ctx.rules)) await this.teamPlay.closeIfDone(ctx, players);
    return seq;
  }

  private async enterLocked(ctx: MatchContext, expectedSeq: number) {
    const table = isTable(ctx.rules);
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'LOCKED',
      // The table flow waits here for the host to show the answer.
      table ? this.partyMs(ctx, PHASE_MS.LOCKED) : PHASE_MS.LOCKED,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
    );
    if (seq && table) await this.emitAnswers(ctx);
  }

  private async enterReveal(ctx: MatchContext, expectedSeq: number) {
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'REVEAL',
      this.partyMs(ctx, PHASE_MS.REVEAL),
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
    );
    if (!seq) return;
    const idx = ctx.meta.itemIdx;
    const item = this.itemAt(ctx, idx);
    if (isTeamPlay(ctx.rules)) return this.revealTeams(ctx, idx, item);
    const party = ctx.rules.party.enabled;
    const finaleItem = this.isFinaleItem(ctx, idx);
    const consumesPick = party && !finaleItem;
    const [answers, players] = await Promise.all([
      this.state.answers(ctx.meta.id, idx),
      this.state.players(ctx.meta.id),
    ]);
    for (const p of players) {
      if (p.role !== 'PLAYER' || p.eliminated || answers[p.userId]) continue;
      if (p.streak) {
        await this.state.updatePlayer(ctx.meta.id, p.userId, { streak: 0 });
        p.streak = 0;
      }
      // Silence still spends a value, so every pick is used exactly once;
      // keyed by item so a replayed reveal cannot spend it twice.
      if (consumesPick && p.picks?.[idx] === undefined) {
        const picks = { ...p.picks, [idx]: this.silentStake(ctx, p, idx) };
        await this.state.updatePlayer(ctx.meta.id, p.userId, {
          picks,
          wager: 0,
        });
        p.picks = picks;
        p.wager = 0;
      }
      // A bet placed on the finale is lost by sending no answer; taken once,
      // so a replayed reveal cannot take it twice.
      if (party && finaleItem && p.wager > 0 && p.finaleForfeit === undefined) {
        const patch = { score: p.score - p.wager, finaleForfeit: p.wager };
        await this.state.updatePlayer(ctx.meta.id, p.userId, patch);
        Object.assign(p, patch);
      }
    }
    const perPlayer = this.revealRows(ctx, idx, answers, players);
    await this.emit(ctx, 'match:reveal', {
      itemIdx: idx,
      correct: revealFor(item),
      explanation: item.explanation ?? null,
      perPlayer,
    });

    const rows = Object.entries(answers).map(([userId, a]) => ({
      id: a.answerId,
      matchId: ctx.meta.id,
      userId,
      itemIdx: idx,
      payload: a.payload as Prisma.InputJsonValue,
      isCorrect: a.isCorrect,
      latencyMs: a.serverMs,
      points: a.points,
      streakAtTime: a.streakAfter,
    }));
    if (rows.length)
      await this.prisma.answer.createMany({ data: rows, skipDuplicates: true });

    const correctOnes = perPlayer
      .filter((p) => p.isCorrect)
      .sort((a, b) => a.ms - b.ms);
    const byId = new Map(players.map((p) => [p.userId, p]));
    if (!correctOnes.length) await this.hostSay(ctx, 'nobody');
    else {
      const streaker = correctOnes.find((c) => c.streak >= 3);
      const star = byId.get((streaker ?? correctOnes[0]).userId);
      if (streaker && star)
        await this.hostSay(ctx, 'streak', {
          name: star.name,
          streak: streaker.streak,
        });
      else if (star) await this.hostSay(ctx, 'correct', { name: star.name });
    }
  }

  /** REVEAL of a match two teams answer together: each side's one answer. */
  private async revealTeams(ctx: MatchContext, idx: number, item: Item) {
    const players = await this.state.players(ctx.meta.id);
    await this.teamPlay.settle(ctx, idx, players);
    const { perTeam, perPlayer, answers } = await this.teamPlay.revealRows(
      ctx,
      idx,
      players,
    );
    await this.emit(ctx, 'match:reveal', {
      itemIdx: idx,
      correct: revealFor(item),
      explanation: item.explanation ?? null,
      perPlayer,
      perTeam,
    });
    // One row per side, under whoever locked it.
    const rows = Object.values(answers).map((a) => ({
      id: a.answerId,
      matchId: ctx.meta.id,
      userId: a.by,
      itemIdx: idx,
      payload: a.payload as Prisma.InputJsonValue,
      isCorrect: a.isCorrect,
      latencyMs: a.serverMs,
      points: a.points,
      streakAtTime: a.streakAfter,
    }));
    if (rows.length)
      await this.prisma.answer.createMany({ data: rows, skipDuplicates: true });

    const right = perTeam.filter((row) => row.isCorrect);
    if (!right.length) return this.hostSay(ctx, 'nobody');
    if (right.length > 1) return this.hostSay(ctx, 'team_both');
    const { teams } = await this.teamPlay.table(ctx.meta.id, players);
    const side = teams.find((row) => row.team === right[0].team);
    if (side)
      await this.hostSay(ctx, 'team_correct', {
        name: this.teamPlay.nameOf(side, toLocale(ctx.meta.lang)),
      });
  }

  /** The value a player who stays silent on a main item spends. */
  private silentStake(ctx: MatchContext, p: PlayerState, idx: number): number {
    return (
      p.picks?.[idx] ??
      (p.wager ||
        lowestUnused(Object.values(p.picks ?? {}), ctx.meta.itemCount))
    );
  }

  /** `match:reveal.perPlayer` of an item; reads only, so a snapshot can rebuild it. */
  private revealRows(
    ctx: MatchContext,
    idx: number,
    answers: Record<string, StoredAnswer>,
    players: PlayerState[],
  ): RevealRow[] {
    const party = ctx.rules.party.enabled;
    const finaleItem = this.isFinaleItem(ctx, idx);
    const rows: RevealRow[] = [];
    for (const p of players) {
      if (p.role !== 'PLAYER') continue;
      const a = answers[p.userId];
      if (a) {
        rows.push({
          userId: p.userId,
          payload: a.payload,
          isCorrect: a.isCorrect,
          ms: a.serverMs,
          points: a.points,
          streak: a.streakAfter,
          ...(party && { wager: a.wager ?? 0 }),
        });
      } else if (!p.eliminated) {
        // A silent finale row shows the bet, lost with the silence.
        const stake = !party
          ? 0
          : finaleItem
            ? p.wager
            : this.silentStake(ctx, p, idx);
        rows.push({
          userId: p.userId,
          payload: null,
          isCorrect: false,
          ms: 0,
          points: party && finaleItem && p.finaleForfeit ? -p.finaleForfeit : 0,
          streak: 0,
          ...(party && { wager: stake }),
        });
      }
    }
    return rows;
  }

  private async enterLeaderboard(ctx: MatchContext, expectedSeq: number) {
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'LEADERBOARD',
      this.partyMs(ctx, PHASE_MS.LEADERBOARD),
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
    );
    if (!seq) return;
    const players = await this.state.players(ctx.meta.id);
    const { standings, teams } = await this.board(ctx, players);
    await this.emit(ctx, 'match:leaderboard', {
      standings,
      teams: teams ?? null,
      roundIdx: ctx.meta.roundIdx,
    });
    if (isTeamPlay(ctx.rules)) {
      const leader = (teams as TeamRow[]).filter((row) => row.rank === 1);
      // Level teams have no leader to name.
      if (leader.length === 1)
        await this.hostSay(ctx, 'leaderboard', {
          leader: this.teamPlay.nameOf(leader[0], toLocale(ctx.meta.lang)),
        });
    } else if (standings[0])
      await this.hostSay(ctx, 'leaderboard', { leader: standings[0].name });
  }

  // ─── Party finale ─────────────────────────────────────────────────

  private async enterFinaleVote(ctx: MatchContext, expectedSeq: number) {
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'FINALE_VOTE',
      ctx.rules.party.finale.voteSeconds * 1000,
      ctx.meta.itemCount - 1,
      ctx.meta.roundIdx,
    );
    if (!seq) return;
    await this.state.clearFinaleRound(ctx.meta.id);
    const players = await this.state.players(ctx.meta.id);
    for (const p of players)
      if (p.wager)
        await this.state.updatePlayer(ctx.meta.id, p.userId, { wager: 0 });
    await this.emit(ctx, 'match:finale_vote', {
      tally: tallyVotes([]),
      voted: 0,
      total: this.humans(players).length,
    });
  }

  private async enterFinaleWager(ctx: MatchContext, expectedSeq: number) {
    const finale = ctx.finale;
    if (!finale) return this.enterPodium(ctx, expectedSeq);
    const votes = await this.state.votes(ctx.meta.id);
    const tally = tallyVotes(Object.values(votes));
    const difficulty = nearestDifficulty(
      resolveDifficulty(tally),
      Object.keys(finale.candidates) as FinaleDifficulty[],
    );
    const cand = difficulty ? finale.candidates[difficulty] : undefined;
    if (!difficulty || !cand) return this.enterPodium(ctx, expectedSeq);
    const version = await this.prisma.quizVersion.findUnique({
      where: { id: cand.versionId },
      select: { doc: true },
    });
    const doc = version?.doc as unknown as QuizDocument | undefined;
    const item = doc?.items?.[cand.itemIdx];
    if (!doc || !item) return this.enterPodium(ctx, expectedSeq);
    const next: FinaleState = {
      ...finale,
      difficulty,
      tally,
      item,
      doc: { ...doc, items: [item] },
    };
    await this.state.setFinale(ctx.meta.id, next);
    ctx.finale = next;
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'FINALE_WAGER',
      ctx.rules.party.finale.wagerSeconds * 1000,
      ctx.meta.itemCount - 1,
      ctx.meta.roundIdx,
    );
    if (!seq) return;
    await this.emit(ctx, 'match:finale', { difficulty, tally });
  }

  /**
   * Table flow: the bets are in or their time is up. FINALE_WAGER is entered
   * again, this time host-paced, with every bet on the table and closed.
   */
  private async enterFinaleWagers(ctx: MatchContext, expectedSeq: number) {
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'FINALE_WAGER',
      this.partyMs(ctx, ctx.rules.party.finale.wagerSeconds * 1000),
      ctx.meta.itemCount - 1,
      ctx.meta.roundIdx,
    );
    if (!seq) return;
    await this.state.showWagers(ctx.meta.id);
    await this.emitFinaleWagers(ctx);
  }

  private async emitFinaleWagers(ctx: MatchContext) {
    const [players, wagered] = await Promise.all([
      this.state.players(ctx.meta.id),
      this.state.wagered(ctx.meta.id),
    ]);
    await this.emit(
      ctx,
      'match:finale_wagers',
      this.finaleWagers(ctx, players, wagered),
    );
  }

  /** Every ranked player's bet beside their score; a player who placed none plays for 0. */
  private finaleWagers(
    ctx: MatchContext,
    players: PlayerState[],
    wagered: string[],
  ) {
    const placed = new Set(wagered);
    const byId = new Map(players.map((p) => [p.userId, p]));
    return {
      wagered: this.humans(players).filter((p) => placed.has(p.userId)).length,
      total: this.humans(players).length,
      wagers: this.standings(players, ctx.rules).standings.map((s) => ({
        userId: s.userId,
        wager: placed.has(s.userId) ? (byId.get(s.userId)?.wager ?? 0) : 0,
        score: s.score,
      })),
    };
  }

  /** The finale skips ROUND_INTRO so the bets placed in FINALE_WAGER survive. */
  private async enterFinaleQuestion(ctx: MatchContext, expectedSeq: number) {
    const item = ctx.finale?.item;
    const doc = ctx.finale?.doc;
    if (!item || !doc) return this.enterPodium(ctx, expectedSeq);
    const idx = ctx.meta.itemCount;
    const seq = await this.enterQuestion(ctx, expectedSeq, idx);
    if (!seq) return;
    const sanitized = sanitizeDocument({ ...doc, items: [item] }).items[0];
    const preload = await this.preloadFor(doc, item);
    await this.emit(ctx, 'match:item', {
      itemIdx: idx,
      item: sanitized,
      timeLimitMs: this.itemTimeMs(ctx.rules, ctx.meta.itemCount),
      preload,
      pool: doc.pool,
      buckets: doc.buckets,
      regions: doc.regions,
      image: doc.image,
      mapAssetId: doc.mapAssetId,
      finale: true,
      difficulty: ctx.finale?.difficulty ?? null,
    });
  }

  private async enterPodium(ctx: MatchContext, expectedSeq: number) {
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'PODIUM',
      PHASE_MS.PODIUM,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
    );
    if (!seq) return;
    const players = await this.state.players(ctx.meta.id);
    const teamPlay = isTeamPlay(ctx.rules);
    const { standings, teams } = await this.board(ctx, players);
    const answers = teamPlay
      ? []
      : await this.prisma.answer.findMany({
          where: { matchId: ctx.meta.id },
          select: { userId: true, isCorrect: true, latencyMs: true },
        });
    const awards = teamPlay
      ? await this.teamPlay.awards(ctx, players)
      : this.awards(players, answers);
    // A member of a team finishes with what the team made.
    const teamBest = teamPlay
      ? await this.teamPlay.bestStreaks(ctx.meta.id)
      : null;
    const made = new Map(standings.map((s) => [s.userId, s.score]));
    const xpBy = new Map<string, number>();
    for (const p of players)
      if (p.role === 'PLAYER' && !p.isBot)
        xpBy.set(
          p.userId,
          Math.min(
            200,
            Math.max(
              5,
              Math.round((teamPlay ? (made.get(p.userId) ?? 0) : p.score) / 50),
            ),
          ),
        );

    await this.prisma.$transaction([
      ...standings.map((s) =>
        this.prisma.matchPlayer.updateMany({
          where: { matchId: ctx.meta.id, userId: s.userId },
          data: {
            finalScore: s.score,
            finalRank: s.rank,
            bestStreak: teamBest
              ? (teamBest[s.team ?? -1] ?? 0)
              : (players.find((p) => p.userId === s.userId)?.bestStreak ?? 0),
            xpAwarded: xpBy.get(s.userId) ?? 0,
          },
        }),
      ),
      ...[...xpBy.entries()].map(([userId, xp]) =>
        this.prisma.user.update({
          where: { id: userId },
          data: { xp: { increment: xp } },
        }),
      ),
      this.prisma.match.update({
        where: { id: ctx.meta.id },
        data: { status: 'FINISHED', endedAt: new Date() },
      }),
      this.prisma.quiz.update({
        where: { id: ctx.meta.quizId },
        data: {
          plays: { increment: this.scorers(players).length },
          finishes: { increment: this.scorers(players).length },
        },
      }),
    ]);
    await this.countBankRound(ctx, players);
    await this.rooms.setCurrentMatch(ctx.meta.roomId, null);
    await this.rooms.setStatus(ctx.meta.roomId, 'OPEN');
    for (const p of players)
      if (!p.isBot)
        await this.realtime.setPresence(p.userId, {
          status: 'in_room',
          roomId: ctx.meta.roomId,
        });

    await this.emit(ctx, 'match:podium', {
      standings,
      teams: teams ?? null,
      awards,
      xp: Object.fromEntries(xpBy),
      recapPending: this.ai.isAvailable(),
    });
    if (!(await this.evening.finished(ctx, standings)))
      await this.scheduleRematch(ctx);
    if (teamPlay) {
      const first = (teams as TeamRow[]).filter((row) => row.rank === 1);
      if (first.length === 1)
        await this.hostSay(ctx, 'team_podium', {
          winner: this.teamPlay.nameOf(first[0], toLocale(ctx.meta.lang)),
        });
      else await this.hostSay(ctx, 'draw');
    } else {
      if (standings[0])
        await this.hostSay(ctx, 'podium', { winner: standings[0].name });
      if (standings.length > 2)
        await this.hostSay(ctx, 'last_place', {
          name: standings[standings.length - 1].name,
        });
    }
    if (this.ai.isAvailable())
      await this.queues.add(
        QUEUES.RECAP,
        'recap',
        { matchId: ctx.meta.id },
        { jobId: `recap-${ctx.meta.id}` },
      );
    this.runFinishHooks(
      ctx.meta.id,
      standings
        .filter((s) => !s.isBot)
        .map((s) => ({
          userId: s.userId,
          score: s.score,
          rank: s.rank,
          xp: xpBy.get(s.userId) ?? 0,
        })),
    );
  }

  private runFinishHooks(
    matchId: string,
    results: Array<{ userId: string; score: number; rank: number; xp: number }>,
  ) {
    this.afterFinish.forEach(
      (hook) =>
        void hook(matchId, results).catch((err: Error) =>
          this.logger.warn(`finish hook: ${err.message}`),
        ),
    );
  }

  private awards(
    players: PlayerState[],
    answers: Array<{ userId: string; isCorrect: boolean; latencyMs: number }>,
  ) {
    const stats = new Map<
      string,
      { correct: number; total: number; ms: number[] }
    >();
    for (const a of answers) {
      const s = stats.get(a.userId) ?? { correct: 0, total: 0, ms: [] };
      s.total += 1;
      if (a.isCorrect) {
        s.correct += 1;
        s.ms.push(a.latencyMs);
      }
      stats.set(a.userId, s);
    }
    const name = (id: string) =>
      players.find((p) => p.userId === id)?.name ?? '';
    const fastest = [...stats.entries()]
      .filter(([, s]) => s.ms.length >= 2)
      .sort(
        (a, b) =>
          a[1].ms.reduce((x, y) => x + y, 0) / a[1].ms.length -
          b[1].ms.reduce((x, y) => x + y, 0) / b[1].ms.length,
      )[0];
    const sharp = [...stats.entries()]
      .filter(([, s]) => s.total >= 3)
      .sort((a, b) => b[1].correct / b[1].total - a[1].correct / a[1].total)[0];
    const streak = [...players]
      .filter((p) => p.bestStreak >= 3)
      .sort((a, b) => b.bestStreak - a.bestStreak)[0];
    const out: Array<{
      key: string;
      userId: string;
      name: string;
      value: number;
    }> = [];
    if (fastest)
      out.push({
        key: 'fastest_thumb',
        userId: fastest[0],
        name: name(fastest[0]),
        value: Math.round(
          fastest[1].ms.reduce((x, y) => x + y, 0) / fastest[1].ms.length,
        ),
      });
    if (sharp)
      out.push({
        key: 'sharpshooter',
        userId: sharp[0],
        name: name(sharp[0]),
        value: Math.round((100 * sharp[1].correct) / sharp[1].total),
      });
    if (streak)
      out.push({
        key: 'on_fire',
        userId: streak.userId,
        name: streak.name,
        value: streak.bestStreak,
      });
    return out;
  }

  private async enterEnded(ctx: MatchContext, expectedSeq: number) {
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'ENDED',
      0,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
    );
    if (!seq) return;
    const keys = await this.redis.client.keys(`match:${ctx.meta.id}*`);
    for (const k of keys) await this.redis.client.expire(k, 600);
  }

  /** Hooks run after a match finishes (gamification: streaks, leagues, badges). */
  private readonly afterFinish: Array<
    (
      matchId: string,
      results: Array<{
        userId: string;
        score: number;
        rank: number;
        xp: number;
      }>,
    ) => Promise<void>
  > = [];
  onFinish(
    hook: (
      matchId: string,
      results: Array<{
        userId: string;
        score: number;
        rank: number;
        xp: number;
      }>,
    ) => Promise<void>,
  ) {
    this.afterFinish.push(hook);
  }

  // ─── Player actions ───────────────────────────────────────────────

  async answer(
    matchId: string,
    userId: string,
    dto: AnswerDto,
    rttMs = 0,
  ): Promise<AnswerResult> {
    const ctx = await this.state.context(matchId);
    if (!ctx) throw new NotFoundException(coded('MATCH_NOT_FOUND'));
    const m = ctx.meta;
    const qSeq = Number(
      await this.redis.client.hget(this.state.key(matchId), 'qSeq'),
    );
    const qStart = Number(
      await this.redis.client.hget(this.state.key(matchId), 'qStart'),
    );
    if (
      !(m.phase === 'QUESTION' || m.phase === 'LOCKED') ||
      dto.itemIdx !== m.itemIdx ||
      dto.seq !== qSeq
    )
      return { status: 'wrong_phase' };
    const player = await this.state.player(matchId, userId);
    if (!player || player.role !== 'PLAYER' || player.eliminated)
      return { status: 'not_player' };
    if (player.lockedOut) return { status: 'locked' };
    if (ctx.rules.buzzer.enabled) {
      const winner = await this.state.buzzWinner(matchId, m.itemIdx);
      if (winner !== userId) return { status: 'locked' };
    }
    const itemTimeMs = this.itemTimeMs(ctx.rules, m.itemCount);
    const serverMs = Math.max(
      0,
      Date.now() - qStart - Math.min(rttMs / 2, 150),
    );
    if (serverMs > itemTimeMs + PHASE_MS.LOCKED) return { status: 'late' };
    if (isTeamPlay(ctx.rules))
      return this.teamPlay.answer(
        ctx,
        player,
        {
          itemIdx: dto.itemIdx,
          answerId: dto.answerId,
          payload: dto.payload,
        },
        serverMs,
      );

    const party = ctx.rules.party.enabled;
    const table = isTable(ctx.rules);
    const finaleItem = this.isFinaleItem(ctx, m.itemIdx);
    // The table flow holds LOCKED with every answer on screen: only an answer
    // that was already on its way when the phase began still gets in.
    if (
      table &&
      m.phase === 'LOCKED' &&
      Date.now() - m.phaseStartedAt > PHASE_MS.LOCKED
    )
      return { status: 'late' };
    const sentPick = party && !finaleItem && dto.wager !== undefined;
    // What a party ack adds; `remaining` counts this item's value as spent.
    const extras = (
      spent: number,
      picks: Record<string, number> | undefined,
      peers?: PeerAnswer[],
    ) => ({
      ...(party &&
        (table || sentPick) && {
          wager: spent,
          ...(!finaleItem && {
            remaining: remainingPicks(
              Object.values(picks ?? {}),
              0,
              m.itemCount,
            ),
          }),
        }),
      ...(peers && { peers }),
    });
    let stake = 0;
    if (sentPick) {
      // A retry of the same answer carries the value this item already spent.
      const used = Object.entries(player.picks ?? {})
        .filter(([i]) => Number(i) !== m.itemIdx)
        .map(([, v]) => v);
      const value = dto.wager as number;
      const invalid =
        !Number.isInteger(value) ||
        value < 1 ||
        value > m.itemCount ||
        (ctx.rules.party.uniquePicks && used.includes(value));
      // An answer already stored makes this a dup below, whatever it carries.
      if (invalid && !(await this.state.answerRaw(matchId, m.itemIdx, userId)))
        return {
          status: 'bad_wager',
          remaining: remainingPicks(used, 0, m.itemCount),
        };
      stake = value;
    } else if (party) {
      // The pick placed for this item, or the lowest value left when the
      // player answered without choosing; the finale bet is never implied.
      stake =
        player.wager ||
        player.picks?.[m.itemIdx] ||
        (finaleItem
          ? 0
          : lowestUnused(Object.values(player.picks ?? {}), m.itemCount));
    }
    const item = this.itemAt(ctx, m.itemIdx);
    const check = checkAnswer(
      this.docAt(ctx, m.itemIdx),
      item,
      dto.payload,
      ctx.rules.tolerance,
    );
    let beaten = false;
    if (m.kind === 'SHOWDOWN' && check.isCorrect) {
      const won = await this.redis.client.set(
        this.state.key(matchId, `won:${m.itemIdx}`),
        userId,
        'EX',
        6 * 3600,
        'NX',
      );
      beaten = !won;
    }
    const scored = scoreItem(
      {
        isCorrect: check.isCorrect,
        closeness: check.closeness,
        latencyMs: serverMs,
        timeLimitMs: itemTimeMs,
        difficulty: itemDifficulty(item, 'MEDIUM'),
        streak: player.streak,
        wager: party ? stake : player.wager,
        finale: finaleItem,
      },
      ctx.rules,
    );
    let points = beaten ? 0 : scored.points;
    let bingo: { marked: string[]; lines: number; newLines: number } | null =
      null;
    if (check.isCorrect && player.card && item.poolOptionId) {
      const marked = new Set(player.marked ?? []);
      if (player.card.includes(item.poolOptionId)) {
        marked.add(item.poolOptionId);
        const size = Math.round(Math.sqrt(player.card.length));
        const lines = countLines({ size, cells: player.card }, marked);
        const newLines = Math.max(0, lines - (player.bingoLines ?? 0));
        points += newLines * lineBonus(size, ctx.rules.scoring.basePoints);
        bingo = { marked: [...marked], lines, newLines };
      }
    }
    const stored: StoredAnswer = {
      answerId: dto.answerId,
      payload: dto.payload,
      serverMs,
      isCorrect: check.isCorrect,
      closeness: check.closeness,
      points,
      streakAfter: scored.streakAfter,
      ...(party && { wager: stake }),
    };
    const put = await this.state.putAnswer(matchId, m.itemIdx, userId, stored);
    if (!put.stored)
      return {
        status: 'dup',
        serverMs: put.existing.serverMs,
        ...extras(
          put.existing.wager ?? 0,
          player.picks,
          table ? await this.peersFor(ctx, userId) : undefined,
        ),
      };

    const patch: Partial<PlayerState> = {
      score: player.score + points,
      streak: scored.streakAfter,
      bestStreak: Math.max(player.bestStreak, scored.streakAfter),
      answered: player.answered + 1,
      correct: player.correct + (check.isCorrect ? 1 : 0),
    };
    if (bingo) {
      patch.marked = bingo.marked;
      patch.bingoLines = bingo.lines;
    }
    if (party && !finaleItem) {
      patch.picks = { ...player.picks, [m.itemIdx]: stake };
      patch.wager = 0;
    }
    let buzzReleased = false;
    if (!check.isCorrect) {
      if (ctx.rules.minefield.enabled) {
        patch.lives = player.lives - 1;
        if (patch.lives <= 0) patch.eliminated = true;
      }
      if (ctx.rules.suddenDeath) patch.eliminated = true;
      if (ctx.rules.buzzer.enabled && ctx.rules.buzzer.lockoutAfterWrong) {
        patch.lockedOut = true;
        buzzReleased = true;
      }
    }
    await this.state.updatePlayer(matchId, userId, patch);
    if (patch.eliminated)
      await this.emit(ctx, 'match:player_eliminated', {
        userId,
        itemIdx: m.itemIdx,
      });
    if (buzzReleased) {
      await this.state.releaseBuzz(matchId, m.itemIdx);
      await this.emit(ctx, 'match:buzz_released', {
        itemIdx: m.itemIdx,
        lockedOutUserId: userId,
      });
    }
    if (bingo?.newLines) {
      await this.emit(ctx, 'match:bingo', {
        userId,
        itemIdx: m.itemIdx,
        lines: bingo.lines,
        marked: bingo.marked.length,
      });
      // First full line ends the match after this item's reveal.
      await this.redis.client.hset(this.state.key(matchId), 'bingoWon', userId);
    }

    const players = await this.state.players(matchId);
    const alive = this.active(players);
    const answers = await this.state.answers(matchId, m.itemIdx);
    const answered = alive.filter((p) => answers[p.userId]).length;
    await this.emit(ctx, 'match:answer_count', {
      itemIdx: m.itemIdx,
      answered,
      total: alive.length,
      ...(table && { userId }),
    });
    const feed = table && alive.length <= PEER_FEED_MAX_PLAYERS;
    if (feed)
      await this.emitTo(
        ctx,
        this.feedAudience(ctx, players, answers, userId),
        'match:peer_answer',
        { itemIdx: m.itemIdx, userId, payload: dto.payload, wager: stake },
      );
    // An answer that made the grace period joins the list everyone holds.
    if (table && m.phase === 'LOCKED') await this.emitAnswers(ctx);

    const everyoneDone = alive.every((p) => answers[p.userId] || p.lockedOut);
    const showdownDone = m.kind === 'SHOWDOWN' && check.isCorrect && !beaten;
    const buzzerDone = ctx.rules.buzzer.enabled && check.isCorrect;
    if (
      m.phase === 'QUESTION' &&
      (everyoneDone || showdownDone || buzzerDone)
    ) {
      await this.enterLocked(ctx, m.phaseSeq);
    }
    return {
      status: beaten ? 'beaten' : 'accepted',
      serverMs,
      ...extras(
        stake,
        patch.picks ?? player.picks,
        feed ? this.peerRows(answers, userId) : undefined,
      ),
    };
  }

  /**
   * Table flow: who learns of an answer before answers close. Players who
   * have sent their own, and a host who referees without playing.
   */
  private feedAudience(
    ctx: MatchContext,
    players: PlayerState[],
    answers: Record<string, StoredAnswer>,
    exceptUserId: string,
  ): string[] {
    return players
      .filter(
        (p) =>
          !p.isBot &&
          p.userId !== exceptUserId &&
          (answers[p.userId] ||
            (p.role !== 'PLAYER' && p.userId === ctx.meta.hostUserId)),
      )
      .map((p) => p.userId);
  }

  /** The answers a player who has sent their own may already see. */
  private async peersFor(
    ctx: MatchContext,
    userId: string,
  ): Promise<PeerAnswer[] | undefined> {
    const [players, answers] = await Promise.all([
      this.state.players(ctx.meta.id),
      this.state.answers(ctx.meta.id, ctx.meta.itemIdx),
    ]);
    return this.active(players).length <= PEER_FEED_MAX_PLAYERS
      ? this.peerRows(answers, userId)
      : undefined;
  }

  /**
   * A player's app went to the background, or came back after `awayMs` there.
   * Leaving while a question is open and unanswered is how an answer gets
   * looked up: a scored match takes that question away from the player, a
   * party only tells the table and leaves the verdict to the host.
   */
  async focus(
    matchId: string,
    userId: string,
    dto: { focused: boolean; awayMs?: number },
  ): Promise<FocusResult> {
    const ctx = await this.state.context(matchId);
    if (!ctx) throw new NotFoundException(coded('MATCH_NOT_FOUND'));
    const m = ctx.meta;
    const party = ctx.rules.party.enabled;
    const result = (leftApp: boolean): FocusResult => ({
      leftApp,
      forfeited: leftApp && !party,
    });
    if (m.itemIdx < 0) return result(false);
    const player = await this.state.player(matchId, userId);
    if (!player || player.role !== 'PLAYER' || player.eliminated)
      return result(false);
    const noted = async () =>
      (await this.state.leftApp(matchId, m.itemIdx)).includes(userId);
    if (m.phase !== 'QUESTION') return result(await noted());

    const awayMs = Math.max(0, dto.awayMs ?? 0);
    // Coming back says nothing new unless the app was away, and a player who
    // left before the question opened has not seen it.
    if (dto.focused && !awayMs) return result(await noted());
    const qStart = Number(
      await this.redis.client.hget(this.state.key(matchId), 'qStart'),
    );
    if (dto.focused && Date.now() - awayMs < qStart)
      return result(await noted());
    const teamPlay = isTeamPlay(ctx.rules);
    // Nothing is left to protect once the answer is in: the player's own, or
    // their team's.
    if (
      teamPlay
        ? await this.teamPlay.hasAnswered(ctx, player)
        : await this.state.answerRaw(matchId, m.itemIdx, userId)
    )
      return result(await noted());
    if (!(await this.state.markLeftApp(matchId, m.itemIdx, userId)))
      return result(true);

    if (!party) {
      await this.state.updatePlayer(matchId, userId, { lockedOut: true });
      if (
        ctx.rules.buzzer.enabled &&
        (await this.state.buzzWinner(matchId, m.itemIdx)) === userId
      ) {
        await this.state.releaseBuzz(matchId, m.itemIdx);
        await this.emit(ctx, 'match:buzz_released', {
          itemIdx: m.itemIdx,
          lockedOutUserId: userId,
        });
      }
    }
    await this.emit(ctx, 'match:left_app', {
      itemIdx: m.itemIdx,
      userId,
      forfeited: !party,
    });
    if (teamPlay) {
      // Their proposal no longer counts, and a captain cannot lock from outside.
      await this.teamPlay.forget(ctx, userId);
      await this.teamPlay.handover(ctx, userId);
      await this.teamPlay.closeIfDone(ctx);
      return result(true);
    }
    if (!party) {
      const [players, answers] = await Promise.all([
        this.state.players(matchId),
        this.state.answers(matchId, m.itemIdx),
      ]);
      // Nobody is left who may still answer: do not wait out the clock.
      if (this.active(players).every((p) => answers[p.userId] || p.lockedOut))
        await this.enterLocked(ctx, m.phaseSeq);
    }
    return result(true);
  }

  async buzz(
    matchId: string,
    userId: string,
    itemIdx: number,
  ): Promise<{ status: 'won' | 'lost' | 'wrong_phase' | 'locked' }> {
    const ctx = await this.state.context(matchId);
    if (
      !ctx ||
      ctx.meta.phase !== 'QUESTION' ||
      ctx.meta.itemIdx !== itemIdx ||
      !ctx.rules.buzzer.enabled
    )
      return { status: 'wrong_phase' };
    const player = await this.state.player(matchId, userId);
    if (
      !player ||
      player.role !== 'PLAYER' ||
      player.eliminated ||
      player.lockedOut
    )
      return { status: 'locked' };
    const winner = await this.state.claimBuzz(matchId, itemIdx, userId);
    if (winner === userId)
      await this.emit(ctx, 'match:buzz_winner', {
        itemIdx,
        userId,
        serverMs: Date.now() - ctx.meta.phaseStartedAt,
      });
    return { status: winner === userId ? 'won' : 'lost' };
  }

  async wager(
    matchId: string,
    userId: string,
    itemIdx: number,
    points: number,
  ): Promise<{ ok: boolean; wager?: number; remaining?: number[] }> {
    const ctx = await this.state.context(matchId);
    if (ctx?.rules.party.enabled)
      return this.partyWager(ctx, userId, itemIdx, points);
    if (
      !ctx ||
      !ctx.rules.wager.enabled ||
      ctx.meta.itemIdx !== itemIdx ||
      !['ROUND_INTRO', 'QUESTION'].includes(ctx.meta.phase)
    )
      return { ok: false };
    const player = await this.state.player(matchId, userId);
    if (!player || player.role !== 'PLAYER') return { ok: false };
    const answers = await this.state.answers(matchId, itemIdx);
    if (answers[userId]) return { ok: false };
    const wager = clampWager(points, ctx.rules.wager, player.score);
    await this.state.updatePlayer(matchId, userId, { wager });
    return { ok: true, wager };
  }

  /**
   * Party: during QUESTION the bet is a confidence value 1..N (each spent once
   * when `uniquePicks`), which the table flow lets a player change after
   * answering; during FINALE_WAGER it is one of the mode's finale bets.
   */
  private async partyWager(
    ctx: MatchContext,
    userId: string,
    itemIdx: number,
    points: number,
  ): Promise<{ ok: boolean; wager?: number; remaining?: number[] }> {
    const m = ctx.meta;
    const player = await this.state.player(m.id, userId);
    if (!player || player.role !== 'PLAYER' || !Number.isInteger(points))
      return { ok: false };
    if (m.phase === 'FINALE_WAGER') {
      if (itemIdx !== m.itemIdx && itemIdx !== m.itemCount)
        return { ok: false };
      if (!ctx.rules.party.finale.bets.includes(points)) return { ok: false };
      const table = isTable(ctx.rules);
      // Once the bets are on the table nobody changes theirs.
      if (table && (await this.state.wagersShown(m.id))) return { ok: false };
      await this.state.updatePlayer(m.id, userId, { wager: points });
      const count = await this.state.markWagered(m.id, userId);
      const total = this.humans(await this.state.players(m.id)).length;
      if (!table) {
        if (count >= total) await this.enterFinaleQuestion(ctx, m.phaseSeq);
        return { ok: true, wager: points };
      }
      await this.emit(ctx, 'match:finale_wagers', {
        wagered: count,
        total,
        userId,
      });
      if (count >= total) await this.enterFinaleWagers(ctx, m.phaseSeq);
      // A bet that slipped in while the table was going out is added to it.
      else if (await this.state.wagersShown(m.id))
        await this.emitFinaleWagers(ctx);
      return { ok: true, wager: points };
    }
    if (
      m.phase !== 'QUESTION' ||
      itemIdx !== m.itemIdx ||
      itemIdx >= m.itemCount
    )
      return { ok: false };
    if (points < 1 || points > m.itemCount) return { ok: false };
    const raw = await this.state.answerRaw(m.id, itemIdx, userId);
    if (raw)
      return isTable(ctx.rules)
        ? this.restake(ctx, player, itemIdx, points, raw)
        : { ok: false };
    const used = Object.values(player.picks ?? {});
    if (ctx.rules.party.uniquePicks && used.includes(points))
      return { ok: false };
    await this.state.updatePlayer(m.id, userId, { wager: points });
    return {
      ok: true,
      wager: points,
      remaining: remainingPicks(used, points, m.itemCount),
    };
  }

  /**
   * Table flow: a player who has answered may move the answer to another
   * unspent value while the question is open. The verdict stays and the
   * points follow the new value; the stored answer is swapped by
   * compare-and-set, so a change racing another one never applies twice.
   */
  private async restake(
    ctx: MatchContext,
    player: PlayerState,
    itemIdx: number,
    points: number,
    raw: string,
  ): Promise<{ ok: boolean; wager?: number; remaining?: number[] }> {
    const m = ctx.meta;
    const userId = player.userId;
    const used = Object.entries(player.picks ?? {})
      .filter(([i]) => Number(i) !== itemIdx)
      .map(([, v]) => v);
    if (ctx.rules.party.uniquePicks && used.includes(points))
      return { ok: false };
    const remaining = remainingPicks(used, points, m.itemCount);
    let current: string | null = raw;
    for (let attempt = 0; current && attempt < 2; attempt++) {
      const a = JSON.parse(current) as StoredAnswer;
      if (a.wager === points) return { ok: true, wager: points, remaining };
      const next: StoredAnswer = {
        ...a,
        wager: points,
        points: partyPoints(a.isCorrect, points),
      };
      const won = await this.state.casAnswer(
        m.id,
        itemIdx,
        userId,
        current,
        JSON.stringify(next),
      );
      if (!won) {
        current = await this.state.answerRaw(m.id, itemIdx, userId);
        continue;
      }
      // Read again rather than reuse `player`: on a retry, the change that
      // won the first swap has already moved the score.
      const fresh = (await this.state.player(m.id, userId)) ?? player;
      await this.state.savePlayer(m.id, {
        ...fresh,
        picks: { ...fresh.picks, [itemIdx]: points },
        score: fresh.score + next.points - a.points,
      });
      const [players, answers, meta] = await Promise.all([
        this.state.players(m.id),
        this.state.answers(m.id, itemIdx),
        this.state.meta(m.id),
      ]);
      if (this.active(players).length <= PEER_FEED_MAX_PLAYERS)
        await this.emitTo(
          ctx,
          this.feedAudience(ctx, players, answers, userId),
          'match:peer_answer',
          { itemIdx, userId, payload: a.payload, wager: points },
        );
      // Answers closed while the value moved: the list everyone holds is sent again.
      if (meta?.phase === 'LOCKED' && meta.itemIdx === itemIdx)
        await this.emitAnswers(ctx);
      return { ok: true, wager: points, remaining };
    }
    return { ok: false };
  }

  async vote(
    matchId: string,
    userId: string,
    difficulty: FinaleDifficulty,
  ): Promise<{ ok: boolean }> {
    const ctx = await this.state.context(matchId);
    if (!ctx || !ctx.rules.party.enabled || ctx.meta.phase !== 'FINALE_VOTE')
      return { ok: false };
    const player = await this.state.player(matchId, userId);
    if (!player || player.role !== 'PLAYER') return { ok: false };
    const { tally, voted } = await this.state.vote(matchId, userId, difficulty);
    const total = this.humans(await this.state.players(matchId)).length;
    await this.emit(ctx, 'match:finale_vote', {
      tally,
      voted,
      total,
      ...(isTable(ctx.rules) && { userId, difficulty }),
    });
    if (voted >= total) await this.enterFinaleWager(ctx, ctx.meta.phaseSeq);
    return { ok: true };
  }

  private assertPartyHost(ctx: MatchContext, userId: string) {
    if (!ctx.rules.party.enabled)
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, { details: ['not a party match'] }),
      );
    if (ctx.meta.hostUserId !== userId)
      throw new ForbiddenException(coded('NOT_HOST'));
  }

  private static readonly NEXTABLE: Phase[] = [
    'QUESTION',
    'REVEAL',
    'LEADERBOARD',
    'FINALE_VOTE',
    'FINALE_WAGER',
  ];

  /**
   * Host: close the answers or move on; the pending timer job turns stale.
   * With `expectedSeq`, a tap meant for a phase that is already over does
   * nothing, so a repeated tap cannot skip the next step.
   */
  async next(
    matchId: string,
    userId: string,
    expectedSeq?: number,
  ): Promise<{ phase: Phase }> {
    const ctx = await this.state.context(matchId);
    if (!ctx) throw new NotFoundException(coded('MATCH_NOT_FOUND'));
    this.assertPartyHost(ctx, userId);
    if (expectedSeq !== undefined && expectedSeq !== ctx.meta.phaseSeq)
      return { phase: ctx.meta.phase };
    const nextable =
      MatchEngine.NEXTABLE.includes(ctx.meta.phase) ||
      (ctx.meta.phase === 'LOCKED' && isTable(ctx.rules));
    if (!nextable)
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, { details: ['wrong phase'] }),
      );
    await this.advance(matchId, ctx.meta.phaseSeq);
    const meta = await this.state.meta(matchId);
    return { phase: meta?.phase ?? ctx.meta.phase };
  }

  /** Host flips a verdict during REVEAL; the stored answer is swapped by compare-and-set. */
  async override(
    matchId: string,
    hostId: string,
    dto: { itemIdx: number; userId: string; isCorrect: boolean },
  ): Promise<{ points: number; score: number }> {
    const ctx = await this.state.context(matchId);
    if (!ctx) throw new NotFoundException(coded('MATCH_NOT_FOUND'));
    this.assertPartyHost(ctx, hostId);
    const bad = (why: string) =>
      new BadRequestException(
        coded('BAD_REQUEST', undefined, { details: [why] }),
      );
    if (ctx.meta.phase !== 'REVEAL' || dto.itemIdx !== ctx.meta.itemIdx)
      throw bad('wrong phase');
    // A host who plays at the table judges every row, their own included.
    if (dto.userId === hostId && !isTable(ctx.rules))
      throw bad('cannot override your own answer');
    const raw = await this.state.answerRaw(matchId, dto.itemIdx, dto.userId);
    const player = await this.state.player(matchId, dto.userId);
    if (!raw || !player) throw bad('no such answer');
    const a = JSON.parse(raw) as StoredAnswer;
    if (a.isCorrect === dto.isCorrect)
      return { points: a.points, score: player.score };
    const points = partyPoints(
      dto.isCorrect,
      a.wager ?? 0,
      this.isFinaleItem(ctx, dto.itemIdx),
    );
    const next: StoredAnswer = {
      ...a,
      isCorrect: dto.isCorrect,
      closeness: dto.isCorrect ? 1 : 0,
      points,
      overriddenBy: hostId,
    };
    const won = await this.state.casAnswer(
      matchId,
      dto.itemIdx,
      dto.userId,
      raw,
      JSON.stringify(next),
    );
    if (!won) {
      const current = JSON.parse(
        (await this.state.answerRaw(matchId, dto.itemIdx, dto.userId)) ?? raw,
      ) as StoredAnswer;
      const p = await this.state.player(matchId, dto.userId);
      return { points: current.points, score: p?.score ?? player.score };
    }
    const updated = await this.state.updatePlayer(matchId, dto.userId, {
      score: player.score + (points - a.points),
      correct: Math.max(0, player.correct + (dto.isCorrect ? 1 : -1)),
    });
    const score = updated?.score ?? player.score + (points - a.points);
    await this.prisma.answer.upsert({
      where: { id: a.answerId },
      create: {
        id: a.answerId,
        matchId,
        userId: dto.userId,
        itemIdx: dto.itemIdx,
        payload: a.payload as Prisma.InputJsonValue,
        isCorrect: dto.isCorrect,
        latencyMs: a.serverMs,
        points,
        streakAtTime: a.streakAfter,
      },
      update: { isCorrect: dto.isCorrect, points },
    });
    await this.emit(ctx, 'match:answer_corrected', {
      itemIdx: dto.itemIdx,
      userId: dto.userId,
      isCorrect: dto.isCorrect,
      points,
      score,
      byUserId: hostId,
    });
    return { points, score };
  }

  async mediaReady(
    matchId: string,
    userId: string,
    itemIdx: number,
  ): Promise<void> {
    const ctx = await this.state.context(matchId);
    if (
      !ctx ||
      ctx.meta.phase !== 'ROUND_INTRO' ||
      ctx.meta.itemIdx !== itemIdx
    )
      return;
    const ready = await this.state.markReady(matchId, itemIdx, userId);
    const alive = this.active(await this.state.players(matchId)).filter(
      (p) => !p.isBot,
    );
    if (ready >= alive.length) await this.enterQuestion(ctx, ctx.meta.phaseSeq);
  }

  async snapshot(matchId: string, userId?: string) {
    const ctx = await this.state.context(matchId);
    if (!ctx) throw new NotFoundException(coded('MATCH_NOT_FOUND'));
    if (ctx.rules.aflam.enabled) return this.aflam.snapshot(ctx, userId);
    if (ctx.rules.board) return this.boards.snapshot(ctx, userId);
    const m = ctx.meta;
    const players = await this.state.players(matchId);
    const teamPlay = isTeamPlay(ctx.rules);
    const { standings, teams } = await this.board(ctx, players);
    const inItem =
      ['ROUND_INTRO', 'QUESTION', 'LOCKED', 'REVEAL'].includes(m.phase) &&
      m.itemIdx >= 0;
    const item = inItem ? this.itemAt(ctx, m.itemIdx) : null;
    const doc = inItem ? this.docAt(ctx, m.itemIdx) : ctx.doc;
    const answers = inItem ? await this.state.answers(matchId, m.itemIdx) : {};
    const qSeq = Number(
      await this.redis.client.hget(this.state.key(matchId), 'qSeq'),
    );
    const me = userId ? players.find((p) => p.userId === userId) : null;
    const buzzWinner =
      ctx.rules.buzzer.enabled && m.phase === 'QUESTION' && m.itemIdx >= 0
        ? await this.state.buzzWinner(matchId, m.itemIdx)
        : null;
    const inFinale =
      !!ctx.finale &&
      (m.phase === 'FINALE_VOTE' ||
        m.phase === 'FINALE_WAGER' ||
        this.isFinaleItem(ctx, m.itemIdx));
    const votes = inFinale ? await this.state.votes(matchId) : {};
    const table = isTable(ctx.rules);
    return {
      matchId,
      phase: m.phase,
      phaseSeq: m.phaseSeq,
      questionSeq: qSeq,
      startedAt: m.phaseStartedAt,
      endsAt: m.phaseEndsAt,
      itemIdx: m.itemIdx,
      roundIdx: m.roundIdx,
      itemCount: m.itemCount,
      hostUserId: m.hostUserId,
      kind: m.kind,
      quizId: m.quizId,
      modeId: m.modeId,
      difficulty: m.difficulty,
      rules: ctx.rules,
      itemTimeMs: this.itemTimeMs(ctx.rules, m.itemCount),
      item: item ? sanitizeDocument({ ...doc, items: [item] }).items[0] : null,
      reveal: item && m.phase === 'REVEAL' ? revealFor(item) : null,
      myAnswer: this.ownAnswer(ctx, userId ? answers[userId] : undefined),
      answered: Object.keys(answers).length,
      ...(table &&
        (await this.tableSnapshot(ctx, players, answers, inItem, me))),
      ...(teamPlay && (await this.teamPlay.snapshot(ctx, players, me, inItem))),
      picksUsed: Object.values(me?.picks ?? {}),
      myWager: me?.wager ?? 0,
      myLockedOut: me?.lockedOut ?? false,
      leftApp: inItem ? await this.state.leftApp(matchId, m.itemIdx) : [],
      buzzWinner,
      myVote: userId ? (votes[userId] ?? null) : null,
      finale: inFinale
        ? {
            tally: ctx.finale?.tally ?? tallyVotes(Object.values(votes)),
            voted: Object.keys(votes).length,
            total: this.humans(players).length,
            difficulty: ctx.finale?.difficulty ?? null,
            ...(table && (await this.finaleSnapshot(ctx, players, votes))),
          }
        : null,
      standings,
      teams: teams ?? null,
      players: players.map((p) => ({
        userId: p.userId,
        name: p.name,
        avatarUrl: p.avatarUrl,
        role: p.role,
        connected: p.connected,
        eliminated: p.eliminated,
        lives: ctx.rules.minefield.enabled ? p.lives : null,
        team: p.team,
        isBot: p.isBot,
      })),
      pool: doc.pool ?? null,
      bingo: me?.card
        ? {
            size: Math.round(Math.sqrt(me.card.length)),
            cells: me.card,
            marked: me.marked ?? [],
            lines: me.bingoLines ?? 0,
          }
        : null,
      buckets: doc.buckets ?? null,
      regions: doc.regions ?? null,
      image: doc.image ?? null,
      mapAssetId: doc.mapAssetId ?? null,
      seq: Number(await this.redis.client.get(this.state.key(matchId, 'seq'))),
      serverNow: Date.now(),
    };
  }

  /**
   * A player's own stored answer. In the table flow the verdict is the host's
   * to show, so it is left out until REVEAL.
   */
  private ownAnswer(ctx: MatchContext, mine?: StoredAnswer) {
    if (!mine) return null;
    if (!isTable(ctx.rules) || ctx.meta.phase === 'REVEAL') return mine;
    return {
      answerId: mine.answerId,
      payload: mine.payload,
      serverMs: mine.serverMs,
      wager: mine.wager,
    };
  }

  /** What the table flow needs to draw any of its screens again after a reconnect. */
  private async tableSnapshot(
    ctx: MatchContext,
    players: PlayerState[],
    answers: Record<string, StoredAnswer>,
    inItem: boolean,
    me: PlayerState | null | undefined,
  ) {
    const m = ctx.meta;
    const referee = !!me && me.role !== 'PLAYER' && me.userId === m.hostUserId;
    // The same rule as the live feed: answers reach a player who has sent
    // their own (or a refereeing host), and everyone once answers are closed.
    const seesAnswers =
      inItem &&
      (m.phase === 'LOCKED' ||
        m.phase === 'REVEAL' ||
        (m.phase === 'QUESTION' &&
          ((!!me && !!answers[me.userId]) || referee) &&
          this.active(players).length <= PEER_FEED_MAX_PLAYERS));
    const shown =
      ['REVEAL', 'LEADERBOARD', 'PODIUM', 'ENDED'].includes(m.phase) &&
      m.itemIdx >= 0;
    const shownAnswers = !shown
      ? {}
      : inItem
        ? answers
        : await this.state.answers(m.id, m.itemIdx);
    const shownItem = shown ? this.itemAt(ctx, m.itemIdx) : null;
    return {
      answeredIds: inItem ? Object.keys(answers) : [],
      // The same number as `match:answer_count.total`: a player who has left
      // is not waited for.
      total: this.active(players).length,
      peerAnswers: seesAnswers ? this.peerRows(answers) : [],
      lastReveal: shownItem
        ? {
            itemIdx: m.itemIdx,
            correct: revealFor(shownItem),
            explanation: shownItem.explanation ?? null,
            perPlayer: this.revealRows(ctx, m.itemIdx, shownAnswers, players),
          }
        : null,
      myPicks: me ? await this.pickHistory(ctx, me) : [],
    };
  }

  /**
   * Every value a player has spent and how it went: `isCorrect` is null for a
   * value spent in silence and for the item whose answer is not shown yet.
   * Read from the stored answers, so a host's correction is already in it.
   */
  private async pickHistory(ctx: MatchContext, me: PlayerState) {
    const m = ctx.meta;
    const phase = m.phase === 'PAUSED' ? m.pausedPhase : m.phase;
    const open =
      phase === 'ROUND_INTRO' || phase === 'QUESTION' || phase === 'LOCKED';
    const spent = Object.entries(me.picks ?? {})
      .map(([i, pick]) => ({ itemIdx: Number(i), pick }))
      .sort((a, b) => a.itemIdx - b.itemIdx);
    const raws = await Promise.all(
      spent.map((s) => this.state.answerRaw(m.id, s.itemIdx, me.userId)),
    );
    return spent.map((s, n) => {
      const raw = raws[n];
      const hidden = open && s.itemIdx === m.itemIdx;
      return {
        ...s,
        isCorrect:
          raw && !hidden ? (JSON.parse(raw) as StoredAnswer).isCorrect : null,
      };
    });
  }

  private async finaleSnapshot(
    ctx: MatchContext,
    players: PlayerState[],
    votes: Record<string, FinaleDifficulty>,
  ) {
    const [wagered, shown] = await Promise.all([
      this.state.wagered(ctx.meta.id),
      this.state.wagersShown(ctx.meta.id),
    ]);
    const table = this.finaleWagers(ctx, players, wagered);
    return {
      votes,
      wagered: table.wagered,
      wagers: shown ? table.wagers : null,
    };
  }

  // ─── Presence inside a match ──────────────────────────────────────

  async onDisconnect(matchId: string, userId: string) {
    const ctx = await this.state.context(matchId);
    if (!ctx) return;
    const player = await this.state.updatePlayer(matchId, userId, {
      connected: false,
    });
    if (!player) return;
    const players = await this.state.players(matchId);
    const stillHere = players.some(
      (p) => p.role === 'PLAYER' && p.connected && !p.isBot,
    );
    if (
      !stillHere &&
      !['PODIUM', 'ENDED', 'ABORTED', 'PAUSED'].includes(ctx.meta.phase)
    ) {
      const before = ctx.meta.phase;
      const seq = await this.enter(
        ctx,
        ctx.meta.phaseSeq,
        'PAUSED',
        PAUSE_ABORT_MS,
        ctx.meta.itemIdx,
        ctx.meta.roundIdx,
      );
      if (seq) await this.state.setPaused(matchId, Date.now(), before);
    }
    if (ctx.rules.aflam.enabled) await this.aflam.onDisconnect(ctx, userId);
    if (stillHere && ctx.rules.board?.game === 'draw-and-guess')
      await this.boards.onDisconnect(ctx);
    if (isTeamPlay(ctx.rules)) {
      await this.teamPlay.handover(ctx, userId);
      // Their side may have nobody left to wait for.
      await this.teamPlay.closeIfDone(ctx, players);
    }
    if (ctx.meta.hostUserId === userId) {
      await this.schedule(
        matchId,
        'hostcheck',
        { matchId, userId },
        HOST_CHECK_MS,
        `${matchId}-hostcheck-${Date.now()}`,
      );
    }
  }

  async onReconnect(matchId: string, userId: string) {
    const ctx = await this.state.context(matchId);
    if (!ctx) return;
    await this.state.updatePlayer(matchId, userId, { connected: true });
    if (ctx.meta.phase !== 'PAUSED') return;
    if (ctx.rules.aflam.enabled) return this.aflam.resume(ctx);
    if (ctx.rules.board) return this.boards.resume(ctx);
    switch (
      resumeTarget(
        ctx.meta.pausedPhase,
        ctx.meta.itemIdx,
        ctx.meta.itemCount,
        isTable(ctx.rules),
      )
    ) {
      case 'LOCKED':
        return this.enterLocked(ctx, ctx.meta.phaseSeq);
      case 'REVEAL':
        return this.enterReveal(ctx, ctx.meta.phaseSeq);
      case 'LEADERBOARD':
        return this.enterLeaderboard(ctx, ctx.meta.phaseSeq);
      case 'FINALE_VOTE':
        return this.enterFinaleVote(ctx, ctx.meta.phaseSeq);
      case 'FINALE_QUESTION':
        return this.enterFinaleQuestion(ctx, ctx.meta.phaseSeq);
      case 'FINALE_REVEAL':
        return this.enterReveal(ctx, ctx.meta.phaseSeq);
      default:
        return this.enterRoundIntro(
          ctx,
          ctx.meta.phaseSeq,
          Math.max(0, ctx.meta.itemIdx),
        );
    }
  }

  /** Late joiner mid-match: spectator, or player when the room allows it. */
  async addParticipant(matchId: string, userId: string, asPlayer: boolean) {
    const ctx = await this.state.context(matchId);
    if (!ctx) return;
    const existing = await this.state.player(matchId, userId);
    if (existing) return this.onReconnect(matchId, userId);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, avatarUrl: true },
    });
    const p: PlayerState = {
      userId,
      name: user?.name ?? 'Player',
      avatarUrl: user?.avatarUrl ?? null,
      role: asPlayer ? 'PLAYER' : 'SPECTATOR',
      team: null,
      connected: true,
      isBot: false,
      joinedAtItem: Math.max(0, ctx.meta.itemIdx),
      score: 0,
      streak: 0,
      bestStreak: 0,
      lives: ctx.rules.minefield.enabled ? ctx.rules.minefield.lives : 999,
      eliminated: false,
      lockedOut: false,
      wager: 0,
      correct: 0,
      answered: 0,
    };
    const sz = this.bingoSizeOf(ctx);
    if (sz && asPlayer) {
      this.dealCard(ctx, p, sz);
      this.sendCard(ctx, p);
    }
    if (ctx.rules.aflam.enabled && asPlayer)
      p.team = await this.aflam.seatNewcomer(matchId, userId);
    const teamPlay = isTeamPlay(ctx.rules);
    if (teamPlay && asPlayer)
      p.team = await this.teamPlay.seatNewcomer(ctx, userId);
    await this.state.savePlayer(matchId, p);
    if (asPlayer)
      await this.prisma.matchPlayer.upsert({
        where: { matchId_userId: { matchId, userId } },
        update: {},
        create: {
          matchId,
          userId,
          joinedAtItem: p.joinedAtItem,
          ...(p.team !== null && { team: p.team }),
        },
      });
    await this.emit(ctx, 'match:player_joined', {
      userId,
      name: p.name,
      avatarUrl: p.avatarUrl,
      role: p.role,
      ...(p.team !== null && { team: p.team }),
      joinedAtItem: p.joinedAtItem,
    });
    if (teamPlay && asPlayer) await this.teamPlay.announce(ctx);
  }

  private async scheduleRematch(ctx: MatchContext) {
    if (ctx.meta.kind === 'SHOWDOWN') return;
    const room = await this.prisma.room.findUnique({
      where: { id: ctx.meta.roomId },
      select: { settings: true, status: true },
    });
    if (!room || room.status === 'CLOSED') return;
    const settings = this.rooms.settingsOf(room);
    if (!settings.autoRematch) return;
    const delay = PHASE_MS.PODIUM + REMATCH_DELAY_MS;
    await this.schedule(
      ctx.meta.id,
      'rematch',
      {
        roomId: ctx.meta.roomId,
        matchId: ctx.meta.id,
        quizId: ctx.meta.quizId,
        modeId: ctx.meta.modeId,
        kind: ctx.meta.kind,
      } satisfies RematchJob,
      delay,
      `rematch-${ctx.meta.id}`,
    );
    const pending = {
      afterMatchId: ctx.meta.id,
      quizId: ctx.meta.quizId,
      modeId: ctx.meta.modeId,
      difficulty: settings.nextDifficulty ?? 'MEDIUM',
      startsAt: Date.now() + delay,
    };
    await this.rooms.setPendingRematch(ctx.meta.roomId, pending);
    this.realtime.toRoom(ctx.meta.roomId, 'room:rematch_scheduled', {
      roomId: ctx.meta.roomId,
      ...pending,
      serverNow: Date.now(),
    });
  }

  /** Runs when the podium is over; re-checks everything so a stale job is a no-op. */
  private async rematch(job: RematchJob) {
    if (!(await this.rooms.takePendingRematch(job.roomId, job.matchId))) return;
    const cancel = (reason: string) =>
      this.realtime.toRoom(job.roomId, 'room:rematch_cancelled', {
        roomId: job.roomId,
        reason,
        serverNow: Date.now(),
      });
    const room = await this.prisma.room.findUnique({
      where: { id: job.roomId },
      select: { status: true, hostUserId: true, settings: true },
    });
    if (!room || room.status === 'CLOSED') return;
    if (!this.rooms.settingsOf(room).autoRematch) return cancel('disabled');
    if (room.status === 'IN_MATCH') return;
    const connected = await this.rooms.connectedSet(job.roomId);
    if (!connected.has(room.hostUserId)) return cancel('host_away');
    const members = await this.prisma.roomMember.findMany({
      where: { roomId: job.roomId, leftAt: null, role: { not: 'SPECTATOR' } },
      select: { userId: true },
    });
    const present = members.filter((m) => connected.has(m.userId)).length;
    if (present < 2) return cancel('not_enough_players');
    try {
      await this.start(room.hostUserId, job.roomId, {
        quizId: job.quizId,
        modeId: job.modeId,
        kind: job.kind,
      });
    } catch (err) {
      this.logger.warn(`rematch ${job.roomId}: ${(err as Error).message}`);
      cancel('start_failed');
    }
  }

  /**
   * Host promoted or demoted a member while a match is running. A promoted
   * spectator scores from the current item on; a demoted player keeps their
   * score but leaves the standings.
   */
  async setRole(matchId: string, userId: string, role: 'PLAYER' | 'SPECTATOR') {
    const ctx = await this.state.context(matchId);
    if (!ctx) return;
    if (['PODIUM', 'ENDED', 'ABORTED'].includes(ctx.meta.phase)) return;
    if (
      ctx.rules.party.enabled &&
      !ctx.rules.party.hostPlays &&
      userId === ctx.meta.hostUserId
    )
      return;
    const existing = await this.state.player(matchId, userId);
    if (!existing)
      return this.addParticipant(matchId, userId, role === 'PLAYER');
    if (existing.role === role) return;
    existing.role = role;
    if (role === 'PLAYER') {
      existing.joinedAtItem = Math.max(0, ctx.meta.itemIdx);
      existing.eliminated = false;
      existing.lockedOut = false;
      existing.lives = ctx.rules.minefield.enabled
        ? ctx.rules.minefield.lives
        : 999;
      const sz = this.bingoSizeOf(ctx);
      if (sz && !existing.card) {
        this.dealCard(ctx, existing, sz);
        this.sendCard(ctx, existing);
      }
      if (ctx.rules.aflam.enabled && existing.team === null)
        existing.team = await this.aflam.seatNewcomer(matchId, userId);
      if (isTeamPlay(ctx.rules) && existing.team === null)
        existing.team = await this.teamPlay.seatNewcomer(ctx, userId);
      await this.prisma.matchPlayer.upsert({
        where: { matchId_userId: { matchId, userId } },
        update: {},
        create: {
          matchId,
          userId,
          joinedAtItem: existing.joinedAtItem,
          ...(existing.team !== null && { team: existing.team }),
        },
      });
    }
    await this.state.savePlayer(matchId, existing);
    await this.emit(ctx, 'match:role_changed', {
      userId,
      role,
      ...(existing.team !== null && { team: existing.team }),
      joinedAtItem: existing.joinedAtItem,
    });
    if (isTeamPlay(ctx.rules)) {
      // A captain who stopped playing passes the armband; the table follows.
      if (role === 'SPECTATOR') await this.teamPlay.handover(ctx, userId);
      await this.teamPlay.announce(ctx);
    }
  }

  /** The room handed its host role over; the match follows at once. */
  async setHost(matchId: string, userId: string) {
    if (await this.state.meta(matchId))
      await this.state.setHost(matchId, userId);
  }

  private async hostCheck(job: CheckJob) {
    const ctx = await this.state.context(job.matchId);
    if (!ctx || ctx.meta.hostUserId !== job.userId) return;
    const host = await this.state.player(job.matchId, job.userId);
    if (host?.connected) return;
    const next = await this.rooms.migrateHost(ctx.meta.roomId);
    if (next) await this.state.setHost(job.matchId, next);
  }

  private async abortCheck(matchId: string) {
    const ctx = await this.state.context(matchId);
    if (!ctx || ctx.meta.phase !== 'PAUSED') return;
    const players = await this.state.players(matchId);
    if (players.some((p) => p.role === 'PLAYER' && p.connected && !p.isBot))
      return;
    await this.abort(ctx);
  }

  /**
   * Host: stop the running match for everyone. The room stays open and its
   * members stay in it, back in the lobby; the scores so far are kept as
   * for a match nobody came back to.
   */
  async end(matchId: string, userId: string): Promise<{ phase: Phase }> {
    const ctx = await this.state.context(matchId);
    if (!ctx) throw new NotFoundException(coded('MATCH_NOT_FOUND'));
    if (ctx.meta.hostUserId !== userId)
      throw new ForbiddenException(coded('NOT_HOST'));
    if (['PODIUM', 'ENDED', 'ABORTED'].includes(ctx.meta.phase))
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, { details: ['wrong phase'] }),
      );
    await this.abort(ctx, userId);
    const meta = await this.state.meta(matchId);
    return { phase: meta?.phase ?? ctx.meta.phase };
  }

  async abort(ctx: MatchContext, endedBy?: string) {
    const seq = await this.enter(
      ctx,
      ctx.meta.phaseSeq,
      'ABORTED',
      0,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
      endedBy ? { endedBy } : undefined,
    );
    if (!seq) return;
    const players = await this.state.players(ctx.meta.id);
    await this.prisma.$transaction([
      ...players
        .filter((p) => p.role === 'PLAYER')
        .map((p) =>
          this.prisma.matchPlayer.updateMany({
            where: { matchId: ctx.meta.id, userId: p.userId },
            data: { finalScore: p.score, bestStreak: p.bestStreak },
          }),
        ),
      this.prisma.match.update({
        where: { id: ctx.meta.id },
        data: { status: 'ABORTED', endedAt: new Date() },
      }),
    ]);
    await this.rooms.setCurrentMatch(ctx.meta.roomId, null);
    await this.rooms.setStatus(ctx.meta.roomId, 'OPEN');
    if (ctx.rules.aflam.enabled) await this.aflam.release(ctx);
    await this.evening.aborted(ctx, endedBy);
  }

  /** The PAUSED timer doubles as the abort check. */
  private async advancePaused(matchId: string) {
    await this.abortCheck(matchId);
  }

  // ─── Bots ─────────────────────────────────────────────────────────

  private async botAnswer(job: BotJob) {
    const ctx = await this.state.context(job.matchId);
    if (
      !ctx ||
      ctx.meta.phase !== 'QUESTION' ||
      ctx.meta.itemIdx !== job.itemIdx
    )
      return;
    const item = this.itemAt(ctx, job.itemIdx);
    const correct = Math.random() < 0.7;
    const payload = correct
      ? this.correctPayload(this.docAt(ctx, job.itemIdx), item)
      : this.wrongPayload(item);
    if (!payload) return;
    await this.answer(job.matchId, job.userId, {
      itemIdx: job.itemIdx,
      seq: Number(
        await this.redis.client.hget(this.state.key(job.matchId), 'qSeq'),
      ),
      answerId: randomUUID(),
      payload,
    });
  }

  private correctPayload(doc: QuizDocument, item: Item): AnswerPayload | null {
    const inp = item.input;
    switch (inp.kind) {
      case 'typed':
      case 'handwriting':
      case 'voice':
        return item.answer ? { text: item.answer.canonical } : null;
      case 'mcq':
        return { optionId: inp.correctOptionId ?? '' };
      case 'true_false':
        return { value: !!inp.correct };
      case 'tap_region':
        return { regionId: item.regionId ?? item.poolOptionId ?? '' };
      case 'emoji':
        return { emoji: inp.correctEmoji ?? '' };
      case 'slider':
        return { value: inp.correctValue ?? 0 };
      case 'point_map':
        return inp.correctPoint
          ? { lat: inp.correctPoint.lat, lng: inp.correctPoint.lng }
          : null;
      case 'drag_order':
        return {
          order: [...doc.items]
            .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
            .map((i) => i.id),
        };
      case 'drag_bucket':
        return {
          assignments: Object.fromEntries(
            doc.items.map((i) => [i.id, i.bucketId ?? '']),
          ),
        };
      default:
        return null;
    }
  }

  private wrongPayload(item: Item): AnswerPayload | null {
    const inp = item.input;
    switch (inp.kind) {
      case 'typed':
      case 'handwriting':
      case 'voice':
        return { text: '...' };
      case 'mcq':
        return {
          optionId:
            inp.options?.find((o) => o.id !== inp.correctOptionId)?.id ?? 'x',
        };
      case 'true_false':
        return { value: !inp.correct };
      case 'tap_region':
        return { regionId: 'x' };
      case 'emoji':
        return {
          emoji: inp.emojiOptions?.find((e) => e !== inp.correctEmoji) ?? '❓',
        };
      case 'slider':
        return { value: (inp.range?.max ?? 0) + 999 };
      case 'point_map':
        return { lat: 0, lng: 0 };
      default:
        return null;
    }
  }

  // ─── Recap (AI, async) ────────────────────────────────────────────

  private async recap(job: Job<{ matchId: string }>) {
    const match = await this.prisma.match.findUnique({
      where: { id: job.data.matchId },
      include: {
        players: { include: { user: { select: { name: true } } } },
        quiz: { select: { title: true, lang: true } },
        room: { select: { lang: true } },
      },
    });
    const quiz = match?.quiz;
    if (!match || !quiz || !this.ai.isAvailable()) return;
    const lang = match.room?.lang ?? quiz.lang;
    const ctx = await this.state.context(match.id);
    const summary =
      ctx && isTeamPlay(ctx.rules)
        ? await this.teamPlay.recapLines(
            match.id,
            match.players
              .filter((p) => !p.isBot)
              .map((p) => ({ team: p.team, name: p.user.name })),
            toLocale(lang),
          )
        : match.players
            .filter((p) => !p.isBot)
            .sort((a, b) => (a.finalRank ?? 99) - (b.finalRank ?? 99))
            .map(
              (p) =>
                `${p.finalRank}. ${p.user.name}: ${p.finalScore} pts, best streak ${p.bestStreak}`,
            )
            .join('\n');
    try {
      const { data } = await this.ai.generateJson<{
        recap: string;
        awards: Array<{ userId?: string; name: string; title: string }>;
      }>({
        purpose: 'match_recap',
        system: RECAP_SYSTEM,
        user: `Locale: ${localeLabel(lang)}\nQuiz: ${quiz.title}\nResults:\n${summary}`,
        tier: 'light',
        maxTokens: 400,
        temperature: 0.8,
      });
      // Shown to the room as it comes, with nobody reading it first.
      const { blocked } = checkContent(
        {
          description: String(data.recap ?? ''),
          tags: (Array.isArray(data.awards) ? data.awards : []).map((a) =>
            String(a?.title ?? ''),
          ),
        },
        quranIndex(),
      );
      if (blocked.length) {
        this.logger.warn(`recap dropped: ${blocked[0].code}`);
        return;
      }
      await this.prisma.match.update({
        where: { id: match.id },
        data: { recap: data },
      });
      if (match.roomId)
        this.realtime.toRoom(match.roomId, 'match:recap', {
          matchId: match.id,
          ...data,
          serverNow: Date.now(),
        });
    } catch (err) {
      this.logger.warn(`recap failed: ${(err as Error).message}`);
    }
  }
}
