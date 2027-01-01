import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type ScoreDare } from '@prisma/client';
import { randomUUID } from 'crypto';
import type Redis from 'ioredis';
import { DareStore } from '../dares/dare.store';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { GAME_SETS_FLAG, gameSet } from '../games/sets';
import { GamificationService } from '../gamification/gamification.service';
import { coded } from '../i18n';
import { MediaService } from '../media/media.service';
import { BOARD_GAMES, type BoardGame } from '../mode/mode-rules';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { EntitlementService } from '../subscription/entitlement.service';
import { hashKey, keysFor } from '../answer-match/normalize';
import { BOARD_FLAGS } from './boards';
import {
  DIFFERENCES,
  DIFF_FREEZE_MS,
  DIFF_SOLO_MS,
  diffMedia,
  diffPhoto,
  diffPhotos,
  diffPoints,
  hitSpot,
  type DiffPhoto,
} from './differences';
import {
  DOODLE_CREDIT,
  DOODLE_MS,
  DOODLE_SIDE,
  dealDoodles,
  doodlePoints,
  doodles,
  drawWord,
  judgeDrawGuess,
  letterCounts,
  type DrawWord,
} from './draw';
import {
  MEMORY_SOLO_PAIRS,
  allTaken,
  canOpen,
  dealMemory,
  faceOf,
  memoryPoints,
  openCard,
  tableView,
  type MemoryTable,
} from './memory';
import {
  EYE_FREEZE_MS,
  EYE_SOLO_MS,
  dealEyeRun,
  scoreEyeRun,
  type EyeDeal,
} from './quick-eye';
import type { BoardMoveDto, FinishBoardDto } from './dto/boards.dto';

/** A game left open this long is gone. */
const TTL_S = 3600;
/** The photos have this long to load before the clock starts without them. */
const LOADING_MS = 20_000;
/** What a tap may be ahead of the server's clock, by a slow answer on the way. */
const LATE_MS = 3000;
/** Nobody sees a doodle and names it faster than this. */
const FASTEST_NAME_MS = 600;
/** Games a day that give XP; after them the score still counts. */
const XP_GAMES_A_DAY = 12;
const DAY_MS = 86_400_000;

interface PlayBase {
  userId: string;
  createdAt: number;
  /** Set once the game is scored: finishing twice answers the same. */
  result?: BoardResult;
  /** The extra set it is dealt from. */
  set?: string;
  /** The dare whose round this is. */
  dare?: Pick<ScoreDare, 'id' | 'code' | 'userId' | 'score' | 'expiresAt'>;
}

type Play = PlayBase &
  (
    | { game: 'quick-eye'; deals: EyeDeal[] }
    | {
        game: 'spot-the-difference';
        photo: string;
        startedAt: number | null;
        endedAt: number | null;
        found: number[];
        misses: number;
        frozenUntil: number;
      }
    | {
        game: 'memory-pairs';
        table: MemoryTable;
        turns: number;
        endedAt: number | null;
      }
    | {
        game: 'draw-and-guess';
        /** The doodles, in order; the next one to name is at `answers.length`. */
        doodles: string[];
        answers: DoodleAnswer[];
        /** When the last one was answered: nobody names the next one before that. */
        since: number;
      }
  );

/** What was dealt in a game, so the same can be dealt to another player. */
export type BoardDeal =
  | { deals: EyeDeal[] }
  | { photo: string }
  | { cards: MemoryTable['cards'] }
  | { doodles: string[] };

interface DoodleAnswer {
  right: boolean;
  ms: number;
  points: number;
}

export interface BoardResult {
  score: number;
  /** The best before this game; null for the first. */
  previousBest: number | null;
  record: boolean;
  correct: number;
  total: number;
  ms: number;
  xp: number;
}

/** A play is kept as JSON, and so is the day its dare ends. */
const asDare = (d: NonNullable<PlayBase['dare']>) => ({
  ...d,
  expiresAt: new Date(d.expiresAt),
});

@Injectable()
export class BoardsService {
  private readonly redis: Redis;

  constructor(
    private readonly prisma: PrismaService,
    redis: RedisService,
    private readonly flags: FeatureFlagService,
    private readonly media: MediaService,
    private readonly gamification: GamificationService,
    private readonly dares: DareStore,
    private readonly entitlements: EntitlementService,
  ) {
    this.redis = redis.client;
    this.redis.defineCommand('boardPlayCas', {
      numberOfKeys: 1,
      lua: `
        if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
        redis.call('SET', KEYS[1], ARGV[2], 'EX', ${TTL_S})
        return 1
      `,
    });
  }

  private key = (id: string) => `board-play:${id}`;

  private bad(...details: string[]) {
    return new BadRequestException(
      coded('BAD_REQUEST', undefined, { details }),
    );
  }

  private async load(
    userId: string,
    id: string,
  ): Promise<{ raw: string; play: Play }> {
    const raw = await this.redis.get(this.key(id));
    const play = raw ? (JSON.parse(raw) as Play) : null;
    if (!raw || play?.userId !== userId)
      throw new NotFoundException(coded('BOARD_PLAY_OVER'));
    return { raw, play };
  }

  /** Stores `next` in place of the play that read `raw`. */
  private async store(id: string, raw: string, next: Play) {
    const ok = await (
      this.redis as Redis & {
        boardPlayCas: (...a: string[]) => Promise<number>;
      }
    ).boardPlayCas(this.key(id), raw, JSON.stringify(next));
    // Two moves at once from one player: the second is asked again.
    if (ok !== 1) throw new ConflictException(coded('BOARD_PLAY_OVER'));
  }

  // ─── Start ────────────────────────────────────────────────────────

  async best(userId: string) {
    const rows = await this.prisma.boardPlay.groupBy({
      by: ['game'],
      where: { userId },
      _max: { score: true },
    });
    return {
      best: Object.fromEntries(rows.map((r) => [r.game, r._max.score ?? 0])),
    };
  }

  private async bestOf(userId: string, game: BoardGame) {
    const r = await this.prisma.boardPlay.aggregate({
      where: { userId, game },
      _max: { score: true },
    });
    return r._max.score;
  }

  /** A photo this player has not met, the easy ones first; else the one met longest ago. */
  private async nextPhoto(userId: string, set?: string): Promise<DiffPhoto> {
    const seen = await this.prisma.boardSeen.findMany({
      where: { userId, game: 'spot-the-difference' },
      select: { itemId: true, at: true },
    });
    const at = new Map(seen.map((s) => [s.itemId, s.at.getTime()]));
    const photo = diffPhotos(set)
      .map((p) => ({ p, at: at.get(p.id) ?? 0, mix: Math.random() }))
      .sort(
        (a, b) => a.at - b.at || a.p.level - b.p.level || a.mix - b.mix,
      )[0]?.p;
    if (!photo) throw new NotFoundException(coded('BOARD_OFF'));
    return photo;
  }

  async start(userId: string, name: string, setKey?: string) {
    if (!setKey) return this.open(userId, name);
    const set = gameSet(name, setKey);
    if (!set?.solo || !this.flags.isExplicitlyEnabled(GAME_SETS_FLAG))
      throw new NotFoundException(coded('BOARD_OFF'));
    if (!(await this.entitlements.has(userId, 'premiumPacks')))
      throw new ForbiddenException(coded('PREMIUM_REQUIRED'));
    return this.open(userId, name, { set: set.key });
  }

  /** The round of a dare, dealt as it was for whoever sent it. */
  async startDare(userId: string, dare: ScoreDare) {
    const { id, code, score, expiresAt } = dare;
    return this.open(userId, dare.game ?? '', {
      deal: dare.deal as unknown as BoardDeal,
      dare: { id, code, userId: dare.userId, score, expiresAt },
    });
  }

  /** What was dealt in a game this player has just finished, and its score. */
  async dealOf(userId: string, id: string) {
    const raw = await this.redis.get(this.key(id));
    const play = raw ? (JSON.parse(raw) as Play) : null;
    // A friend without the plan could not play a round of a premium set.
    if (
      play?.userId !== userId ||
      !play.result ||
      play.result.score <= 0 ||
      play.set
    )
      throw new BadRequestException(coded('DARE_NOT_POSSIBLE'));
    const deal: BoardDeal =
      play.game === 'quick-eye'
        ? { deals: play.deals }
        : play.game === 'spot-the-difference'
          ? { photo: play.photo }
          : play.game === 'memory-pairs'
            ? { cards: play.table.cards }
            : { doodles: play.doodles };
    return { game: play.game, deal, result: play.result };
  }

  private async open(
    userId: string,
    name: string,
    from?: { deal?: BoardDeal; dare?: PlayBase['dare']; set?: string },
  ) {
    const game = BOARD_GAMES.find((g) => g === name);
    if (!game || !this.flags.isExplicitlyEnabled(BOARD_FLAGS[game]))
      throw new NotFoundException(coded('BOARD_OFF'));
    const id = randomUUID();
    const base: PlayBase = {
      userId,
      createdAt: Date.now(),
      ...(from?.dare && { dare: from.dare }),
      ...(from?.set && { set: from.set }),
    };
    const { play, view } = await this.deal(game, base, from?.deal);
    await this.redis.set(this.key(id), JSON.stringify(play), 'EX', TTL_S);
    return {
      playId: id,
      game,
      best: await this.bestOf(userId, game),
      ...view,
    };
  }

  private async deal(
    game: BoardGame,
    base: PlayBase,
    from?: BoardDeal,
  ): Promise<{ play: Play; view: Record<string, unknown> }> {
    switch (game) {
      case 'quick-eye': {
        const deals =
          from && 'deals' in from ? from.deals : dealEyeRun(Math.random);
        return {
          play: { ...base, game, deals },
          view: {
            limitMs: EYE_SOLO_MS,
            freezeMs: EYE_FREEZE_MS,
            // Anyone can see which picture two cards share: that is the game.
            deals: deals.map((d) => d.cards),
          },
        };
      }
      case 'spot-the-difference': {
        const photo =
          from && 'photo' in from
            ? diffPhoto(from.photo)
            : await this.nextPhoto(base.userId, base.set);
        if (!photo) throw new NotFoundException(coded('BOARD_OFF'));
        const at = new Date();
        await this.prisma.boardSeen.upsert({
          where: {
            userId_game_itemId: {
              userId: base.userId,
              game,
              itemId: photo.id,
            },
          },
          create: { userId: base.userId, game, itemId: photo.id, at },
          update: { at },
        });
        return {
          play: {
            ...base,
            game,
            photo: photo.id,
            startedAt: null,
            endedAt: null,
            found: [],
            misses: 0,
            frozenUntil: 0,
          },
          view: {
            limitMs: DIFF_SOLO_MS,
            freezeMs: DIFF_FREEZE_MS,
            total: DIFFERENCES,
            photo: {
              id: photo.id,
              width: photo.width,
              height: photo.height,
              alt: photo.alt,
              level: photo.level,
              media: await this.media.manifestFor({
                version: 1,
                format: 'PICTURE_CLICK',
                settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
                items: [],
                media: diffMedia(photo),
              }),
            },
          },
        };
      }
      case 'memory-pairs': {
        const table: MemoryTable =
          from && 'cards' in from
            ? { cards: from.cards, taken: {}, open: [] }
            : dealMemory(MEMORY_SOLO_PAIRS, Math.random);
        return {
          play: { ...base, game, table, turns: 0, endedAt: null },
          view: {
            limitMs: null,
            total: table.cards.length / 2,
            ...tableView(table),
          },
        };
      }
      case 'draw-and-guess': {
        const seen = await this.prisma.boardSeen.findMany({
          where: { userId: base.userId, game },
          select: { itemId: true, at: true },
        });
        // The ones not met come first, then those met longest ago.
        const dealt =
          from && 'doodles' in from
            ? from.doodles.flatMap(
                (id) => doodles().find((d) => d.id === id) ?? [],
              )
            : dealDoodles(
                new Map(seen.map((s) => [s.itemId, s.at.getTime()])),
                Math.random,
              );
        if (!dealt.length) throw new NotFoundException(coded('BOARD_OFF'));
        const ids = dealt.map((d) => d.id);
        const row = { userId: base.userId, game };
        await this.prisma.$transaction([
          this.prisma.boardSeen.deleteMany({
            where: { ...row, itemId: { in: ids } },
          }),
          this.prisma.boardSeen.createMany({
            data: ids.map((itemId) => ({ ...row, itemId })),
            skipDuplicates: true,
          }),
        ]);
        const salt = randomUUID();
        return {
          play: {
            ...base,
            game,
            doodles: ids,
            answers: [],
            since: base.createdAt,
          },
          view: {
            limitMs: null,
            itemMs: DOODLE_MS,
            total: dealt.length,
            side: DOODLE_SIDE,
            credit: DOODLE_CREDIT,
            salt,
            doodles: dealt.map((d) => {
              const word = drawWord(d.word)!;
              return {
                lines: d.lines,
                letters: {
                  ar: letterCounts(word.ar),
                  en: letterCounts(word.en),
                },
                // So the app takes the name as it is typed, and cannot read it.
                keys: keysFor({
                  canonical: word.ar,
                  aliases: [word.en, ...word.aliases],
                }).map((k) => hashKey(k, salt)),
              };
            }),
          },
        };
      }
    }
  }

  // ─── Moves ────────────────────────────────────────────────────────

  async move(userId: string, id: string, dto: BoardMoveDto) {
    const { raw, play } = await this.load(userId, id);
    if (play.result) throw new ConflictException(coded('BOARD_PLAY_OVER'));
    switch (play.game) {
      // Its taps come in one list at the end.
      case 'quick-eye':
        throw this.bad('this game is sent whole, with finish');
      case 'spot-the-difference':
        return this.tapPhoto(id, raw, play, dto);
      case 'memory-pairs':
        return this.turnCard(id, raw, play, dto);
      case 'draw-and-guess':
        return this.nameDoodle(id, raw, play, dto);
    }
  }

  /** A name for the doodle on screen, or none: `pass`, which its time running out is too. */
  private async nameDoodle(
    id: string,
    raw: string,
    play: Extract<Play, { game: 'draw-and-guess' }>,
    dto: BoardMoveDto,
  ) {
    const item = play.answers.length;
    if (dto.item === undefined) throw this.bad('item required');
    if (!dto.pass && !dto.text?.trim()) throw this.bad('text or pass required');
    const now = Date.now();
    const named = (word: DrawWord) => ({ ar: word.ar, en: word.en });
    // The answer to this one is known: a call sent twice is told the same.
    const before = play.answers[dto.item];
    if (before)
      return {
        status: before.right ? 'right' : 'passed',
        word: named(this.wordOfDoodle(play.doodles[dto.item])),
        points: before.points,
        done: item >= play.doodles.length,
      };
    if (dto.item !== item || item >= play.doodles.length)
      return { status: 'late' };
    const word = this.wordOfDoodle(play.doodles[item]);
    const elapsed = now - play.since;
    const ms = Math.max(FASTEST_NAME_MS, Math.min(dto.ms ?? elapsed, elapsed));
    const verdict =
      dto.pass || ms > DOODLE_MS + LATE_MS
        ? 'passed'
        : judgeDrawGuess(dto.text!, word);
    if (verdict === 'wrong' || verdict === 'close') return { status: verdict };
    const right = verdict === 'right';
    const answer: DoodleAnswer = {
      right,
      ms: Math.min(ms, DOODLE_MS),
      points: right ? doodlePoints(ms) : 0,
    };
    const answers = [...play.answers, answer];
    await this.store(id, raw, { ...play, answers, since: now });
    return {
      status: verdict,
      word: named(word),
      points: answer.points,
      done: answers.length >= play.doodles.length,
    };
  }

  private wordOfDoodle(id: string): DrawWord {
    return drawWord(doodles().find((d) => d.id === id)!.word)!;
  }

  /** When the clock of a photo started: once both are shown, or when loading took too long. */
  private clockOf(play: Extract<Play, { game: 'spot-the-difference' }>) {
    return play.startedAt ?? play.createdAt + LOADING_MS;
  }

  private async tapPhoto(
    id: string,
    raw: string,
    play: Extract<Play, { game: 'spot-the-difference' }>,
    dto: BoardMoveDto,
  ) {
    const now = Date.now();
    if (dto.ready) {
      const startedAt =
        play.startedAt ?? Math.min(now, play.createdAt + LOADING_MS);
      if (play.startedAt === null)
        await this.store(id, raw, { ...play, startedAt });
      return { status: 'ready', leftMs: startedAt + DIFF_SOLO_MS - now };
    }
    const { x, y } = dto;
    if (x === undefined || y === undefined) throw this.bad('x and y required');
    const over =
      play.endedAt !== null ||
      now > this.clockOf(play) + DIFF_SOLO_MS + LATE_MS;
    if (over) return { status: 'late', found: play.found.length };
    if (now < play.frozenUntil)
      return { status: 'frozen', freezeMs: play.frozenUntil - now };
    const photo = diffPhoto(play.photo)!;
    const spot = hitSpot(photo, { x, y });
    if (spot === null) {
      await this.store(id, raw, {
        ...play,
        misses: play.misses + 1,
        frozenUntil: now + DIFF_FREEZE_MS,
      });
      return { status: 'wrong', freezeMs: DIFF_FREEZE_MS };
    }
    if (play.found.includes(spot)) return { status: 'taken' };
    const found = [...play.found, spot];
    const done = found.length === photo.spots.length;
    await this.store(id, raw, { ...play, found, endedAt: done ? now : null });
    return {
      status: 'right',
      spot: { spot, ...photo.spots[spot] },
      left: photo.spots.length - found.length,
      done,
    };
  }

  private async turnCard(
    id: string,
    raw: string,
    play: Extract<Play, { game: 'memory-pairs' }>,
    dto: BoardMoveDto,
  ) {
    // The two cards of the turn before close when the next one begins.
    const table =
      play.table.open.length === 2 ? { ...play.table, open: [] } : play.table;
    if (!canOpen(table, dto.card)) return { status: 'not_allowed' };
    const opened = openCard(table, dto.card, play.userId);
    const done = allTaken(opened.table);
    await this.store(id, raw, {
      ...play,
      table: opened.table,
      turns: play.turns + (opened.pair === null ? 0 : 1),
      endedAt: done ? Date.now() : null,
    });
    return {
      status: 'open',
      card: dto.card,
      face: faceOf(opened.table.cards[dto.card]),
      pair: opened.pair,
      done,
    };
  }

  // ─── Finish ───────────────────────────────────────────────────────

  /** What the game came to, and what it shows at its end. */
  private tally(play: Play, dto: FinishBoardDto) {
    const now = Date.now();
    switch (play.game) {
      case 'quick-eye': {
        const reached = now - play.createdAt + LATE_MS;
        const { score, misses } = scoreEyeRun(
          play.deals,
          (dto.taps ?? []).filter((t) => t.at <= reached),
        );
        return {
          score,
          correct: score,
          total: score + misses,
          ms: EYE_SOLO_MS,
          xp: score ? Math.min(40, 5 + score) : 0,
          perfect: score > 0 && misses === 0,
          shown: {},
        };
      }
      case 'spot-the-difference': {
        const ms = Math.min(
          DIFF_SOLO_MS,
          Math.max(0, (play.endedAt ?? now) - this.clockOf(play)),
        );
        const found = play.found.length;
        const all = found === DIFFERENCES;
        return {
          score: diffPoints(found, ms),
          correct: found,
          total: DIFFERENCES,
          ms,
          xp: found ? 5 + found * 4 + (all ? 5 : 0) : 0,
          perfect: all && !play.misses,
          shown: {
            misses: play.misses,
            spots: diffPhoto(play.photo)!.spots,
            found: play.found,
          },
        };
      }
      case 'memory-pairs': {
        const pairs = play.table.cards.length / 2;
        const ms = (play.endedAt ?? now) - play.createdAt;
        const score = memoryPoints(pairs, play.turns, ms);
        return {
          score,
          correct: Object.keys(play.table.taken).length,
          total: pairs,
          ms,
          xp: 5 + Math.round(score / 50),
          perfect: play.turns === pairs,
          shown: { turns: play.turns },
        };
      }
      case 'draw-and-guess': {
        const correct = play.answers.filter((a) => a.right).length;
        return {
          score: play.answers.reduce((n, a) => n + a.points, 0),
          correct,
          total: play.doodles.length,
          ms: play.answers.reduce((n, a) => n + a.ms, 0),
          xp: correct ? 5 + correct * 3 : 0,
          perfect: correct === play.doodles.length,
          shown: {},
        };
      }
    }
  }

  async finish(
    user: { id: string; isGuest?: boolean },
    id: string,
    dto: FinishBoardDto,
  ) {
    const { raw, play } = await this.load(user.id, id);
    const { perfect, shown, xp: full, ...sum } = this.tally(play, dto);
    const canDare = this.dares.on && sum.score > 0 && !play.set;
    if (play.result) return { ...play.result, ...shown, canDare };
    // A table left half done has no score.
    if (play.game === 'memory-pairs' && !allTaken(play.table))
      throw new ConflictException(coded('BOARD_PLAY_OVER'));
    const [previousBest, today] = await Promise.all([
      this.bestOf(user.id, play.game),
      this.prisma.boardPlay.count({
        where: {
          userId: user.id,
          xpAwarded: { gt: 0 },
          createdAt: { gte: new Date(Date.now() - DAY_MS) },
        },
      }),
    ]);
    const xp = today < XP_GAMES_A_DAY ? full : 0;
    const result: BoardResult = {
      ...sum,
      xp,
      previousBest,
      record: sum.score > (previousBest ?? 0),
    };
    await this.store(id, raw, { ...play, result });
    const dare =
      play.dare && this.dares.counts(asDare(play.dare), user.id)
        ? play.dare
        : null;
    let answered = false;
    try {
      const done = await this.prisma.$transaction([
        this.prisma.boardPlay.create({
          data: {
            id,
            userId: user.id,
            game: play.game,
            score: sum.score,
            correct: sum.correct,
            total: sum.total,
            ms: sum.ms,
            xpAwarded: xp,
          },
        }),
        this.prisma.user.update({
          where: { id: user.id },
          data: { xp: { increment: xp } },
        }),
        ...(dare
          ? [
              this.prisma.dareAnswer.createMany(
                this.dares.answerRow(dare.id, user.id, {
                  playId: id,
                  score: sum.score,
                  correct: sum.correct,
                  total: sum.total,
                  ms: sum.ms,
                }),
              ),
            ]
          : []),
      ]);
      answered = !!(done[2] as Prisma.BatchPayload | undefined)?.count;
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      )
        return { ...result, ...shown, canDare };
      throw err;
    }
    if (dare && answered) this.dares.announce(dare, user.id, sum.score);
    const progress = await this.gamification.onBoardPlay(
      user.id,
      !!user.isGuest,
      { xp, perfect },
    );
    return { ...result, ...shown, ...progress, canDare };
  }
}
