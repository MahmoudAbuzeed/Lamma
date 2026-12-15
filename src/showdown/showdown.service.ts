import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Job } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { QueueService } from '../queue/queue.service';
import { QUEUES } from '../queue/queue.constants';
import { RealtimeService } from '../realtime/realtime.service';
import { RoomService } from '../room/room.service';
import { MatchEngine } from '../match/match.engine';
import { PUBLIC_STATUSES } from '../quiz/quiz.service';
import { coded, t, toLocale } from '../i18n';

const BOT_AFTER_MS = 10_000;
const SHOWDOWN_FORMATS = [
  'MULTIPLE_CHOICE',
  'CLASSIC',
  'CLICKABLE',
  'PICTURE_CLICK',
  'MAP',
  'SLIDESHOW',
  'PICTURE_BOX',
];

interface BotJob {
  userId: string;
  key: string;
}

/**
 * Removes both players only if both are still queued, so a player who lost a
 * race for the same opponent stays queued. 1 = paired, 0 = the caller was
 * already taken by someone else, -1 = the opponent was taken.
 */
const PAIR_LUA = `
  if not redis.call('ZSCORE', KEYS[1], ARGV[1]) then return 0 end
  if not redis.call('ZSCORE', KEYS[1], ARGV[2]) then return -1 end
  redis.call('ZREM', KEYS[1], ARGV[1], ARGV[2])
  return 1
`;

/** Real-time 1v1 matchmaking: a Redis queue per (lang, quiz), bot opponent after 10 s. */
@Injectable()
export class ShowdownService {
  private readonly logger = new Logger(ShowdownService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly flags: FeatureFlagService,
    private readonly queues: QueueService,
    private readonly realtime: RealtimeService,
    private readonly rooms: RoomService,
    private readonly engine: MatchEngine,
  ) {
    this.queues.worker<BotJob>(
      QUEUES.SHOWDOWN,
      (job) => this.botFallback(job),
      { concurrency: 4 },
    );
  }

  private queueKey(lang: string, quizId?: string) {
    return `showdown:q:${lang}:${quizId ?? 'any'}`;
  }

  async enqueue(
    userId: string,
    opts: { lang?: string; quizId?: string },
  ): Promise<{ queued: true; matched?: { roomId: string; matchId: string } }> {
    if (!this.flags.isEnabled('showdown'))
      throw new ForbiddenException(coded('SHOWDOWN_OFF'));
    const lang = toLocale(opts.lang);
    if (opts.quizId) {
      const quiz = await this.prisma.quiz.findUnique({
        where: { id: opts.quizId },
        select: {
          status: true,
          format: true,
          itemCount: true,
          isPremium: true,
        },
      });
      // Strangers are paired, and either may be on a plan without premium packs.
      if (
        !quiz ||
        quiz.isPremium ||
        !PUBLIC_STATUSES.includes(quiz.status) ||
        !SHOWDOWN_FORMATS.includes(quiz.format)
      )
        throw new NotFoundException(coded('SHOWDOWN_QUIZ_UNAVAILABLE'));
    }
    const key = this.queueKey(lang, opts.quizId);
    await this.cancel(userId);
    await this.redis.client.zadd(key, Date.now(), userId);
    await this.redis.client.set(`showdown:waiting:${userId}`, key, 'EX', 120);

    const waiting = await this.redis.client.zrange(key, 0, 1);
    const opponent = waiting.find((u) => u !== userId);
    if (opponent) {
      const paired = (await this.redis.client.eval(
        PAIR_LUA,
        1,
        key,
        userId,
        opponent,
      )) as number;
      if (paired === 0) return { queued: true };
      if (paired === 1) {
        await this.redis.client.del(
          `showdown:waiting:${userId}`,
          `showdown:waiting:${opponent}`,
        );
        const matched = await this.createMatch(
          [opponent, userId],
          lang,
          opts.quizId,
          0,
        );
        return { queued: true, matched };
      }
    }
    await this.queues.add<BotJob>(
      QUEUES.SHOWDOWN,
      'bot',
      { userId, key },
      {
        delay: BOT_AFTER_MS,
        jobId: `showdown-bot-${userId}-${Date.now()}`,
        attempts: 1,
        removeOnComplete: true,
      },
    );
    return { queued: true };
  }

  async cancel(userId: string): Promise<{ cancelled: boolean }> {
    const key = await this.redis.client.get(`showdown:waiting:${userId}`);
    if (!key) return { cancelled: false };
    await this.redis.client.zrem(key, userId);
    await this.redis.client.del(`showdown:waiting:${userId}`);
    return { cancelled: true };
  }

  private async botFallback(job: Job<BotJob>) {
    const { userId, key } = job.data;
    const still = await this.redis.client.zscore(key, userId);
    if (still === null) return;
    if (!(await this.realtime.isOnline(userId))) {
      await this.cancel(userId);
      return;
    }
    await this.redis.client.zrem(key, userId);
    await this.redis.client.del(`showdown:waiting:${userId}`);
    const [, lang, quizPart] = key.split(':').slice(1);
    await this.createMatch(
      [userId],
      lang,
      quizPart === 'any' ? undefined : quizPart,
      1,
    );
  }

  private async pickQuiz(
    lang: string,
    quizId?: string,
  ): Promise<{ id: string }> {
    if (quizId) return { id: quizId };
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Quiz" WHERE "status"::text = ANY(${PUBLIC_STATUSES}) AND "lang" = ${lang}
        AND "format"::text = ANY(${SHOWDOWN_FORMATS}) AND "itemCount" >= 3 AND NOT "isPremium" ORDER BY random() LIMIT 1`;
    if (!rows.length) throw new NotFoundException(coded('SHOWDOWN_NO_QUIZZES'));
    return rows[0];
  }

  private async createMatch(
    userIds: string[],
    lang: string,
    quizId: string | undefined,
    botCount: number,
  ) {
    const quiz = await this.pickQuiz(lang, quizId);
    const host = userIds[0];
    const room = await this.prisma.room.create({
      data: {
        code: `SD${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
        hostUserId: host,
        title: 'Showdown',
        lang,
        visibility: 'PRIVATE',
        settings: {
          maxPlayers: 2,
          maxSpectators: 0,
          videoEnabled: false,
          allowLateJoin: false,
          lang,
        },
        members: {
          create: userIds.map((userId, i) => ({
            userId,
            role: i === 0 ? 'HOST' : 'PLAYER',
          })),
        },
      },
      select: { id: true, code: true },
    });
    for (const u of userIds) await this.rooms.markConnected(room.id, u, true);
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: {
        id: true,
        name: true,
        username: true,
        avatarUrl: true,
        xp: true,
        locale: true,
      },
    });
    for (const u of userIds) {
      const opponent = users.find((x) => x.id !== u) ?? {
        id: 'bot',
        name: t(users.find((x) => x.id === u)?.locale, 'host.name'),
        username: 'host_bot',
        avatarUrl: null,
        xp: 0,
      };
      this.realtime.toUser(u, 'showdown:matched', {
        roomId: room.id,
        code: room.code,
        quizId: quiz.id,
        opponent,
        isBot: botCount > 0,
        serverNow: Date.now(),
      });
    }
    const { matchId } = await this.engine.start(host, room.id, {
      quizId: quiz.id,
      modeId: 'showdown',
      kind: 'SHOWDOWN',
      startingMs: 8000,
      botCount,
    });
    this.logger.log(
      `showdown ${matchId}: ${userIds.join(' vs ')}${botCount ? ' vs bot' : ''}`,
    );
    return { roomId: room.id, matchId };
  }
}
