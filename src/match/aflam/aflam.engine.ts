import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Mode, Prisma } from '@prisma/client';
import type Redis from 'ioredis';
import type { AyahIndex } from '../../content-policy/ayah';
import type { FeatureFlagService } from '../../feature-flag/feature-flag.service';
import { coded, toLocale } from '../../i18n';
import {
  type DifficultyChoice,
  isDifficultyChoice,
  resolveDifficultyChoice,
} from '../../mode/difficulty';
import { localizeMode } from '../../mode/mode-i18n';
import type { ModeRules } from '../../mode/mode-rules';
import type { PrismaService } from '../../prisma/prisma.service';
import type { QuizDocument } from '../../quiz/quiz-document';
import type { RealtimeService } from '../../realtime/realtime.service';
import type { RoomService } from '../../room/room.service';
import type { MatchState } from '../match-state';
import {
  AFLAM_MS,
  PHASE_MS,
  type MatchContext,
  type Phase,
  type PlayerState,
} from '../match.types';
import { aflamOptionErrors, withAflamOptions } from './aflam-rules';
import { AflamState } from './aflam-state';
import type { AflamTitles } from './aflam-titles';
import {
  IDLE_TURNS_LIMIT,
  RESHUFFLE_LIMIT,
  SUGGESTION_COUNT,
  aflamAwards,
  aflamStandings,
  aflamTeams,
  aflamXp,
  assignTeams,
  cleanText,
  guessProblem,
  hintOf,
  isAflamKind,
  isAflamOrigin,
  isAflamTeam,
  isIdleRun,
  judgeGuess,
  membersOf,
  nextActor,
  opponentOf,
  partIn,
  scoresOf,
  smallerTeam,
  teamOfTurn,
  teamsCanPlay,
  titleProblem,
  winnerOf,
  type TextProblem,
} from './aflam-turns';
import type {
  AflamOutcome,
  AflamPick,
  AflamTeam,
  AflamTitle,
  AflamTurn,
  AflamTurnSummary,
} from './aflam.types';

/** What the engine that owns the match lends to the Aflam phases. */
export interface AflamDeps {
  prisma: PrismaService;
  redis: Redis;
  flags: FeatureFlagService;
  state: MatchState;
  realtime: RealtimeService;
  rooms: RoomService;
  titles: () => AflamTitles;
  ayahIndex: () => AyahIndex;
  rng: () => number;
  enter: (
    ctx: MatchContext,
    expectedSeq: number,
    phase: Phase,
    ms: number,
    itemIdx: number,
    roundIdx: number,
    extra?: Record<string, unknown>,
  ) => Promise<number>;
  emit: (
    ctx: MatchContext,
    event: string,
    payload: Record<string, unknown>,
  ) => Promise<void>;
  emitTo: (
    ctx: MatchContext,
    userIds: string[],
    event: string,
    payload: Record<string, unknown>,
  ) => Promise<void>;
  /** Queues `actorCheck` for later. */
  scheduleActorCheck: (job: AflamActorJob, delayMs: number) => Promise<void>;
  abort: (ctx: MatchContext) => Promise<void>;
  /** Runs the hooks of a finished match (streaks, leagues, missions, badges). */
  finished: (
    matchId: string,
    results: Array<{ userId: string; score: number; rank: number; xp: number }>,
  ) => void;
}

export interface AflamActorJob {
  matchId: string;
  userId: string;
  expectedSeq: number;
}

export interface AflamStartOptions {
  difficulty?: DifficultyChoice;
  targetScore?: number;
  actSeconds?: number;
  startingMs?: number;
}

export interface AflamPickDto {
  turnIdx: number;
  /** One of the titles on offer. */
  titleId?: string;
  /** Or a title the picker typed, with what they know of it. */
  title?: string;
  kind?: string;
  origin?: string;
}

export type AflamSuggestResult =
  | { status: 'ok'; titles: AflamTitleView[]; reshufflesLeft: number }
  | { status: 'late' | 'not_picker' | 'limit' };

export type AflamPickResult =
  | { status: 'picked' | 'taken' | 'late' | 'not_picker' }
  | { status: 'refused'; reason: TextProblem | 'unknown_title' };

export type AflamGuessResult =
  | { status: 'correct' | 'wrong' | 'late' | 'not_guesser' }
  | { status: 'refused'; reason: TextProblem };

export interface AflamTitleView {
  id: string;
  title: string;
  kind: AflamTitle['kind'];
  origin: AflamTitle['origin'];
}

/** Aflam asks no question; the engine's context still carries a document. */
const NO_QUIZ: QuizDocument = {
  version: 1,
  format: 'MULTIPLE_CHOICE',
  settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
  items: [],
};

const roundOf = (turnIdx: number) => Math.floor(Math.max(0, turnIdx) / 2);

const titleView = (t: AflamTitle): AflamTitleView => ({
  id: t.id,
  title: t.title,
  kind: t.kind,
  origin: t.origin,
});

/**
 * The phases of an Aflam match: AFLAM_PICK (the other side names a title),
 * AFLAM_ACT (one player acts it without a word, their side guesses) and
 * AFLAM_RESULT, turn after turn until a side has won. `MatchEngine` owns the
 * match and calls in here; every transition goes through its `enter`, so the
 * compare-and-set on `phaseSeq` decides who ends a turn and who scores it.
 */
export class AflamEngine {
  private readonly logger = new Logger(AflamEngine.name);
  private readonly store: AflamState;

  constructor(private readonly d: AflamDeps) {
    this.store = new AflamState(d.redis);
  }

  private bad(...details: string[]) {
    return new BadRequestException(
      coded('BAD_REQUEST', undefined, { details }),
    );
  }

  // ─── Start ────────────────────────────────────────────────────────

  async start(
    hostUserId: string,
    roomId: string,
    room: { settings: Prisma.JsonValue },
    mode: Mode,
    modeRules: ModeRules,
    opts: AflamStartOptions,
  ): Promise<{ matchId: string }> {
    const { prisma, rooms, flags } = this.d;
    if (!flags.isExplicitlyEnabled('aflam'))
      throw new ForbiddenException(coded('AFLAM_OFF'));
    const settings = rooms.settingsOf(room);
    if (!settings.videoEnabled || !flags.isEnabled('video_rooms'))
      throw new BadRequestException(coded('AFLAM_NEEDS_VIDEO'));
    if (opts.difficulty !== undefined && !isDifficultyChoice(opts.difficulty))
      throw this.bad('difficulty must be EASY, MEDIUM, HARD or RANDOM');
    const chosen = {
      targetScore: opts.targetScore ?? settings.nextTargetScore,
      actSeconds: opts.actSeconds ?? settings.nextActSeconds,
    };
    const optionErrors = aflamOptionErrors(chosen);
    if (optionErrors.length) throw this.bad(...optionErrors);
    const rules = withAflamOptions(modeRules, chosen);
    const difficulty = resolveDifficultyChoice(
      opts.difficulty ?? settings.nextDifficulty,
      this.d.rng,
    );

    const members = await prisma.roomMember.findMany({
      where: { roomId, leftAt: null, role: { not: 'SPECTATOR' } },
      orderBy: { joinedAt: 'asc' },
      include: { user: { select: { id: true, name: true, avatarUrl: true } } },
    });
    const order = members.map((m) => m.userId);
    const connected = await rooms.connectedSet(roomId);
    // The players who are here fill the sides before the ones who are away.
    const teams = assignTeams(
      [
        ...order.filter((id) => connected.has(id)),
        ...order.filter((id) => !connected.has(id)),
      ],
      await rooms.teamsOf(roomId),
    );
    const present = Object.fromEntries(
      Object.entries(teams).filter(([userId]) => connected.has(userId)),
    );
    if (!teamsCanPlay(present))
      throw new BadRequestException(coded('AFLAM_TEAMS'));

    const players: PlayerState[] = members.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      avatarUrl: m.user.avatarUrl,
      role: 'PLAYER',
      team: teams[m.userId],
      connected: connected.has(m.userId),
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
    }));
    const first: AflamTeam = this.d.rng() < 0.5 ? 0 : 1;
    const lang = toLocale(settings.lang);

    const match = await prisma.match.create({
      data: {
        roomId,
        quizVersion: 0,
        modeId: mode.id,
        kind: 'ROOM',
        difficulty,
        rules: rules as unknown as Prisma.InputJsonValue,
        itemOrder: [],
        status: 'RUNNING',
        startedAt: new Date(),
        players: {
          create: players.map((p) => ({ userId: p.userId, team: p.team })),
        },
      },
      select: { id: true },
    });
    const now = Date.now();
    const ctx: MatchContext = {
      meta: {
        id: match.id,
        roomId,
        quizId: '',
        quizVersion: 0,
        modeId: mode.id,
        kind: 'ROOM',
        lang,
        difficulty,
        hostVoice: settings.hostVoice,
        hostUserId,
        // A game is as many turns as it takes.
        itemCount: 0,
        phase: 'LOBBY',
        phaseSeq: 0,
        phaseStartedAt: now,
        phaseEndsAt: now,
        itemIdx: -1,
        roundIdx: 0,
        pausedAt: 0,
      },
      rules,
      doc: NO_QUIZ,
      itemOrder: [],
    };
    await this.d.state.create(ctx, players);
    await this.store.init(match.id, { first, order });
    // The lobby shows the sides as they were played, and the next game keeps them.
    await rooms.saveTeams(roomId, teams);
    await rooms.setCurrentMatch(roomId, match.id);
    await rooms.setStatus(roomId, 'IN_MATCH');
    await prisma.mode.update({
      where: { id: mode.id },
      data: { plays: { increment: 1 } },
    });
    for (const p of players) {
      await this.d.realtime.setPresence(p.userId, {
        status: 'in_match',
        roomId,
        matchId: match.id,
      });
      this.d.realtime.toUser(p.userId, 'match:pending', {
        matchId: match.id,
        roomId,
        serverNow: Date.now(),
      });
    }
    await this.d.emit(ctx, 'match:started', {
      quiz: null,
      mode: {
        id: mode.id,
        slug: mode.slug,
        name: localizeMode(mode, lang).name,
      },
      rules,
      difficulty,
      players: aflamStandings(players, null),
      teams: aflamTeams(players),
      itemTimeMs: rules.aflam.actSeconds * 1000,
      hostUserId,
      finale: false,
      aflam: {
        firstTeam: first,
        targetScore: rules.aflam.targetScore,
        scores: [0, 0],
      },
    });
    await this.d.enter(
      ctx,
      0,
      'STARTING',
      opts.startingMs ?? PHASE_MS.STARTING,
      -1,
      0,
    );
    return { matchId: match.id };
  }

  // ─── Phase machine ────────────────────────────────────────────────

  /** The timer of a phase ran out. PODIUM and PAUSED stay with the match engine. */
  async advance(ctx: MatchContext, expectedSeq: number): Promise<void> {
    switch (ctx.meta.phase) {
      // The start of the match, or the countdown after a pause.
      case 'STARTING':
        return this.nextTurn(
          ctx,
          expectedSeq,
          (await this.store.turns(ctx.meta.id)).length,
        );
      case 'AFLAM_PICK':
        return this.pickForThem(ctx, expectedSeq);
      case 'AFLAM_ACT': {
        const turn = await this.store.turn(ctx.meta.id, ctx.meta.itemIdx);
        if (turn) await this.finish(ctx, expectedSeq, turn, 'timeout', null);
        return;
      }
      case 'AFLAM_RESULT':
        return this.nextTurn(ctx, expectedSeq, ctx.meta.itemIdx + 1);
      default:
        return;
    }
  }

  /**
   * A paused match goes on after a short countdown, which is STARTING again:
   * the first player back does not find the other side forfeiting its turn.
   * A turn that was interrupted is then played again from its pick.
   */
  async resume(ctx: MatchContext): Promise<void> {
    const players = await this.d.state.players(ctx.meta.id);
    await this.d.enter(
      ctx,
      ctx.meta.phaseSeq,
      'STARTING',
      AFLAM_MS.RESUME,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
      {
        aflam: {
          resumed: true,
          scores: scoresOf(players),
          targetScore: ctx.rules.aflam.targetScore,
        },
      },
    );
  }

  /** `turnIdx` turns are over: the podium when they decided the match, else the next turn. */
  private async nextTurn(
    ctx: MatchContext,
    expectedSeq: number,
    turnIdx: number,
  ): Promise<void> {
    const id = ctx.meta.id;
    const players = await this.d.state.players(id);
    const winner = winnerOf(
      scoresOf(players),
      turnIdx,
      ctx.rules.aflam.targetScore,
    );
    if (winner !== null) return this.enterPodium(ctx, expectedSeq, winner);
    // A room that left the game running is not played for ever.
    if (isIdleRun(await this.store.turns(id), IDLE_TURNS_LIMIT))
      return this.d.abort(ctx);
    return this.beginTurn(ctx, expectedSeq, turnIdx);
  }

  private suggestIds(
    ctx: MatchContext,
    exclude: string[],
    n = SUGGESTION_COUNT,
  ): string[] {
    return this.d
      .titles()
      .suggest({
        level: ctx.meta.difficulty,
        exclude,
        n,
        rng: this.d.rng,
      })
      .map((t) => t.id);
  }

  private turnView(
    turn: AflamTurn,
    players: PlayerState[],
    rules: ModeRules,
  ): Record<string, unknown> {
    return {
      turnIdx: turn.turnIdx,
      team: turn.team,
      actorUserId: turn.actorUserId,
      pickingTeam: opponentOf(turn.team),
      scores: scoresOf(players),
      targetScore: rules.aflam.targetScore,
    };
  }

  private async beginTurn(
    ctx: MatchContext,
    expectedSeq: number,
    turnIdx: number,
  ): Promise<void> {
    const id = ctx.meta.id;
    const [players, info, used] = await Promise.all([
      this.d.state.players(id),
      this.store.info(id),
      this.store.used(ctx.meta.roomId),
    ]);
    const team = teamOfTurn(turnIdx, info.first);
    const suggested = this.suggestIds(ctx, used);
    const turn = await this.store.openTurn(id, {
      turnIdx,
      epoch: expectedSeq,
      team,
      actorUserId: nextActor(info.order, players, team),
      suggested,
      offered: suggested,
      reshuffles: 0,
      pick: null,
      outcome: null,
      guessedBy: null,
      ms: 0,
    });
    if (!turn.actorUserId) {
      await this.finish(ctx, expectedSeq, turn, 'forfeit', null);
      return;
    }
    const seq = await this.d.enter(
      ctx,
      expectedSeq,
      'AFLAM_PICK',
      ctx.rules.aflam.pickSeconds * 1000,
      turnIdx,
      roundOf(turnIdx),
      { aflam: this.turnView(turn, players, ctx.rules) },
    );
    if (!seq) return;
    await this.store.touch(id);
    await this.d.rooms.setCurrentMatch(ctx.meta.roomId, id);
    await this.release(ctx);
    await this.sendSuggestions(ctx, turn, membersOf(players, opponentOf(team)));
  }

  private async sendSuggestions(
    ctx: MatchContext,
    turn: AflamTurn,
    pickers: string[],
  ) {
    const titles = this.d.titles();
    await this.d.emitTo(ctx, pickers, 'match:aflam_suggestions', {
      turnIdx: turn.turnIdx,
      titles: turn.suggested
        .map((titleId) => titles.byId(titleId))
        .filter((t): t is AflamTitle => !!t)
        .map(titleView),
      reshufflesLeft: Math.max(0, RESHUFFLE_LIMIT - turn.reshuffles),
    });
  }

  private fromList(
    t: AflamTitle,
    source: AflamPick['source'],
    pickedBy: string | null,
  ): AflamPick {
    return {
      title: t.title,
      aliases: t.aliases ?? [],
      kind: t.kind,
      origin: t.origin,
      titleId: t.id,
      source,
      pickedBy,
    };
  }

  /** Nobody named a title in time, or nobody was there to: the server names one. */
  private async pickForThem(
    ctx: MatchContext,
    expectedSeq: number,
  ): Promise<void> {
    const id = ctx.meta.id;
    const turnIdx = ctx.meta.itemIdx;
    for (let attempt = 0; attempt < 3; attempt++) {
      const raw = await this.store.turnRaw(id, turnIdx);
      if (!raw) return;
      const turn = JSON.parse(raw) as AflamTurn;
      if (turn.pick) return this.enterAct(ctx, expectedSeq, turn);
      const pool = turn.suggested.length
        ? turn.suggested
        : this.suggestIds(ctx, [], 1);
      const titleId =
        pool[Math.min(pool.length - 1, Math.floor(this.d.rng() * pool.length))];
      const title = titleId ? this.d.titles().byId(titleId) : null;
      if (!title) return;
      const next = { ...turn, pick: this.fromList(title, 'auto', null) };
      if (await this.store.casTurn(id, raw, next))
        return this.enterAct(ctx, expectedSeq, next);
    }
  }

  private async enterAct(
    ctx: MatchContext,
    expectedSeq: number,
    turn: AflamTurn,
  ): Promise<void> {
    const id = ctx.meta.id;
    const pick = turn.pick;
    if (!pick) return;
    const players = await this.d.state.players(id);
    // The actor named at the pick may have dropped since: a teammate goes on.
    let actorUserId = turn.actorUserId;
    const named = players.find((p) => p.userId === actorUserId);
    if (!named?.connected || named.role !== 'PLAYER')
      actorUserId = nextActor(
        (await this.store.info(id)).order,
        players,
        turn.team,
      );
    const acting: AflamTurn = { ...turn, actorUserId };
    if (!actorUserId) {
      await this.finish(ctx, expectedSeq, acting, 'forfeit', null);
      return;
    }
    const prepMs = AFLAM_MS.PREP;
    const ms = prepMs + ctx.rules.aflam.actSeconds * 1000;
    const seq = await this.d.enter(
      ctx,
      expectedSeq,
      'AFLAM_ACT',
      ms,
      turn.turnIdx,
      roundOf(turn.turnIdx),
      {
        aflam: {
          ...this.turnView(acting, players, ctx.rules),
          prepMs,
          hint: ctx.rules.aflam.hints ? hintOf(pick) : null,
        },
      },
    );
    if (!seq) return;
    if (actorUserId !== turn.actorUserId) await this.store.saveTurn(id, acting);
    await this.d.emitTo(
      ctx,
      [...membersOf(players, opponentOf(turn.team)), actorUserId],
      'match:aflam_secret',
      { turnIdx: turn.turnIdx, ...this.secretOf(pick) },
    );
    // Outlives the turn a little, so a call token minted at its very end is still camera-only.
    await this.d.rooms.silence(
      ctx.meta.roomId,
      actorUserId,
      ms / 1000 + ctx.rules.aflam.resultSeconds + 30,
    );
    if (pick.titleId) await this.store.markUsed(ctx.meta.roomId, pick.titleId);
  }

  private secretOf(pick: AflamPick) {
    return {
      title: pick.title,
      kind: pick.kind,
      origin: pick.origin,
      pickedBy: pick.pickedBy,
      source: pick.source,
    };
  }

  /**
   * Ends a turn. Entering AFLAM_RESULT is the claim: of a typed guess, the
   * actor's tap and the timer arriving together only one wins it, and only
   * that one writes the point. Returns whether this call was the one.
   */
  private async finish(
    ctx: MatchContext,
    expectedSeq: number,
    turn: AflamTurn,
    outcome: AflamOutcome,
    guessedBy: string | null,
    by?: { overriddenBy: string },
  ): Promise<boolean> {
    const id = ctx.meta.id;
    const wasActing = ctx.meta.phase === 'AFLAM_ACT';
    const players = await this.d.state.players(id);
    const before = turn.outcome;
    const scores = scoresOf(players);
    const delta = Number(outcome === 'guessed') - Number(before === 'guessed');
    scores[turn.team] += delta;
    const ms = wasActing
      ? Math.min(
          ctx.rules.aflam.actSeconds * 1000,
          Math.max(0, Date.now() - ctx.meta.phaseStartedAt - AFLAM_MS.PREP),
        )
      : turn.ms;
    const done: AflamTurn = { ...turn, outcome, guessedBy, ms };
    const seq = await this.d.enter(
      ctx,
      expectedSeq,
      'AFLAM_RESULT',
      ctx.rules.aflam.resultSeconds * 1000,
      turn.turnIdx,
      roundOf(turn.turnIdx),
      {
        aflam: {
          ...this.turnView(done, players, ctx.rules),
          scores,
          ...this.resultOf(done),
          ...(by && { corrected: true, overriddenBy: by.overriddenBy }),
        },
      },
    );
    if (!seq) return false;
    const actor = turn.actorUserId
      ? await this.d.state.player(id, turn.actorUserId)
      : null;
    if (actor) {
      // `answered` counts the turns a player was on stage; a forfeit is none.
      const acted = before === null && outcome !== 'forfeit' ? 1 : 0;
      if (acted || delta)
        await this.d.state.savePlayer(id, {
          ...actor,
          answered: actor.answered + acted,
          score: Math.max(0, actor.score + delta),
          correct: Math.max(0, actor.correct + delta),
        });
      if (wasActing)
        await this.d.rooms.unsilence(ctx.meta.roomId, actor.userId);
    }
    await this.store.saveTurn(id, done);
    const summary: AflamTurnSummary = {
      turnIdx: done.turnIdx,
      team: done.team,
      actorUserId: done.actorUserId,
      title: done.pick?.title ?? null,
      source: done.pick?.source ?? null,
      outcome,
      guessedBy,
      ms,
    };
    await this.store.finishTurn(id, summary);
    await this.persist(id, done, summary);
    return true;
  }

  private resultOf(turn: AflamTurn) {
    return {
      title: turn.pick?.title ?? null,
      kind: turn.pick?.kind ?? null,
      origin: turn.pick?.origin ?? null,
      source: turn.pick?.source ?? null,
      pickedBy: turn.pick?.pickedBy ?? null,
      outcome: turn.outcome,
      guessedBy: turn.guessedBy,
      ms: turn.ms,
    };
  }

  /** The turn's row; a game goes on if Postgres is slow to take it. */
  private async persist(
    matchId: string,
    turn: AflamTurn,
    summary: AflamTurnSummary,
  ) {
    const data = {
      team: turn.team,
      actorId: turn.actorUserId,
      pickedById: turn.pick?.pickedBy ?? null,
      titleId: turn.pick?.titleId ?? null,
      title: summary.title,
      source: summary.source,
      outcome: summary.outcome,
      guessedById: summary.guessedBy,
      ms: summary.ms,
    };
    try {
      await this.d.prisma.aflamTurn.upsert({
        where: { matchId_turnIdx: { matchId, turnIdx: turn.turnIdx } },
        create: { matchId, turnIdx: turn.turnIdx, ...data },
        update: data,
      });
    } catch (err) {
      this.logger.warn(`aflam turn ${matchId}: ${(err as Error).message}`);
    }
  }

  private async enterPodium(
    ctx: MatchContext,
    expectedSeq: number,
    winner: AflamTeam,
  ): Promise<void> {
    const id = ctx.meta.id;
    const seq = await this.d.enter(
      ctx,
      expectedSeq,
      'PODIUM',
      PHASE_MS.PODIUM,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
    );
    if (!seq) return;
    const { prisma } = this.d;
    const [players, turns] = await Promise.all([
      this.d.state.players(id),
      this.store.turns(id),
    ]);
    const standings = aflamStandings(players, winner);
    const xpBy = new Map<string, number>();
    for (const s of standings)
      if (!s.isBot)
        xpBy.set(
          s.userId,
          aflamXp({ won: s.team === winner, titles: s.score }),
        );
    await prisma.$transaction([
      ...standings.map((s) =>
        prisma.matchPlayer.updateMany({
          where: { matchId: id, userId: s.userId },
          data: {
            team: s.team,
            finalScore: s.score,
            finalRank: s.rank,
            xpAwarded: xpBy.get(s.userId) ?? 0,
          },
        }),
      ),
      ...[...xpBy.entries()].map(([userId, xp]) =>
        prisma.user.update({
          where: { id: userId },
          data: { xp: { increment: xp } },
        }),
      ),
      prisma.match.update({
        where: { id },
        data: { status: 'FINISHED', endedAt: new Date() },
      }),
    ]);
    await this.d.rooms.setCurrentMatch(ctx.meta.roomId, null);
    await this.d.rooms.setStatus(ctx.meta.roomId, 'OPEN');
    for (const p of players)
      await this.d.realtime.setPresence(p.userId, {
        status: 'in_room',
        roomId: ctx.meta.roomId,
      });
    await this.d.emit(ctx, 'match:podium', {
      standings,
      teams: aflamTeams(players),
      awards: aflamAwards(
        players.filter((p) => p.role === 'PLAYER'),
        turns,
      ),
      xp: Object.fromEntries(xpBy),
      recapPending: false,
      aflam: { winnerTeam: winner, scores: scoresOf(players), turns },
    });
    this.d.finished(
      id,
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

  // ─── Player actions ───────────────────────────────────────────────

  private async running(matchId: string): Promise<MatchContext> {
    const ctx = await this.d.state.context(matchId);
    if (!ctx || !ctx.rules.aflam.enabled)
      throw new NotFoundException(coded('MATCH_NOT_FOUND'));
    return ctx;
  }

  private inTurn(ctx: MatchContext, phase: Phase, turnIdx: unknown): boolean {
    return ctx.meta.phase === phase && ctx.meta.itemIdx === turnIdx;
  }

  /** The picking side asks for other titles to choose from. */
  async suggest(
    matchId: string,
    userId: string,
    turnIdx: number,
  ): Promise<AflamSuggestResult> {
    const ctx = await this.running(matchId);
    if (!this.inTurn(ctx, 'AFLAM_PICK', turnIdx)) return { status: 'late' };
    const players = await this.d.state.players(matchId);
    const me = players.find((p) => p.userId === userId);
    const raw = await this.store.turnRaw(matchId, turnIdx);
    const turn = raw ? (JSON.parse(raw) as AflamTurn) : null;
    if (!raw || !turn || !me || partIn(me, turn) !== 'picker')
      return { status: 'not_picker' };
    if (turn.pick) return { status: 'late' };
    if (turn.reshuffles >= RESHUFFLE_LIMIT) return { status: 'limit' };
    const fresh = this.suggestIds(ctx, [
      ...(await this.store.used(ctx.meta.roomId)),
      ...turn.offered,
    ]);
    const next: AflamTurn = {
      ...turn,
      suggested: fresh,
      offered: [...new Set([...turn.offered, ...fresh])],
      reshuffles: turn.reshuffles + 1,
    };
    // A teammate reshuffled or picked in the same instant: theirs stands.
    if (!(await this.store.casTurn(matchId, raw, next)))
      return { status: 'late' };
    await this.sendSuggestions(
      ctx,
      next,
      membersOf(players, opponentOf(turn.team)),
    );
    const titles = this.d.titles();
    return {
      status: 'ok',
      titles: fresh
        .map((titleId) => titles.byId(titleId))
        .filter((t): t is AflamTitle => !!t)
        .map(titleView),
      reshufflesLeft: RESHUFFLE_LIMIT - next.reshuffles,
    };
  }

  private pickOf(
    turn: AflamTurn,
    userId: string,
    dto: AflamPickDto,
  ): AflamPick | TextProblem | 'unknown_title' {
    const titles = this.d.titles();
    if (dto.titleId != null) {
      const listed = turn.suggested.includes(dto.titleId)
        ? titles.byId(dto.titleId)
        : null;
      return listed ? this.fromList(listed, 'list', userId) : 'unknown_title';
    }
    const title = cleanText(dto.title);
    const problem = titleProblem(title, this.d.ayahIndex());
    if (problem) return problem;
    // A typed title the list knows brings its other spellings with it.
    const known = titles.named(title);
    if (known) return { ...this.fromList(known, 'typed', userId), title };
    return {
      title,
      aliases: [],
      kind: isAflamKind(dto.kind) ? dto.kind : 'film',
      origin: isAflamOrigin(dto.origin) ? dto.origin : null,
      titleId: null,
      source: 'typed',
      pickedBy: userId,
    };
  }

  /** A member of the picking side names the title; the first one to do so is heard. */
  async pick(
    matchId: string,
    userId: string,
    dto: AflamPickDto,
  ): Promise<AflamPickResult> {
    const ctx = await this.running(matchId);
    if (!this.inTurn(ctx, 'AFLAM_PICK', dto.turnIdx)) return { status: 'late' };
    const me = await this.d.state.player(matchId, userId);
    for (let attempt = 0; attempt < 3; attempt++) {
      const raw = await this.store.turnRaw(matchId, dto.turnIdx);
      const turn = raw ? (JSON.parse(raw) as AflamTurn) : null;
      if (!raw || !turn || !me || partIn(me, turn) !== 'picker')
        return { status: 'not_picker' };
      if (turn.pick) return { status: 'taken' };
      const pick = this.pickOf(turn, userId, dto);
      if (typeof pick === 'string') return { status: 'refused', reason: pick };
      const next = { ...turn, pick };
      if (await this.store.casTurn(matchId, raw, next)) {
        await this.enterAct(ctx, ctx.meta.phaseSeq, next);
        return { status: 'picked' };
      }
    }
    return { status: 'late' };
  }

  /** A teammate of the actor types what they think the title is. */
  async guess(
    matchId: string,
    userId: string,
    dto: { turnIdx: number; text: string },
  ): Promise<AflamGuessResult> {
    const ctx = await this.running(matchId);
    if (!this.inTurn(ctx, 'AFLAM_ACT', dto.turnIdx)) return { status: 'late' };
    const [me, turn] = await Promise.all([
      this.d.state.player(matchId, userId),
      this.store.turn(matchId, dto.turnIdx),
    ]);
    if (!turn?.pick || !me || partIn(me, turn) !== 'guesser')
      return { status: 'not_guesser' };
    const text = cleanText(dto.text);
    const problem = guessProblem(text, this.d.ayahIndex());
    if (problem) return { status: 'refused', reason: problem };
    if (judgeGuess(text, turn.pick)) {
      const won = await this.finish(
        ctx,
        ctx.meta.phaseSeq,
        turn,
        'guessed',
        userId,
      );
      return { status: won ? 'correct' : 'late' };
    }
    await this.d.emit(ctx, 'match:aflam_guessed', {
      turnIdx: dto.turnIdx,
      userId,
      text,
    });
    return { status: 'wrong' };
  }

  /**
   * The actor heard the title said aloud. `guesserId` names the teammate who
   * said it, when the actor tells.
   */
  async correct(
    matchId: string,
    userId: string,
    dto: { turnIdx: number; userId?: string },
  ): Promise<{ status: 'ok' | 'late' | 'not_actor' }> {
    const ctx = await this.running(matchId);
    if (!this.inTurn(ctx, 'AFLAM_ACT', dto.turnIdx)) return { status: 'late' };
    const turn = await this.store.turn(matchId, dto.turnIdx);
    if (!turn || turn.actorUserId !== userId) return { status: 'not_actor' };
    const guesser = dto.userId
      ? await this.d.state.player(matchId, dto.userId)
      : null;
    const guessedBy =
      guesser && partIn(guesser, turn) === 'guesser' ? guesser.userId : null;
    const won = await this.finish(
      ctx,
      ctx.meta.phaseSeq,
      turn,
      'guessed',
      guessedBy,
    );
    return { status: won ? 'ok' : 'late' };
  }

  /** The actor gives the title up. */
  async pass(
    matchId: string,
    userId: string,
    dto: { turnIdx: number },
  ): Promise<{ status: 'ok' | 'late' | 'not_actor' }> {
    const ctx = await this.running(matchId);
    if (!this.inTurn(ctx, 'AFLAM_ACT', dto.turnIdx)) return { status: 'late' };
    const turn = await this.store.turn(matchId, dto.turnIdx);
    if (!turn || turn.actorUserId !== userId) return { status: 'not_actor' };
    const won = await this.finish(ctx, ctx.meta.phaseSeq, turn, 'passed', null);
    return { status: won ? 'ok' : 'late' };
  }

  /**
   * The host puts a result right while it is on screen. The result is shown
   * again, corrected, and its time starts over; a turn that was not played
   * has nothing to correct.
   */
  async override(
    matchId: string,
    hostId: string,
    dto: { turnIdx: number; guessed: boolean },
  ): Promise<{
    status: 'ok' | 'late' | 'unchanged';
    scores: [number, number];
  }> {
    const ctx = await this.running(matchId);
    if (ctx.meta.hostUserId !== hostId)
      throw new ForbiddenException(coded('NOT_HOST'));
    if (typeof dto.guessed !== 'boolean')
      throw this.bad('guessed must be a boolean');
    const scores = async () => scoresOf(await this.d.state.players(matchId));
    if (!this.inTurn(ctx, 'AFLAM_RESULT', dto.turnIdx))
      return { status: 'late', scores: await scores() };
    const turn = await this.store.turn(matchId, dto.turnIdx);
    if (!turn?.actorUserId || !turn.pick || turn.outcome === 'forfeit')
      throw this.bad('this turn was not played');
    if ((turn.outcome === 'guessed') === dto.guessed)
      return { status: 'unchanged', scores: await scores() };
    const won = await this.finish(
      ctx,
      ctx.meta.phaseSeq,
      turn,
      dto.guessed ? 'guessed' : 'timeout',
      dto.guessed ? turn.guessedBy : null,
      { overriddenBy: hostId },
    );
    return { status: won ? 'ok' : 'late', scores: await scores() };
  }

  // ─── Presence ─────────────────────────────────────────────────────

  /** Gives the microphone back to whoever the room has silenced. */
  async release(ctx: MatchContext): Promise<void> {
    const silenced = await this.d.rooms.silencedIn(ctx.meta.roomId);
    if (silenced) await this.d.rooms.unsilence(ctx.meta.roomId, silenced);
  }

  /** A socket dropped. `ctx` is the match after the engine paused it, if it did. */
  async onDisconnect(ctx: MatchContext, userId: string): Promise<void> {
    if (ctx.meta.phase === 'PAUSED') return this.release(ctx);
    if (ctx.meta.phase !== 'AFLAM_ACT') return;
    const turn = await this.store.turn(ctx.meta.id, ctx.meta.itemIdx);
    if (turn?.actorUserId !== userId) return;
    await this.d.scheduleActorCheck(
      { matchId: ctx.meta.id, userId, expectedSeq: ctx.meta.phaseSeq },
      AFLAM_MS.ACTOR_GRACE,
    );
  }

  /** The actor has been away for the grace period: the turn is given up. */
  async actorCheck(job: AflamActorJob): Promise<void> {
    const ctx = await this.d.state.context(job.matchId);
    if (
      !ctx ||
      ctx.meta.phase !== 'AFLAM_ACT' ||
      ctx.meta.phaseSeq !== job.expectedSeq
    )
      return;
    const actor = await this.d.state.player(job.matchId, job.userId);
    if (actor?.connected) return;
    const turn = await this.store.turn(job.matchId, ctx.meta.itemIdx);
    if (turn?.actorUserId !== job.userId) return;
    await this.finish(ctx, job.expectedSeq, turn, 'forfeit', null);
  }

  /** The side a player who came in after the start plays for, and their seat. */
  async seatNewcomer(matchId: string, userId: string): Promise<AflamTeam> {
    const players = await this.d.state.players(matchId);
    const teams: Record<string, AflamTeam> = {};
    for (const p of players)
      if (p.role === 'PLAYER' && p.userId !== userId && isAflamTeam(p.team))
        teams[p.userId] = p.team;
    await this.store.seat(matchId, userId);
    return smallerTeam(teams);
  }

  // ─── Snapshot ─────────────────────────────────────────────────────

  /**
   * The match as `userId` may see it. The title on stage is in it only for
   * the side that named it and for the actor, until the result shows.
   */
  async snapshot(ctx: MatchContext, userId?: string) {
    const m = ctx.meta;
    const id = m.id;
    const [players, info, turns, seq] = await Promise.all([
      this.d.state.players(id),
      this.store.info(id),
      this.store.turns(id),
      this.d.redis.get(this.d.state.key(id, 'seq')),
    ]);
    const turn = m.itemIdx >= 0 ? await this.store.turn(id, m.itemIdx) : null;
    const me = userId ? players.find((p) => p.userId === userId) : undefined;
    const part = me && turn ? partIn(me, turn) : 'watcher';
    const scores = scoresOf(players);
    const over = m.phase === 'PODIUM' || m.phase === 'ENDED';
    const winner = over
      ? winnerOf(scores, turns.length, ctx.rules.aflam.targetScore)
      : null;
    const titles = this.d.titles();
    const picking = m.phase === 'AFLAM_PICK' && !!turn && !turn.pick;
    const acting = m.phase === 'AFLAM_ACT' && !!turn?.pick;
    const knows = part === 'picker' || part === 'actor';
    return {
      matchId: id,
      phase: m.phase,
      phaseSeq: m.phaseSeq,
      questionSeq: 0,
      startedAt: m.phaseStartedAt,
      endsAt: m.phaseEndsAt,
      itemIdx: m.itemIdx,
      roundIdx: m.roundIdx,
      itemCount: m.itemCount,
      hostUserId: m.hostUserId,
      kind: m.kind,
      quizId: null,
      modeId: m.modeId,
      difficulty: m.difficulty,
      rules: ctx.rules,
      itemTimeMs: ctx.rules.aflam.actSeconds * 1000,
      item: null,
      reveal: null,
      myAnswer: null,
      answered: 0,
      picksUsed: [],
      myWager: 0,
      myLockedOut: false,
      leftApp: [],
      buzzWinner: null,
      myVote: null,
      finale: null,
      standings: aflamStandings(players, winner),
      teams: aflamTeams(players),
      players: players.map((p) => ({
        userId: p.userId,
        name: p.name,
        avatarUrl: p.avatarUrl,
        role: p.role,
        connected: p.connected,
        eliminated: p.eliminated,
        lives: null,
        team: p.team,
        isBot: p.isBot,
      })),
      pool: null,
      bingo: null,
      buckets: null,
      regions: null,
      image: null,
      mapAssetId: null,
      aflam: {
        firstTeam: info.first,
        targetScore: ctx.rules.aflam.targetScore,
        scores,
        winnerTeam: winner,
        myTeam: me?.role === 'PLAYER' ? me.team : null,
        myPart: turn ? part : null,
        turn: turn
          ? {
              turnIdx: turn.turnIdx,
              team: turn.team,
              actorUserId: turn.actorUserId,
              pickingTeam: opponentOf(turn.team),
            }
          : null,
        prepMs: acting ? AFLAM_MS.PREP : null,
        hint:
          acting && turn?.pick && ctx.rules.aflam.hints
            ? hintOf(turn.pick)
            : null,
        secret: acting && turn?.pick && knows ? this.secretOf(turn.pick) : null,
        suggestions:
          picking && turn && part === 'picker'
            ? {
                titles: turn.suggested
                  .map((titleId) => titles.byId(titleId))
                  .filter((t): t is AflamTitle => !!t)
                  .map(titleView),
                reshufflesLeft: Math.max(0, RESHUFFLE_LIMIT - turn.reshuffles),
              }
            : null,
        result:
          m.phase === 'AFLAM_RESULT' && turn?.outcome
            ? this.resultOf(turn)
            : null,
        turns,
      },
      seq: Number(seq),
      serverNow: Date.now(),
    };
  }
}
