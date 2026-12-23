import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { PushService } from '../push/push.service';
import { recordServerEvent } from '../analytics/server-events';
import { runInBackground } from '../common/utils/run-in-background';
import { coded } from '../i18n';
import { localizeMode } from '../mode/mode-i18n';
import { USER_SELECT } from './social.service';
import {
  EMPTY_RECORD,
  HeadToHeadOutcome,
  HeadToHeadRecord,
  mirrored,
  pairOf,
  pendingReset,
  ResetRequestRow,
  resetRequestCutoff,
} from './head-to-head';

export const HEAD_TO_HEAD_LIST_DEFAULT = 50;
export const HEAD_TO_HEAD_LIST_MAX = 100;
export const HEAD_TO_HEAD_GAMES_PAGE = 20;

export type HeadToHeadResetEvent =
  'REQUESTED' | 'RESET' | 'DECLINED' | 'WITHDRAWN';

type UserCard = Prisma.UserGetPayload<{ select: typeof USER_SELECT }>;

interface PairRow extends ResetRequestRow {
  resetAt: Date | null;
  resetCount: number;
}

interface RecordRow extends HeadToHeadRecord {
  userId: string;
}

interface GameRow {
  matchId: string;
  endedAt: Date;
  kind: string;
  outcome: HeadToHeadOutcome;
  myScore: number;
  myRank: number;
  myTeam: number | null;
  theirScore: number;
  theirRank: number;
  theirTeam: number | null;
  players: number;
  quizId: string | null;
  quizTitle: string | null;
  modeId: string;
  modeSlug: string | null;
  modeName: string;
  modeOfficial: boolean;
}

// In the fragments below `a` is the asking player's seat in match `m` and `b`
// the other player's.

const GAME_TIME = Prisma.sql`COALESCE(m."endedAt", m."createdAt")`;

/**
 * Two who finished on the same team played together. Where a team gives one
 * answer or takes turns (Teams, Aflam) every member carries the team's rank,
 * so the rank decides. Anywhere else each player's own points do, and equal
 * points are a draw: the standings break that tie by streak, then by seat.
 */
const OUTCOME = Prisma.sql`CASE
      WHEN a."team" IS NOT NULL AND a."team" = b."team" THEN 'TOGETHER'
      WHEN a."team" IS NOT NULL AND b."team" IS NOT NULL
        AND (m."rules"->'team'->>'answer' = 'captain'
          OR m."rules"->'aflam'->>'enabled' = 'true')
        THEN CASE
          WHEN a."finalRank" < b."finalRank" THEN 'WIN'
          WHEN a."finalRank" > b."finalRank" THEN 'LOSS'
          ELSE 'DRAW' END
      WHEN a."finalScore" > b."finalScore" THEN 'WIN'
      WHEN a."finalScore" < b."finalScore" THEN 'LOSS'
      ELSE 'DRAW'
    END`;

/** A match counts once it finished with both of them ranked as players. */
const COUNTED = Prisma.sql`m."status" = 'FINISHED'
      AND a."finalRank" IS NOT NULL AND b."finalRank" IS NOT NULL
      AND NOT a."isBot" AND NOT b."isBot"`;

/**
 * The record between two players over every live match both finished, and
 * its reset, which takes both of them. Nothing is stored per match: the
 * record is read from `MatchPlayer`, and a reset only moves `HeadToHead.resetAt`.
 */
@Injectable()
export class HeadToHeadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly push: PushService,
  ) {}

  /** Everyone `userId` has a record with, the latest opponent first. */
  async list(userId: string, opts: { ids?: string[]; limit?: number } = {}) {
    const limit = Math.min(
      HEAD_TO_HEAD_LIST_MAX,
      Math.max(1, opts.limit ?? HEAD_TO_HEAD_LIST_DEFAULT),
    );
    const ids = opts.ids?.slice(0, HEAD_TO_HEAD_LIST_MAX);
    const records = await this.records(userId, { ids, limit });
    if (!records.length) return { items: [] };
    const others = records.map((r) => r.userId);
    const [users, pairs] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: others } },
        select: USER_SELECT,
      }),
      this.prisma.headToHead.findMany({
        where: {
          OR: [
            { userLowId: userId, userHighId: { in: others } },
            { userHighId: userId, userLowId: { in: others } },
          ],
        },
      }),
    ]);
    const userOf = new Map(users.map((u) => [u.id, u]));
    const pairOfOther = new Map(
      pairs.map((p) => [
        p.userLowId === userId ? p.userHighId : p.userLowId,
        p,
      ]),
    );
    const now = new Date();
    return {
      items: records.flatMap((r) => {
        const user = userOf.get(r.userId);
        return user
          ? [this.view(userId, user, r, pairOfOther.get(r.userId), now)]
          : [];
      }),
    };
  }

  async get(userId: string, otherId: string) {
    const other = await this.other(userId, otherId);
    return this.read(userId, other, new Date());
  }

  /** The matches behind the record, newest first, a page at a time. */
  async games(
    userId: string,
    otherId: string,
    cursor: string | undefined,
    locale: unknown,
  ) {
    const other = await this.other(userId, otherId);
    const pair = pairOf(userId, other.id);
    const after = cursor
      ? Prisma.sql`AND (${GAME_TIME}, m."id") < (
          SELECT COALESCE(c."endedAt", c."createdAt"), c."id"
          FROM "Match" c WHERE c."id" = ${cursor})`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<GameRow[]>(Prisma.sql`
      SELECT m."id" AS "matchId", ${GAME_TIME} AS "endedAt",
        m."kind"::text AS "kind", ${OUTCOME} AS "outcome",
        a."finalScore" AS "myScore", a."finalRank" AS "myRank", a."team" AS "myTeam",
        b."finalScore" AS "theirScore", b."finalRank" AS "theirRank", b."team" AS "theirTeam",
        (SELECT COUNT(*)::int FROM "MatchPlayer" p
          WHERE p."matchId" = m."id" AND NOT p."isBot"
            AND p."finalRank" IS NOT NULL) AS "players",
        q."id" AS "quizId", q."title" AS "quizTitle",
        mo."id" AS "modeId", mo."slug" AS "modeSlug", mo."name" AS "modeName",
        mo."isOfficial" AS "modeOfficial"
      FROM "MatchPlayer" a
      JOIN "MatchPlayer" b ON b."matchId" = a."matchId" AND b."userId" = ${other.id}
      JOIN "Match" m ON m."id" = a."matchId"
      JOIN "Mode" mo ON mo."id" = m."modeId"
      LEFT JOIN "Quiz" q ON q."id" = m."quizId"
      LEFT JOIN "HeadToHead" h
        ON h."userLowId" = ${pair.userLowId} AND h."userHighId" = ${pair.userHighId}
      WHERE a."userId" = ${userId} AND ${COUNTED}
        AND (h."resetAt" IS NULL OR ${GAME_TIME} > h."resetAt")
        ${after}
      ORDER BY ${GAME_TIME} DESC, m."id" DESC
      LIMIT ${HEAD_TO_HEAD_GAMES_PAGE + 1}`);
    const page = rows.slice(0, HEAD_TO_HEAD_GAMES_PAGE);
    return {
      items: page.map((g) => ({
        matchId: g.matchId,
        endedAt: g.endedAt,
        kind: g.kind,
        outcome: g.outcome,
        mode: {
          id: g.modeId,
          slug: g.modeSlug,
          name: localizeMode(
            {
              slug: g.modeSlug,
              isOfficial: g.modeOfficial,
              name: g.modeName,
              description: null,
            },
            locale,
          ).name,
        },
        quiz: g.quizId ? { id: g.quizId, title: g.quizTitle } : null,
        me: { score: g.myScore, rank: g.myRank, team: g.myTeam },
        them: { score: g.theirScore, rank: g.theirRank, team: g.theirTeam },
        players: g.players,
      })),
      nextCursor:
        rows.length > HEAD_TO_HEAD_GAMES_PAGE
          ? page[page.length - 1].matchId
          : null,
    };
  }

  /**
   * One player's yes to a reset. The first yes waits for the other player
   * (`PENDING`); the second one resets the record (`RESET`).
   */
  async requestReset(userId: string, otherId: string) {
    const other = await this.other(userId, otherId);
    await this.assertNotBlocked(userId, other.id);
    const pair = pairOf(userId, other.id);
    const [record] = await this.records(userId, { ids: [other.id], limit: 1 });
    if (!record) throw new ConflictException(coded('HEAD_TO_HEAD_EMPTY'));

    const now = new Date();
    const cutoff = resetRequestCutoff(now);
    const existing = await this.prisma.headToHead.findUnique({
      where: { userLowId_userHighId: pair },
    });
    if (pendingReset(existing, userId, now)?.byMe)
      return {
        status: 'PENDING' as const,
        headToHead: this.view(userId, other, record, existing, now),
      };
    await this.prisma.headToHead.createMany({
      data: [pair],
      skipDuplicates: true,
    });

    // Each write names the state it expects, so two requests at once cannot
    // both ask, and a yes that crosses the other player's yes resets once.
    for (let attempt = 0; attempt < 2; attempt++) {
      const agreed = await this.prisma.headToHead.updateMany({
        where: {
          ...pair,
          resetRequestedById: other.id,
          resetRequestedAt: { gt: cutoff },
        },
        data: {
          resetAt: now,
          resetCount: { increment: 1 },
          resetRequestedById: null,
          resetRequestedAt: null,
        },
      });
      if (agreed.count === 1) {
        recordServerEvent(this.prisma, 'head_to_head_reset', userId, {
          withUserId: other.id,
          requestedById: other.id,
          played: record.played,
          wins: record.wins,
          losses: record.losses,
          draws: record.draws,
          together: record.together,
        });
        const views = await this.both(userId, other, now);
        this.tell(other.id, 'RESET', views, 'head_to_head_reset_done');
        return { status: 'RESET' as const, headToHead: views.mine };
      }
      const asked = await this.prisma.headToHead.updateMany({
        where: {
          ...pair,
          OR: [
            { resetRequestedById: null },
            { resetRequestedById: userId },
            { resetRequestedAt: { lte: cutoff } },
          ],
        },
        data: { resetRequestedById: userId, resetRequestedAt: now },
      });
      if (asked.count === 1) {
        const views = await this.both(userId, other, now);
        this.tell(other.id, 'REQUESTED', views, 'head_to_head_reset_request');
        return { status: 'PENDING' as const, headToHead: views.mine };
      }
    }
    const headToHead = await this.read(userId, other, now);
    return {
      status: headToHead.reset ? ('PENDING' as const) : ('NONE' as const),
      headToHead,
    };
  }

  /** Takes back my own request, or says no to the other player's. */
  async cancelReset(userId: string, otherId: string) {
    const other = await this.other(userId, otherId);
    const pair = pairOf(userId, other.id);
    const now = new Date();
    const row = await this.prisma.headToHead.findUnique({
      where: { userLowId_userHighId: pair },
    });
    const waiting = pendingReset(row, userId, now);
    const cleared = waiting
      ? await this.prisma.headToHead.updateMany({
          where: {
            ...pair,
            resetRequestedById: waiting.requestedBy,
            resetRequestedAt: waiting.requestedAt,
          },
          data: { resetRequestedById: null, resetRequestedAt: null },
        })
      : { count: 0 };
    const views = await this.both(userId, other, now);
    if (waiting && cleared.count === 1)
      this.tell(other.id, waiting.byMe ? 'WITHDRAWN' : 'DECLINED', views);
    return { status: 'NONE' as const, headToHead: views.mine };
  }

  private async other(userId: string, otherId: string): Promise<UserCard> {
    if (otherId === userId) throw new BadRequestException(coded('BAD_REQUEST'));
    const user = await this.prisma.user.findUnique({
      where: { id: otherId },
      select: USER_SELECT,
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    return user;
  }

  private async assertNotBlocked(userId: string, otherId: string) {
    const block = await this.prisma.friendship.findFirst({
      where: {
        status: 'BLOCKED',
        OR: [
          { requesterId: userId, addresseeId: otherId },
          { requesterId: otherId, addresseeId: userId },
        ],
      },
      select: { id: true },
    });
    if (block) throw new ForbiddenException(coded('USER_BLOCKED'));
  }

  private async read(userId: string, other: UserCard, now: Date) {
    const [records, row] = await Promise.all([
      this.records(userId, { ids: [other.id], limit: 1 }),
      this.prisma.headToHead.findUnique({
        where: { userLowId_userHighId: pairOf(userId, other.id) },
      }),
    ]);
    return this.view(userId, other, records[0], row, now);
  }

  private view(
    userId: string,
    user: UserCard,
    record: HeadToHeadRecord | undefined,
    row: PairRow | null | undefined,
    now: Date,
  ) {
    const r = record ?? EMPTY_RECORD;
    return {
      user,
      record: {
        played: r.played,
        wins: r.wins,
        losses: r.losses,
        draws: r.draws,
        together: r.together,
        lastPlayedAt: r.lastPlayedAt,
      },
      since: row?.resetAt ?? null,
      resets: row?.resetCount ?? 0,
      reset: pendingReset(row, userId, now),
    };
  }

  /** The pair as each of the two sees it, read once. */
  private async both(userId: string, other: UserCard, now: Date) {
    const [me, records, row] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: USER_SELECT,
      }),
      this.records(userId, { ids: [other.id], limit: 1 }),
      this.prisma.headToHead.findUnique({
        where: { userLowId_userHighId: pairOf(userId, other.id) },
      }),
    ]);
    const record = records[0];
    return {
      mine: this.view(userId, other, record, row, now),
      theirs: me
        ? this.view(other.id, me, record && mirrored(record), row, now)
        : null,
    };
  }

  /** Tells the other player what changed about a reset, in their own view of the pair. */
  private tell(
    otherId: string,
    status: HeadToHeadResetEvent,
    views: Awaited<ReturnType<HeadToHeadService['both']>>,
    pushKind?: 'head_to_head_reset_request' | 'head_to_head_reset_done',
  ) {
    if (!views.theirs) return;
    this.realtime.toUser(otherId, 'social:head_to_head_reset', {
      status,
      headToHead: views.theirs,
      serverNow: Date.now(),
    });
    if (pushKind)
      runInBackground(
        this.push.send(otherId, {
          kind: pushKind,
          vars: { name: views.theirs.user.name },
          data: { userId: views.theirs.user.id },
        }),
        `push.${pushKind}`,
      );
  }

  /**
   * The record between `userId` and each player they finished a match with
   * since the pair's last reset, the latest opponent first.
   */
  private async records(
    userId: string,
    opts: { ids?: string[]; limit: number },
  ): Promise<RecordRow[]> {
    if (opts.ids && !opts.ids.length) return [];
    const only = opts.ids
      ? Prisma.sql`AND b."userId" IN (${Prisma.join(opts.ids)})`
      : Prisma.empty;
    return this.prisma.$queryRaw<RecordRow[]>(Prisma.sql`
      WITH mine AS (
        SELECT CASE WHEN h."userLowId" = ${userId}
            THEN h."userHighId" ELSE h."userLowId" END AS "otherId",
          h."resetAt"
        FROM "HeadToHead" h
        WHERE h."userLowId" = ${userId} OR h."userHighId" = ${userId}
      ), games AS (
        SELECT b."userId" AS "otherId", ${GAME_TIME} AS "at", ${OUTCOME} AS "outcome"
        FROM "MatchPlayer" a
        JOIN "MatchPlayer" b ON b."matchId" = a."matchId" AND b."userId" <> a."userId"
        JOIN "Match" m ON m."id" = a."matchId"
        LEFT JOIN mine ON mine."otherId" = b."userId"
        WHERE a."userId" = ${userId} AND ${COUNTED} ${only}
          AND (mine."resetAt" IS NULL OR ${GAME_TIME} > mine."resetAt")
      )
      SELECT g."otherId" AS "userId",
        COUNT(*)::int AS "played",
        (COUNT(*) FILTER (WHERE g."outcome" = 'WIN'))::int AS "wins",
        (COUNT(*) FILTER (WHERE g."outcome" = 'LOSS'))::int AS "losses",
        (COUNT(*) FILTER (WHERE g."outcome" = 'DRAW'))::int AS "draws",
        (COUNT(*) FILTER (WHERE g."outcome" = 'TOGETHER'))::int AS "together",
        MAX(g."at") AS "lastPlayedAt"
      FROM games g
      GROUP BY g."otherId"
      ORDER BY MAX(g."at") DESC, g."otherId" COLLATE "C"
      LIMIT ${opts.limit}`);
  }
}
