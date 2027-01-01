import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Mode, Prisma } from '@prisma/client';
import type Redis from 'ioredis';
import { BOARD_FLAGS, shuffled } from '../../boards/boards';
import type { AyahIndex } from '../../content-policy/ayah';
import {
  DIFFERENCES,
  DIFF_FREEZE_MS,
  DIFF_READY_MS,
  diffMedia,
  diffPhoto,
  diffPhotos,
  hitSpot,
  pickPhotos,
} from '../../boards/differences';
import {
  DRAWER_POINTS_MAX,
  GUESS_LENGTH,
  SHEET_NUMBERS,
  SHEET_OPS,
  dealWords,
  drawTurns,
  drawWord,
  drawWords,
  guessPoints,
  inkSize,
  judgeDrawGuess,
  letterCounts,
  readInk,
  sheetOf,
  wordIn,
} from '../../boards/draw';
import {
  allTaken,
  canOpen,
  dealMemory,
  faceOf,
  openCard,
  tableView,
} from '../../boards/memory';
import { EYE_FREEZE_MS, dealEye } from '../../boards/quick-eye';
import type { FeatureFlagService } from '../../feature-flag/feature-flag.service';
import { GAME_SETS_FLAG, gameSet } from '../../games/sets';
import { coded, toLocale } from '../../i18n';
import type { MediaService } from '../../media/media.service';
import { localizeMode } from '../../mode/mode-i18n';
import {
  isBoardLength,
  withBoardLength,
  type BoardLength,
  type BoardRules,
  type ModeRules,
} from '../../mode/mode-rules';
import type { PrismaService } from '../../prisma/prisma.service';
import type { QuizDocument } from '../../quiz/quiz-document';
import type { RealtimeService } from '../../realtime/realtime.service';
import type { RoomService } from '../../room/room.service';
import { cleanText, guessProblem } from '../aflam/aflam-turns';
import type { MatchState } from '../match-state';
import {
  PHASE_MS,
  type MatchContext,
  type Phase,
  type PlayerState,
  type Standing,
} from '../match.types';
import {
  BoardState,
  type BoardRound,
  type DiffRound,
  type DrawRound,
  type MemoryRound,
} from './board-state';

/** What the engine that owns the match lends to the board phases. */
export interface BoardDeps {
  prisma: PrismaService;
  redis: Redis;
  flags: FeatureFlagService;
  state: MatchState;
  realtime: RealtimeService;
  rooms: RoomService;
  media: MediaService;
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
  /** To some of the players only: the word a player draws is told to nobody else. */
  emitTo: (
    ctx: MatchContext,
    userIds: string[],
    event: string,
    payload: Record<string, unknown>,
  ) => Promise<void>;
  ayahIndex: () => AyahIndex;
  abort: (ctx: MatchContext) => Promise<void>;
  /** The room's night, if this game is one of its four. */
  evening: (ctx: MatchContext, standings: Standing[]) => Promise<boolean>;
  finished: (
    matchId: string,
    results: Array<{ userId: string; score: number; rank: number; xp: number }>,
  ) => void;
}

export interface BoardStartOptions {
  length?: BoardLength;
  /** An extra set of the game; `null` is the game's own content whatever the room has picked. */
  set?: string | null;
  startingMs?: number;
}

/** A move: the picture tapped, the place tapped on a photo, the card turned over, or a guess. */
export interface BoardMove {
  /** The board it is meant for: a tap that arrives after its board is late. */
  round: number;
  symbol?: string;
  x?: number;
  y?: number;
  card?: number;
  text?: string;
}

export type BoardMoveResult =
  /** It counts. */
  | { status: 'right'; spot?: number }
  /** It does not, and the player waits. */
  | { status: 'wrong'; freezeMs: number }
  | { status: 'frozen'; freezeMs: number }
  /** A change somebody has already found. */
  | { status: 'taken' }
  /** Memory: the card is open. */
  | { status: 'open'; pair: boolean | null }
  /** Draw and guess: a letter or two off, or a text the room is not shown. */
  | { status: 'close' | 'refused' }
  | { status: 'late' | 'not_player' | 'not_your_turn' | 'not_allowed' };

/** What the player who draws sends: lines, the last one back, or a clean sheet. */
export interface BoardInk {
  round: number;
  lines?: unknown;
  undo?: unknown;
  clear?: unknown;
}

export type DrawTurnAction = 'change' | 'skip';

/** The boards in a row nobody touches before the game is given up. */
const IDLE_LIMIT = 4;
/** The countdown before a paused match goes on. */
const RESUME_MS = 5000;
const MIN_PLAYERS = 2;

/** No question is asked; the engine's context still carries a document. */
const NO_QUIZ: QuizDocument = {
  version: 1,
  format: 'MULTIPLE_CHOICE',
  settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
  items: [],
};

/** Players by points; equal points share a place. */
export function boardStandings(
  players: PlayerState[],
  scores: Record<string, number>,
): Standing[] {
  const score = (p: PlayerState) => scores[p.userId] ?? 0;
  const playing = players.filter((p) => p.role === 'PLAYER');
  return [...playing]
    .sort((a, b) => score(b) - score(a) || a.joinedAtItem - b.joinedAtItem)
    .map((p) => ({
      userId: p.userId,
      name: p.name,
      avatarUrl: p.avatarUrl,
      score: score(p),
      rank: 1 + playing.filter((o) => score(o) > score(p)).length,
      team: null,
      streak: 0,
      eliminated: false,
      isBot: p.isBot,
    }));
}

/** Everyone who stayed takes something; points and the win add to it. */
export const boardXp = (score: number, won: boolean): number =>
  Math.min(100, 5 + score * 4 + (won ? 15 : 0));

/** The next seat after `last` whose player is here. */
export function nextInTurn(
  order: string[],
  players: PlayerState[],
  last: string | null,
): string | null {
  const here = new Set(
    players
      .filter((p) => p.role === 'PLAYER' && p.connected)
      .map((p) => p.userId),
  );
  const from = last ? order.indexOf(last) + 1 : 0;
  for (let i = 0; i < order.length; i++) {
    const id = order[(from + i) % order.length];
    if (here.has(id)) return id;
  }
  return null;
}

/**
 * The phases of a match with no quiz: BOARD_PLAY (a deal, a photo, a turn) and
 * BOARD_RESULT, until the game is over. `MatchEngine` owns the match and calls
 * in here; every transition goes through its `enter`, and every move through
 * the board's compare-and-set, so the server's clock says whose tap was first.
 */
export class BoardEngine {
  private readonly store: BoardState;

  constructor(private readonly d: BoardDeps) {
    this.store = new BoardState(d.redis);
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
    opts: BoardStartOptions,
  ): Promise<{ matchId: string }> {
    const { prisma, rooms, flags } = this.d;
    if (!flags.isExplicitlyEnabled(BOARD_FLAGS[modeRules.board!.game]))
      throw new ForbiddenException(coded('BOARD_OFF'));
    if (opts.length !== undefined && !isBoardLength(opts.length))
      throw this.bad('length must be SHORT, NORMAL or LONG');
    const settings = rooms.settingsOf(room);
    const rules = withBoardLength(
      modeRules,
      opts.length ?? settings.nextBoardLength,
    );
    const board = rules.board!;
    const sets = flags.isExplicitlyEnabled(GAME_SETS_FLAG);
    const set = sets
      ? gameSet(
          board.game,
          opts.set === undefined ? settings.nextGameSet : opts.set,
        )
      : undefined;
    if (opts.set && !set) throw new ForbiddenException(coded('BOARD_OFF'));
    // The host's plan opens a set to the whole room, as it does a premium pack.
    if (set && !(await rooms.hostHasPremiumPacks(hostUserId)))
      throw new ForbiddenException(coded('PREMIUM_REQUIRED'));

    const members = await prisma.roomMember.findMany({
      where: { roomId, leftAt: null, role: { not: 'SPECTATOR' } },
      orderBy: { joinedAt: 'asc' },
      include: { user: { select: { id: true, name: true, avatarUrl: true } } },
    });
    const connected = await rooms.connectedSet(roomId);
    if (members.filter((m) => connected.has(m.userId)).length < MIN_PLAYERS)
      throw new BadRequestException(coded('BOARD_PLAYERS'));
    const players: PlayerState[] = members.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      avatarUrl: m.user.avatarUrl,
      role: 'PLAYER',
      team: null,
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
    const first = await this.firstRound(
      board,
      players.map((p) => p.userId),
      set?.key,
    );
    const lang = toLocale(settings.lang);

    const match = await prisma.match.create({
      data: {
        roomId,
        quizVersion: 0,
        modeId: mode.id,
        kind: 'ROOM',
        difficulty: 'MEDIUM',
        rules: rules as unknown as Prisma.InputJsonValue,
        itemOrder: [],
        status: 'RUNNING',
        startedAt: new Date(),
        players: { create: players.map((p) => ({ userId: p.userId })) },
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
        difficulty: 'MEDIUM',
        hostVoice: settings.hostVoice,
        hostUserId,
        // Only the photos and the drawings are counted; the other games take as long as they take.
        itemCount:
          first.game === 'spot-the-difference'
            ? board.target
            : first.game === 'draw-and-guess'
              ? first.words.length
              : 0,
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
    await this.store.init(match.id, first);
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
      difficulty: 'MEDIUM',
      players: boardStandings(players, {}),
      itemTimeMs: board.playSeconds * 1000,
      hostUserId,
      finale: false,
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

  /** What the match is dealt at the start: a board that `begin` has still to open. */
  private async firstRound(
    board: BoardRules,
    userIds: string[],
    set?: string,
  ): Promise<BoardRound> {
    const base = {
      idx: -1,
      epoch: -1,
      done: true,
      touched: true,
      idle: 0,
      scores: {},
    };
    switch (board.game) {
      case 'quick-eye':
        return {
          ...base,
          game: board.game,
          deal: dealEye(this.d.rng),
          winner: null,
        };
      case 'spot-the-difference': {
        const photos = pickPhotos(
          board.target,
          await this.seenBy(board.game, userIds),
          this.d.rng,
          diffPhotos(set),
        );
        // A server with no photos has no such game to play.
        if (photos.length < board.target)
          throw new ForbiddenException(coded('BOARD_OFF'));
        return {
          ...base,
          game: board.game,
          photos: photos.map((p) => p.id),
          found: {},
        };
      }
      case 'memory-pairs':
        return {
          ...base,
          game: board.game,
          table: dealMemory(board.target, this.d.rng),
          turn: null,
          order: userIds,
          pair: false,
        };
      case 'draw-and-guess': {
        const pool = drawWords(set);
        if (!pool.length) throw new ForbiddenException(coded('BOARD_OFF'));
        const words = dealWords(
          drawTurns(board.target, userIds.length),
          userIds.length,
          await this.seenBy(board.game, userIds),
          this.d.rng,
          pool,
        );
        return {
          ...base,
          game: board.game,
          words,
          word: words[0][0],
          changed: false,
          drawer: null,
          order: shuffled(userIds, this.d.rng),
          guessed: {},
        };
      }
    }
  }

  /** How many of these players have met each photo, alone or in a room. */
  private async seenBy(
    game: string,
    userIds: string[],
  ): Promise<Map<string, number>> {
    const rows = await this.d.prisma.boardSeen.groupBy({
      by: ['itemId'],
      where: { game, userId: { in: userIds } },
      _count: { itemId: true },
    });
    return new Map(rows.map((r) => [r.itemId, r._count.itemId]));
  }

  // ─── Phase machine ────────────────────────────────────────────────

  /** The timer of a phase ran out. PODIUM and PAUSED stay with the match engine. */
  async advance(ctx: MatchContext, expectedSeq: number): Promise<void> {
    switch (ctx.meta.phase) {
      // The start of the match, or the countdown after a pause.
      case 'STARTING':
      case 'BOARD_RESULT':
        return this.next(ctx, expectedSeq);
      case 'BOARD_PLAY': {
        const round = await this.store.change(ctx.meta.id, (r) =>
          r.idx === ctx.meta.itemIdx && !r.done ? { ...r, done: true } : null,
        );
        return this.showResult(
          ctx,
          expectedSeq,
          round ?? (await this.store.round(ctx.meta.id)),
        );
      }
      default:
        return;
    }
  }

  /** A paused match goes on after a short countdown, on the board it stopped at. */
  async resume(ctx: MatchContext): Promise<void> {
    await this.d.enter(
      ctx,
      ctx.meta.phaseSeq,
      'STARTING',
      RESUME_MS,
      ctx.meta.itemIdx,
      ctx.meta.roundIdx,
    );
  }

  private isOver(ctx: MatchContext, r: BoardRound): boolean {
    const { target } = ctx.rules.board!;
    switch (r.game) {
      case 'quick-eye':
        return Object.values(r.scores).some((s) => s >= target);
      case 'spot-the-difference':
        return r.idx + 1 >= r.photos.length;
      case 'memory-pairs':
        return allTaken(r.table);
      case 'draw-and-guess':
        return r.idx + 1 >= r.words.length;
    }
  }

  private async next(ctx: MatchContext, expectedSeq: number): Promise<void> {
    const id = ctx.meta.id;
    const [round, players] = await Promise.all([
      this.store.round(id),
      this.d.state.players(id),
    ]);
    if (!round) return this.d.abort(ctx);
    if (round.done && this.isOver(ctx, round))
      return this.podium(ctx, expectedSeq, round);
    // A room that left the game running is not played for ever.
    if (round.idle >= IDLE_LIMIT) return this.d.abort(ctx);
    const opened = await this.store.change(id, (r) =>
      r.epoch >= expectedSeq ? null : this.open(r, players, expectedSeq),
    );
    const now = opened ?? (await this.store.round(id));
    if (!now || now.epoch !== expectedSeq) return;
    if (now.game === 'memory-pairs' && !now.turn) return this.d.abort(ctx);
    if (now.game === 'draw-and-guess') {
      if (!now.drawer) return this.d.abort(ctx);
      // A drawing that a pause cut short is still on the sheet.
      if (opened && (round.done || now.drawer !== (round as DrawRound).drawer))
        await this.store.openInk(id, now.idx, {
          drawer: now.drawer,
          word: now.word,
        });
    }
    const readyMs = now.game === 'spot-the-difference' ? DIFF_READY_MS : 0;
    const seq = await this.d.enter(
      ctx,
      expectedSeq,
      'BOARD_PLAY',
      readyMs + ctx.rules.board!.playSeconds * 1000,
      now.idx,
      0,
      { board: { ...(await this.view(ctx, now)), readyMs } },
    );
    if (!seq) return;
    if (now.game === 'draw-and-guess') await this.tellDrawer(ctx, now);
    await this.store.touch(id);
    await this.d.rooms.setCurrentMatch(ctx.meta.roomId, id);
  }

  /** The board after `r`, or `r` itself dealt again when a pause cut it short. */
  private open(
    r: BoardRound,
    players: PlayerState[],
    epoch: number,
  ): BoardRound {
    const base = {
      idx: r.done ? r.idx + 1 : r.idx,
      epoch,
      done: false,
      touched: false,
    };
    switch (r.game) {
      case 'quick-eye':
        return {
          ...r,
          ...base,
          deal: dealEye(this.d.rng, r.deal.shared),
          winner: null,
        };
      case 'spot-the-difference':
        return { ...r, ...base, found: r.done ? {} : r.found };
      case 'draw-and-guess': {
        const order = this.seats(r.order, players);
        const stays =
          !r.done &&
          r.drawer !== null &&
          players.some((p) => p.userId === r.drawer && p.connected);
        if (stays) return { ...r, ...base, order };
        return {
          ...r,
          ...base,
          order,
          drawer: nextInTurn(order, players, r.drawer),
          // Somebody may have seen the word of a turn that was cut short.
          word: r.words[base.idx][r.done ? 0 : 1],
          changed: !r.done,
          guessed: {},
        };
      }
      case 'memory-pairs': {
        const order = this.seats(r.order, players);
        // A pair plays again, as does a turn that a pause cut short.
        const stays =
          r.turn !== null &&
          (r.pair || !r.done) &&
          players.some((p) => p.userId === r.turn && p.connected);
        return {
          ...r,
          ...base,
          order,
          turn: stays ? r.turn : nextInTurn(order, players, r.turn),
          table: { ...r.table, open: [] },
          pair: false,
        };
      }
    }
  }

  /** The seats in their order, with those who came since at the end. */
  private seats(order: string[], players: PlayerState[]): string[] {
    return [
      ...order,
      ...players
        .filter((p) => p.role === 'PLAYER' && !order.includes(p.userId))
        .map((p) => p.userId),
    ];
  }

  private wordOf(ctx: MatchContext, r: DrawRound): string {
    const word = drawWord(r.word);
    return word ? wordIn(word, toLocale(ctx.meta.lang)) : '';
  }

  private async tellDrawer(ctx: MatchContext, r: DrawRound) {
    if (!r.drawer) return;
    await this.d.emitTo(ctx, [r.drawer], 'match:draw_word', {
      round: r.idx,
      word: this.wordOf(ctx, r),
      canChange: !r.changed,
    });
  }

  /** The board as everyone may see it: nothing here gives an answer away. */
  private async view(ctx: MatchContext, r: BoardRound) {
    const base = { game: r.game, round: r.idx, scores: r.scores };
    switch (r.game) {
      case 'quick-eye':
        return { ...base, cards: r.deal.cards };
      case 'spot-the-difference':
        return { ...base, ...(await this.photoView(r)) };
      case 'memory-pairs':
        return { ...base, turn: r.turn, ...tableView(r.table) };
      case 'draw-and-guess':
        return {
          ...base,
          drawer: r.drawer,
          turns: r.words.length,
          letters: letterCounts(this.wordOf(ctx, r)),
          guessed: r.guessed,
        };
    }
  }

  private async photoView(r: DiffRound) {
    const photo = diffPhoto(r.photos[Math.max(0, r.idx)]);
    return {
      photo: photo && {
        id: photo.id,
        width: photo.width,
        height: photo.height,
        alt: photo.alt,
        media: await this.d.media.manifestFor({
          ...NO_QUIZ,
          media: diffMedia(photo),
        }),
      },
      total: DIFFERENCES,
      photos: r.photos.length,
      found: Object.entries(r.found).map(([spot, userId]) => ({
        spot: Number(spot),
        userId,
        ...photo?.spots[Number(spot)],
      })),
    };
  }

  /** What a finished board adds to its view: the answer, and who had it. */
  private outcome(ctx: MatchContext, r: BoardRound) {
    switch (r.game) {
      case 'quick-eye':
        return { shared: r.deal.shared, winner: r.winner };
      case 'spot-the-difference':
        return { spots: diffPhoto(r.photos[Math.max(0, r.idx)])?.spots ?? [] };
      case 'memory-pairs':
        return { pair: r.pair };
      case 'draw-and-guess':
        return { word: this.wordOf(ctx, r) };
    }
  }

  private async showResult(
    ctx: MatchContext,
    expectedSeq: number,
    round: BoardRound | null,
  ): Promise<void> {
    if (!round) return this.d.abort(ctx);
    const id = ctx.meta.id;
    const seq = await this.d.enter(
      ctx,
      expectedSeq,
      'BOARD_RESULT',
      ctx.rules.board!.resultSeconds * 1000,
      round.idx,
      0,
      {
        board: {
          ...(await this.view(ctx, round)),
          ...this.outcome(ctx, round),
        },
      },
    );
    if (!seq) return;
    await this.store.change(id, (r) => ({
      ...r,
      idle: r.touched ? 0 : r.idle + 1,
    }));
    await this.saveScores(id, round.scores);
  }

  /** The players' own records follow the board's points. */
  private async saveScores(id: string, scores: Record<string, number>) {
    for (const p of await this.d.state.players(id)) {
      const score = scores[p.userId] ?? 0;
      if (p.score !== score)
        await this.d.state.updatePlayer(id, p.userId, {
          score,
          correct: score,
        });
    }
  }

  private async podium(
    ctx: MatchContext,
    expectedSeq: number,
    round: BoardRound,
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
    const players = await this.d.state.players(id);
    const standings = boardStandings(players, round.scores);
    const top = standings[0]?.score ?? 0;
    const xpBy = new Map(
      standings.map((s) => [
        s.userId,
        boardXp(s.score, top > 0 && s.rank === 1),
      ]),
    );
    await prisma.$transaction([
      ...standings.map((s) =>
        prisma.matchPlayer.updateMany({
          where: { matchId: id, userId: s.userId },
          data: {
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
    const met =
      round.game === 'spot-the-difference'
        ? round.photos
        : round.game === 'draw-and-guess'
          ? [...new Set(round.words.slice(0, round.idx + 1).flat())]
          : [];
    if (met.length)
      await prisma.boardSeen.createMany({
        data: standings.flatMap((s) =>
          met.map((itemId) => ({
            userId: s.userId,
            game: round.game,
            itemId,
          })),
        ),
        skipDuplicates: true,
      });
    await this.d.rooms.setCurrentMatch(ctx.meta.roomId, null);
    await this.d.rooms.setStatus(ctx.meta.roomId, 'OPEN');
    for (const p of players)
      await this.d.realtime.setPresence(p.userId, {
        status: 'in_room',
        roomId: ctx.meta.roomId,
      });
    await this.d.emit(ctx, 'match:podium', {
      standings,
      teams: null,
      awards: [],
      xp: Object.fromEntries(xpBy),
      recapPending: false,
    });
    await this.d.evening(ctx, standings);
    this.d.finished(
      id,
      standings.map((s) => ({
        userId: s.userId,
        score: s.score,
        rank: s.rank,
        xp: xpBy.get(s.userId) ?? 0,
      })),
    );
  }

  // ─── Moves ────────────────────────────────────────────────────────

  async move(
    matchId: string,
    userId: string,
    move: BoardMove,
  ): Promise<BoardMoveResult> {
    const ctx = await this.d.state.context(matchId);
    if (!ctx?.rules.board)
      throw new NotFoundException(coded('MATCH_NOT_FOUND'));
    if (ctx.meta.phase !== 'BOARD_PLAY' || ctx.meta.itemIdx !== move.round)
      return { status: 'late' };
    const me = await this.d.state.player(matchId, userId);
    if (me?.role !== 'PLAYER') return { status: 'not_player' };
    switch (ctx.rules.board.game) {
      case 'quick-eye':
        return this.tapPicture(ctx, userId, move);
      case 'spot-the-difference':
        return this.tapPhoto(ctx, userId, move);
      case 'memory-pairs':
        return this.turnCard(ctx, userId, move);
      case 'draw-and-guess':
        return this.guess(ctx, userId, move);
    }
  }

  private async miss(
    ctx: MatchContext,
    userId: string,
    freezeMs: number,
  ): Promise<BoardMoveResult> {
    await this.store.freeze(ctx.meta.id, userId, freezeMs);
    await this.store.change(ctx.meta.id, (r) =>
      r.touched ? null : { ...r, touched: true },
    );
    await this.d.emit(ctx, 'match:board_move', {
      round: ctx.meta.itemIdx,
      userId,
      kind: 'miss',
      freezeMs,
    });
    return { status: 'wrong', freezeMs };
  }

  /** Quick Eye: the first right tap takes the point and closes the deal. */
  private async tapPicture(
    ctx: MatchContext,
    userId: string,
    move: BoardMove,
  ): Promise<BoardMoveResult> {
    const id = ctx.meta.id;
    if (typeof move.symbol !== 'string') throw this.bad('symbol required');
    const waits = await this.store.frozenFor(id, userId);
    if (waits) return { status: 'frozen', freezeMs: waits };
    const round = await this.store.round(id);
    if (round?.game !== 'quick-eye' || round.idx !== move.round || round.done)
      return { status: 'late' };
    if (move.symbol !== round.deal.shared)
      return this.miss(ctx, userId, EYE_FREEZE_MS);
    const won = await this.store.change(id, (r) =>
      r.game === 'quick-eye' && r.idx === move.round && !r.done
        ? {
            ...r,
            done: true,
            touched: true,
            winner: userId,
            scores: { ...r.scores, [userId]: (r.scores[userId] ?? 0) + 1 },
          }
        : null,
    );
    if (!won) return { status: 'late' };
    await this.showResult(ctx, ctx.meta.phaseSeq, won);
    return { status: 'right' };
  }

  /** Spot the difference: a change belongs to the first who taps it. */
  private async tapPhoto(
    ctx: MatchContext,
    userId: string,
    move: BoardMove,
  ): Promise<BoardMoveResult> {
    const id = ctx.meta.id;
    const { x, y } = move;
    const inside = (v: unknown): v is number =>
      typeof v === 'number' && v >= 0 && v <= 1;
    if (!inside(x) || !inside(y)) throw this.bad('x and y must be from 0 to 1');
    if (Date.now() < ctx.meta.phaseStartedAt + DIFF_READY_MS)
      return { status: 'not_allowed' };
    const waits = await this.store.frozenFor(id, userId);
    if (waits) return { status: 'frozen', freezeMs: waits };
    const before = await this.store.round(id);
    if (before?.game !== 'spot-the-difference' || before.idx !== move.round)
      return { status: 'late' };
    const photo = diffPhoto(before.photos[before.idx]);
    if (!photo) return { status: 'late' };
    const spot = hitSpot(photo, { x, y });
    if (spot === null) return this.miss(ctx, userId, DIFF_FREEZE_MS);
    if (spot in before.found) return { status: 'taken' };
    const after = await this.store.change(id, (r) => {
      if (
        r.game !== 'spot-the-difference' ||
        r.idx !== move.round ||
        r.done ||
        spot in r.found
      )
        return null;
      const found = { ...r.found, [spot]: userId };
      return {
        ...r,
        found,
        touched: true,
        done: Object.keys(found).length === photo.spots.length,
        scores: { ...r.scores, [userId]: (r.scores[userId] ?? 0) + 1 },
      };
    });
    if (after?.game !== 'spot-the-difference') return { status: 'taken' };
    await this.d.emit(ctx, 'match:board_move', {
      round: after.idx,
      userId,
      kind: 'found',
      spot: { spot, userId, ...photo.spots[spot] },
      left: photo.spots.length - Object.keys(after.found).length,
      scores: after.scores,
    });
    if (after.done) await this.showResult(ctx, ctx.meta.phaseSeq, after);
    return { status: 'right', spot };
  }

  /** Memory: the player whose turn it is turns a card over; the second one ends the turn. */
  private async turnCard(
    ctx: MatchContext,
    userId: string,
    move: BoardMove,
  ): Promise<BoardMoveResult> {
    const id = ctx.meta.id;
    let refused: 'late' | 'not_your_turn' | 'not_allowed' = 'late';
    let pair: boolean | null = null;
    const after = await this.store.change(id, (r) => {
      refused = 'late';
      if (r.game !== 'memory-pairs' || r.idx !== move.round || r.done)
        return null;
      if (r.turn !== userId) {
        refused = 'not_your_turn';
        return null;
      }
      if (!canOpen(r.table, move.card)) {
        refused = 'not_allowed';
        return null;
      }
      const opened = openCard(r.table, move.card, userId);
      pair = opened.pair;
      return {
        ...r,
        table: opened.table,
        touched: true,
        done: opened.pair !== null,
        pair: opened.pair === true,
        scores: opened.pair
          ? { ...r.scores, [userId]: (r.scores[userId] ?? 0) + 1 }
          : r.scores,
      };
    });
    if (!after) return { status: refused };
    const card = move.card as number;
    await this.d.emit(ctx, 'match:board_move', {
      round: after.idx,
      userId,
      kind: 'open',
      card,
      face: faceOf((after as MemoryRound).table.cards[card]),
    });
    if (after.done) await this.showResult(ctx, ctx.meta.phaseSeq, after);
    return { status: 'open', pair };
  }

  // ─── Draw and guess ───────────────────────────────────────────────

  /** Everyone who is here and still guessing. */
  private guessers(r: DrawRound, players: PlayerState[]): PlayerState[] {
    return players.filter(
      (p) =>
        p.role === 'PLAYER' &&
        p.connected &&
        p.userId !== r.drawer &&
        !(p.userId in r.guessed),
    );
  }

  /** A guess: the word takes points, a near miss is told to its player alone. */
  private async guess(
    ctx: MatchContext,
    userId: string,
    move: BoardMove,
  ): Promise<BoardMoveResult> {
    const id = ctx.meta.id;
    const text = cleanText(move.text);
    if (!text) throw this.bad('text required');
    if (text.length > GUESS_LENGTH) return { status: 'refused' };
    const before = await this.store.round(id);
    if (
      before?.game !== 'draw-and-guess' ||
      before.idx !== move.round ||
      before.done
    )
      return { status: 'late' };
    const word = drawWord(before.word);
    if (!word) return { status: 'late' };
    if (before.drawer === userId || userId in before.guessed)
      return { status: 'not_allowed' };
    const verdict = judgeDrawGuess(text, word);
    if (verdict === 'close') return { status: 'close' };
    if (verdict === 'wrong') {
      if (guessProblem(text, this.d.ayahIndex())) return { status: 'refused' };
      await this.d.emit(ctx, 'match:board_move', {
        round: before.idx,
        userId,
        kind: 'guess',
        text,
      });
      return { status: 'wrong', freezeMs: 0 };
    }
    const players = await this.d.state.players(id);
    const after = await this.store.change(id, (r) => {
      if (
        r.game !== 'draw-and-guess' ||
        r.idx !== move.round ||
        r.word !== before.word ||
        r.done ||
        userId in r.guessed
      )
        return null;
      const had = Object.keys(r.guessed).length;
      const scores = { ...r.scores };
      scores[userId] = (scores[userId] ?? 0) + guessPoints(had);
      if (r.drawer && had < DRAWER_POINTS_MAX)
        scores[r.drawer] = (scores[r.drawer] ?? 0) + 1;
      const next: DrawRound = {
        ...r,
        scores,
        touched: true,
        guessed: { ...r.guessed, [userId]: guessPoints(had) },
      };
      return { ...next, done: !this.guessers(next, players).length };
    });
    if (after?.game !== 'draw-and-guess') return { status: 'late' };
    await this.d.emit(ctx, 'match:board_move', {
      round: after.idx,
      userId,
      kind: 'guessed',
      points: after.guessed[userId],
      scores: after.scores,
    });
    if (after.done) await this.showResult(ctx, ctx.meta.phaseSeq, after);
    else
      await this.d.emitTo(ctx, [userId], 'match:draw_word', {
        round: after.idx,
        word: this.wordOf(ctx, after),
        canChange: false,
      });
    return { status: 'right' };
  }

  /** The drawing in play, or why this player cannot touch it. */
  private async drawingNow(matchId: string, round: number) {
    const ctx = await this.d.state.context(matchId);
    if (ctx?.rules.board?.game !== 'draw-and-guess')
      throw new NotFoundException(coded('MATCH_NOT_FOUND'));
    const r = await this.store.round(matchId);
    const open =
      ctx.meta.phase === 'BOARD_PLAY' &&
      r?.game === 'draw-and-guess' &&
      r.idx === round &&
      !r.done;
    return { ctx, r: open ? r : null };
  }

  /** More of the drawing, from the player whose turn it is. */
  async draw(
    matchId: string,
    userId: string,
    ink: BoardInk,
  ): Promise<{ status: 'ok' | 'late' | 'not_your_turn' | 'full' }> {
    const op = readInk(ink);
    if (!op) throw this.bad('lines, undo or clear required');
    const { ctx, r } = await this.drawingNow(matchId, ink.round);
    if (!r) return { status: 'late' };
    if (r.drawer !== userId) return { status: 'not_your_turn' };
    const added = await this.store.addInk(matchId, r.idx, op, inkSize(op), {
      ops: SHEET_OPS,
      numbers: SHEET_NUMBERS,
    });
    if (!added) return { status: 'full' };
    if (!r.touched)
      await this.store.change(matchId, (x) =>
        x.touched || x.idx !== r.idx ? null : { ...x, touched: true },
      );
    await this.d.emit(ctx, 'match:drawn', { round: r.idx, ...op });
    return { status: 'ok' };
  }

  /**
   * `change`: another word, once, for a player who has drawn nothing yet.
   * `skip`: that player or the host ends the turn.
   */
  async drawTurn(
    matchId: string,
    userId: string,
    dto: { round: number; action: DrawTurnAction },
  ): Promise<{ status: 'ok' | 'late' | 'not_your_turn' | 'not_allowed' }> {
    const { ctx, r } = await this.drawingNow(matchId, dto.round);
    if (!r) return { status: 'late' };
    const draws = r.drawer === userId;
    if (!draws && (dto.action !== 'skip' || ctx.meta.hostUserId !== userId))
      return { status: 'not_your_turn' };
    if (dto.action === 'skip') {
      const ended = await this.store.change(matchId, (x) =>
        x.idx === r.idx && !x.done ? { ...x, done: true, touched: true } : null,
      );
      if (!ended) return { status: 'late' };
      await this.showResult(ctx, ctx.meta.phaseSeq, ended);
      return { status: 'ok' };
    }
    if ((await this.store.ink(matchId, r.idx)).length)
      return { status: 'not_allowed' };
    const changed = await this.store.change(matchId, (x) =>
      x.game === 'draw-and-guess' &&
      x.idx === r.idx &&
      !x.done &&
      !x.changed &&
      !Object.keys(x.guessed).length
        ? { ...x, changed: true, word: x.words[x.idx][1] }
        : null,
    );
    if (changed?.game !== 'draw-and-guess') return { status: 'not_allowed' };
    await this.store.openInk(matchId, r.idx, {
      drawer: userId,
      word: changed.word,
    });
    await this.d.emit(ctx, 'match:board_move', {
      round: r.idx,
      userId,
      kind: 'changed',
      letters: letterCounts(this.wordOf(ctx, changed)),
    });
    await this.tellDrawer(ctx, changed);
    return { status: 'ok' };
  }

  /** A player who left may have been the last one still guessing. */
  async onDisconnect(ctx: MatchContext): Promise<void> {
    const { r } = await this.drawingNow(ctx.meta.id, ctx.meta.itemIdx);
    if (!r || !Object.keys(r.guessed).length) return;
    if (this.guessers(r, await this.d.state.players(ctx.meta.id)).length)
      return;
    const ended = await this.store.change(ctx.meta.id, (x) =>
      x.idx === r.idx && !x.done ? { ...x, done: true } : null,
    );
    if (ended) await this.showResult(ctx, ctx.meta.phaseSeq, ended);
  }

  /** What only some may know of a drawing, for a player who joins again. */
  private async sheetFor(ctx: MatchContext, r: DrawRound, userId?: string) {
    const ops = await this.store.ink(ctx.meta.id, r.idx);
    const draws = userId !== undefined && r.drawer === userId;
    return {
      lines: sheetOf(ops),
      ...((draws || (userId && userId in r.guessed)) && {
        word: this.wordOf(ctx, r),
      }),
      ...(draws && {
        canChange: !r.changed && !ops.length && !Object.keys(r.guessed).length,
      }),
    };
  }

  // ─── Snapshot ─────────────────────────────────────────────────────

  /** The match as a player who joins again finds it. */
  async snapshot(ctx: MatchContext, userId?: string) {
    const m = ctx.meta;
    const id = m.id;
    const [players, round, seq, waits] = await Promise.all([
      this.d.state.players(id),
      this.store.round(id),
      this.d.redis.get(this.d.state.key(id, 'seq')),
      userId ? this.store.frozenFor(id, userId) : 0,
    ]);
    const shown =
      round && round.idx >= 0
        ? {
            ...(await this.view(ctx, round)),
            ...(round.game === 'draw-and-guess' &&
              (await this.sheetFor(ctx, round, userId))),
            ...(m.phase === 'BOARD_RESULT' && this.outcome(ctx, round)),
            readyMs: round.game === 'spot-the-difference' ? DIFF_READY_MS : 0,
          }
        : null;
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
      itemTimeMs: ctx.rules.board!.playSeconds * 1000,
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
      standings: boardStandings(players, round?.scores ?? {}),
      players: players.map((p) => ({
        userId: p.userId,
        name: p.name,
        avatarUrl: p.avatarUrl,
        role: p.role,
        connected: p.connected,
        eliminated: p.eliminated,
        lives: null,
        team: null,
        isBot: p.isBot,
      })),
      pool: null,
      bingo: null,
      buckets: null,
      regions: null,
      image: null,
      mapAssetId: null,
      board: shown,
      myFreezeMs: waits,
      seq: Number(seq),
      serverNow: Date.now(),
    };
  }
}
