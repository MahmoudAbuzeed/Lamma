import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { MatchKind, Prisma } from '@prisma/client';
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
import { ModeRules } from '../mode/mode-rules';
import { clampWager, scoreItem } from '../scoring/scoring';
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
import { MatchState } from './match-state';
import { hostLine, HostMoment } from './host-lines';
import { coded, localeLabel, t, toLocale } from '../i18n';
import { localizeMode } from '../mode/mode-i18n';
import {
  BOT_MIN_DELAY_MS,
  HOST_CHECK_MS,
  MatchContext,
  PAUSE_ABORT_MS,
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

export interface AnswerDto {
  itemIdx: number;
  seq: number;
  answerId: string;
  payload: AnswerPayload;
}
export type AnswerStatus =
  | 'accepted'
  | 'dup'
  | 'late'
  | 'wrong_phase'
  | 'locked'
  | 'not_player'
  | 'beaten';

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

@Injectable()
export class MatchEngine {
  private readonly logger = new Logger(MatchEngine.name);
  private botUserId: string | null = null;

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
    this.queues.worker<AdvanceJob | BotJob | CheckJob | RematchJob>(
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
            return this.hostCheck(job.data);
          case 'abortcheck':
            return this.abortCheck((job.data as CheckJob).matchId);
          case 'rematch':
            return this.rematch(job.data as RematchJob);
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
    const id = ctx.itemOrder[idx];
    const item = ctx.doc.items.find((i) => i.id === id);
    if (!item) throw new Error(`item ${id} missing`);
    return item;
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

  private async schedule(
    matchId: string,
    name: 'advance' | 'bot' | 'hostcheck' | 'abortcheck' | 'rematch',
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
    const text = hostLine(ctx.meta.lang, moment, vars);
    const audioUrl = await this.hostAudio(ctx, text);
    await this.emit(ctx, 'match:host_line', { text, mood: moment, audioUrl });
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

  async start(
    hostUserId: string,
    roomId: string,
    opts: {
      quizId: string;
      modeId: string;
      kind?: MatchKind;
      startingMs?: number;
      botCount?: number;
    },
  ): Promise<{ matchId: string }> {
    if (!this.flags.isEnabled('rooms'))
      throw new ForbiddenException(coded('ROOMS_OFF'));
    const room = await this.rooms.assertHost(hostUserId, roomId);
    if (await this.rooms.currentMatchId(roomId))
      throw new BadRequestException(coded('MATCH_RUNNING'));

    const quiz = await this.prisma.quiz.findUnique({
      where: { id: opts.quizId },
      select: {
        id: true,
        status: true,
        format: true,
        lang: true,
        difficulty: true,
        publishedVersion: true,
        authorId: true,
        title: true,
      },
    });
    if (
      !quiz ||
      (!PUBLIC_STATUSES.includes(quiz.status) &&
        quiz.authorId !== hostUserId) ||
      quiz.publishedVersion === 0
    )
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const version = await this.prisma.quizVersion.findUnique({
      where: {
        quizId_version: { quizId: quiz.id, version: quiz.publishedVersion },
      },
      select: { doc: true },
    });
    if (!version) throw new NotFoundException(coded('QUIZ_VERSION_MISSING'));
    const doc = version.doc as unknown as QuizDocument;

    const kind: MatchKind = opts.kind ?? 'ROOM';
    const mode = await this.modes.getBySlugOrId(
      kind === 'LIVE5' ? 'live-5' : opts.modeId,
    );
    if (!mode.applicableFormats.includes(quiz.format))
      throw new BadRequestException(coded('MODE_NOT_APPLICABLE'));
    const rules = this.modes.rulesOf(mode);
    const bingoSz = rules.bingo.enabled
      ? bingoSize((doc.pool ?? []).length, rules.bingo.size)
      : 0;
    if (rules.bingo.enabled && !bingoSz)
      throw new BadRequestException(coded('BINGO_POOL_TOO_SMALL'));

    let itemOrder = doc.items.filter((i) => !i.extra).map((i) => i.id);
    if (rules.order === 'random' || doc.settings.shuffleItems)
      itemOrder = shuffle(itemOrder);
    if (kind === 'LIVE5') itemOrder = shuffle(itemOrder).slice(0, 5);
    if (!itemOrder.length)
      throw new BadRequestException(coded('QUIZ_HAS_NO_ITEMS'));

    const roomSettings = this.rooms.settingsOf(room);
    const lang = toLocale(roomSettings.lang ?? quiz.lang);
    const members = await this.prisma.roomMember.findMany({
      where: { roomId, leftAt: null, role: { not: 'SPECTATOR' } },
      orderBy: { joinedAt: 'asc' },
      include: { user: { select: { id: true, name: true, avatarUrl: true } } },
    });
    const connected = new Set(
      await this.redis.client.smembers(`room:${roomId}:connected`),
    );
    const players: PlayerState[] = members.map((m, i) => ({
      userId: m.userId,
      name: m.user.name,
      avatarUrl: m.user.avatarUrl,
      role: 'PLAYER',
      team: rules.team.enabled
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
        lives: 999,
        eliminated: false,
        lockedOut: false,
        wager: 0,
        correct: 0,
        answered: 0,
      });
    }
    if (!players.some((p) => p.connected || p.isBot))
      throw new BadRequestException(coded('NO_PLAYERS'));

    const match = await this.prisma.match.create({
      data: {
        roomId,
        quizId: quiz.id,
        quizVersion: quiz.publishedVersion,
        modeId: mode.id,
        kind,
        rules: rules as unknown as Prisma.InputJsonValue,
        itemOrder,
        status: 'RUNNING',
        startedAt: new Date(),
        players: {
          create: players.map((p) => ({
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
      doc,
      itemOrder,
    };
    if (bingoSz) for (const p of players) this.dealCard(ctx, p, bingoSz);
    await this.state.create(ctx, players);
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
      players: this.standings(players, rules).standings,
      itemTimeMs: this.itemTimeMs(rules, itemOrder.length),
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
    switch (m.phase) {
      case 'STARTING':
        return this.enterRoundIntro(ctx, expectedSeq, 0);
      case 'ROUND_INTRO':
        return this.enterQuestion(ctx, expectedSeq);
      case 'QUESTION':
        return this.enterLocked(ctx, expectedSeq);
      case 'LOCKED':
        return this.enterReveal(ctx, expectedSeq);
      case 'REVEAL': {
        const next = m.itemIdx + 1;
        if (next >= m.itemCount) return this.enterPodium(ctx, expectedSeq);
        if (await this.redis.client.hget(this.state.key(matchId), 'bingoWon'))
          return this.enterPodium(ctx, expectedSeq);
        const alive = this.active(await this.state.players(matchId));
        if (alive.length === 0) return this.enterPodium(ctx, expectedSeq);
        if (next % ROUND_SIZE === 0)
          return this.enterLeaderboard(ctx, expectedSeq);
        return this.enterRoundIntro(ctx, expectedSeq, next);
      }
      case 'LEADERBOARD':
        return this.enterRoundIntro(ctx, expectedSeq, m.itemIdx + 1);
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
      PHASE_MS.ROUND_INTRO,
      itemIdx,
      Math.floor(itemIdx / ROUND_SIZE),
    );
    if (!seq) return;
    const sanitized = sanitizeDocument({ ...ctx.doc, items: [item] }).items[0];
    // A PICTURE_BOX item's picture is its reward: preloading only that one
    // would give the answer away, so the whole (order-scrambled) set is sent.
    const preload = await this.media.manifestFor(
      ctx.doc.format === 'PICTURE_BOX'
        ? sanitizeDocument(ctx.doc)
        : {
            ...ctx.doc,
            media: (ctx.doc.media ?? []).filter(
              (m) =>
                m.id === item.prompt.mediaId ||
                m.id === item.mediaId ||
                (item.input.options ?? []).some((o) => o.mediaId === m.id),
            ),
          },
    );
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
  }

  private async enterQuestion(ctx: MatchContext, expectedSeq: number) {
    const ms = this.itemTimeMs(ctx.rules, ctx.meta.itemCount);
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'QUESTION',
      ms,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
    );
    if (!seq) return;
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
  }

  private async enterLocked(ctx: MatchContext, expectedSeq: number) {
    await this.enter(
      ctx,
      expectedSeq,
      'LOCKED',
      PHASE_MS.LOCKED,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
    );
  }

  private async enterReveal(ctx: MatchContext, expectedSeq: number) {
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'REVEAL',
      PHASE_MS.REVEAL,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
    );
    if (!seq) return;
    const idx = ctx.meta.itemIdx;
    const item = this.itemAt(ctx, idx);
    const [answers, players] = await Promise.all([
      this.state.answers(ctx.meta.id, idx),
      this.state.players(ctx.meta.id),
    ]);
    const perPlayer: Array<{
      userId: string;
      payload: unknown;
      isCorrect: boolean;
      ms: number;
      points: number;
      streak: number;
    }> = [];
    for (const p of players) {
      if (p.role !== 'PLAYER') continue;
      const a = answers[p.userId];
      if (a) {
        perPlayer.push({
          userId: p.userId,
          payload: a.payload,
          isCorrect: a.isCorrect,
          ms: a.serverMs,
          points: a.points,
          streak: a.streakAfter,
        });
      } else if (!p.eliminated) {
        if (p.streak)
          await this.state.updatePlayer(ctx.meta.id, p.userId, { streak: 0 });
        perPlayer.push({
          userId: p.userId,
          payload: null,
          isCorrect: false,
          ms: 0,
          points: 0,
          streak: 0,
        });
      }
    }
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

  private async enterLeaderboard(ctx: MatchContext, expectedSeq: number) {
    const seq = await this.enter(
      ctx,
      expectedSeq,
      'LEADERBOARD',
      PHASE_MS.LEADERBOARD,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
    );
    if (!seq) return;
    const players = await this.state.players(ctx.meta.id);
    const { standings, teams } = this.standings(players, ctx.rules);
    await this.emit(ctx, 'match:leaderboard', {
      standings,
      teams: teams ?? null,
      roundIdx: ctx.meta.roundIdx,
    });
    if (standings[0])
      await this.hostSay(ctx, 'leaderboard', { leader: standings[0].name });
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
    const { standings, teams } = this.standings(players, ctx.rules);
    const answers = await this.prisma.answer.findMany({
      where: { matchId: ctx.meta.id },
      select: { userId: true, isCorrect: true, latencyMs: true },
    });
    const awards = this.awards(players, answers);
    const xpBy = new Map<string, number>();
    for (const p of players)
      if (p.role === 'PLAYER' && !p.isBot)
        xpBy.set(
          p.userId,
          Math.min(200, Math.max(5, Math.round(p.score / 50))),
        );

    await this.prisma.$transaction([
      ...standings.map((s) =>
        this.prisma.matchPlayer.updateMany({
          where: { matchId: ctx.meta.id, userId: s.userId },
          data: {
            finalScore: s.score,
            finalRank: s.rank,
            bestStreak:
              players.find((p) => p.userId === s.userId)?.bestStreak ?? 0,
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
          plays: { increment: players.filter((p) => !p.isBot).length },
          finishes: { increment: players.filter((p) => !p.isBot).length },
        },
      }),
    ]);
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
    await this.scheduleRematch(ctx);
    if (standings[0])
      await this.hostSay(ctx, 'podium', { winner: standings[0].name });
    if (standings.length > 2)
      await this.hostSay(ctx, 'last_place', {
        name: standings[standings.length - 1].name,
      });
    if (this.ai.isAvailable())
      await this.queues.add(
        QUEUES.RECAP,
        'recap',
        { matchId: ctx.meta.id },
        { jobId: `recap-${ctx.meta.id}` },
      );
    this.afterFinish.forEach(
      (hook) =>
        void hook(
          ctx.meta.id,
          standings
            .filter((s) => !s.isBot)
            .map((s) => ({
              userId: s.userId,
              score: s.score,
              rank: s.rank,
              xp: xpBy.get(s.userId) ?? 0,
            })),
        ).catch((err: Error) =>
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
  ): Promise<{ status: AnswerStatus; serverMs?: number }> {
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

    const item = this.itemAt(ctx, m.itemIdx);
    const check = checkAnswer(ctx.doc, item, dto.payload, ctx.rules.tolerance);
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
        wager: player.wager,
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
    };
    const put = await this.state.putAnswer(matchId, m.itemIdx, userId, stored);
    if (!put.stored) return { status: 'dup', serverMs: put.existing.serverMs };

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
    if (!check.isCorrect) {
      if (ctx.rules.minefield.enabled) {
        patch.lives = player.lives - 1;
        if (patch.lives <= 0) patch.eliminated = true;
      }
      if (ctx.rules.suddenDeath) patch.eliminated = true;
      if (ctx.rules.buzzer.enabled && ctx.rules.buzzer.lockoutAfterWrong) {
        patch.lockedOut = true;
        await this.state.releaseBuzz(matchId, m.itemIdx);
      }
    }
    await this.state.updatePlayer(matchId, userId, patch);
    if (patch.eliminated)
      await this.emit(ctx, 'match:player_eliminated', {
        userId,
        itemIdx: m.itemIdx,
      });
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
    });

    const everyoneDone = alive.every((p) => answers[p.userId] || p.lockedOut);
    const showdownDone = m.kind === 'SHOWDOWN' && check.isCorrect && !beaten;
    const buzzerDone = ctx.rules.buzzer.enabled && check.isCorrect;
    if (
      m.phase === 'QUESTION' &&
      (everyoneDone || showdownDone || buzzerDone)
    ) {
      await this.enterLocked(ctx, m.phaseSeq);
    }
    return { status: beaten ? 'beaten' : 'accepted', serverMs };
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
  ): Promise<{ ok: boolean; wager?: number }> {
    const ctx = await this.state.context(matchId);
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
    const m = ctx.meta;
    const players = await this.state.players(matchId);
    const { standings, teams } = this.standings(players, ctx.rules);
    const inItem =
      ['ROUND_INTRO', 'QUESTION', 'LOCKED', 'REVEAL'].includes(m.phase) &&
      m.itemIdx >= 0;
    const item = inItem ? this.itemAt(ctx, m.itemIdx) : null;
    const answers = inItem ? await this.state.answers(matchId, m.itemIdx) : {};
    const qSeq = Number(
      await this.redis.client.hget(this.state.key(matchId), 'qSeq'),
    );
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
      rules: ctx.rules,
      itemTimeMs: this.itemTimeMs(ctx.rules, m.itemCount),
      item: item
        ? sanitizeDocument({ ...ctx.doc, items: [item] }).items[0]
        : null,
      reveal: item && m.phase === 'REVEAL' ? revealFor(item) : null,
      myAnswer: userId ? (answers[userId] ?? null) : null,
      answered: Object.keys(answers).length,
      standings,
      teams: teams ?? null,
      players: players.map((p) => ({
        userId: p.userId,
        name: p.name,
        avatarUrl: p.avatarUrl,
        role: p.role,
        connected: p.connected,
        eliminated: p.eliminated,
        team: p.team,
        isBot: p.isBot,
      })),
      pool: ctx.doc.pool ?? null,
      bingo: (() => {
        const me = userId ? players.find((p) => p.userId === userId) : null;
        return me?.card
          ? {
              size: Math.round(Math.sqrt(me.card.length)),
              cells: me.card,
              marked: me.marked ?? [],
              lines: me.bingoLines ?? 0,
            }
          : null;
      })(),
      buckets: ctx.doc.buckets ?? null,
      regions: ctx.doc.regions ?? null,
      image: ctx.doc.image ?? null,
      mapAssetId: ctx.doc.mapAssetId ?? null,
      seq: Number(await this.redis.client.get(this.state.key(matchId, 'seq'))),
      serverNow: Date.now(),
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
      const seq = await this.enter(
        ctx,
        ctx.meta.phaseSeq,
        'PAUSED',
        PAUSE_ABORT_MS,
        ctx.meta.itemIdx,
        ctx.meta.roundIdx,
      );
      if (seq) await this.state.setPaused(matchId, Date.now());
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
    if (ctx.meta.phase === 'PAUSED') {
      await this.enterRoundIntro(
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
    await this.state.savePlayer(matchId, p);
    if (asPlayer)
      await this.prisma.matchPlayer.upsert({
        where: { matchId_userId: { matchId, userId } },
        update: {},
        create: { matchId, userId, joinedAtItem: p.joinedAtItem },
      });
    await this.emit(ctx, 'match:player_joined', {
      userId,
      name: p.name,
      avatarUrl: p.avatarUrl,
      role: p.role,
      joinedAtItem: p.joinedAtItem,
    });
  }

  private async scheduleRematch(ctx: MatchContext) {
    if (ctx.meta.kind === 'SHOWDOWN') return;
    const room = await this.prisma.room.findUnique({
      where: { id: ctx.meta.roomId },
      select: { settings: true, status: true },
    });
    if (!room || room.status === 'CLOSED') return;
    if (!this.rooms.settingsOf(room).autoRematch) return;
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
    this.realtime.toRoom(ctx.meta.roomId, 'room:rematch_scheduled', {
      roomId: ctx.meta.roomId,
      afterMatchId: ctx.meta.id,
      quizId: ctx.meta.quizId,
      modeId: ctx.meta.modeId,
      startsAt: Date.now() + delay,
      serverNow: Date.now(),
    });
  }

  /** Runs when the podium is over; re-checks everything so a stale job is a no-op. */
  private async rematch(job: RematchJob) {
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
      await this.prisma.matchPlayer.upsert({
        where: { matchId_userId: { matchId, userId } },
        update: {},
        create: { matchId, userId, joinedAtItem: existing.joinedAtItem },
      });
    }
    await this.state.savePlayer(matchId, existing);
    await this.emit(ctx, 'match:role_changed', {
      userId,
      role,
      joinedAtItem: existing.joinedAtItem,
    });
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

  async abort(ctx: MatchContext) {
    const seq = await this.enter(
      ctx,
      ctx.meta.phaseSeq,
      'ABORTED',
      0,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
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
      ? this.correctPayload(ctx.doc, item)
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
    if (!match || !this.ai.isAvailable()) return;
    const summary = match.players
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
        system:
          'You are a witty trivia show host. Write a short, warm recap (2 sentences) of a finished match in the given locale and give each player a playful one-word-ish award title. Output JSON only: {"recap":"...","awards":[{"name":"...","title":"..."}]}.',
        user: `Locale: ${localeLabel(match.room?.lang ?? match.quiz.lang)}\nQuiz: ${match.quiz.title}\nResults:\n${summary}`,
        tier: 'light',
        maxTokens: 400,
        temperature: 0.8,
      });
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
