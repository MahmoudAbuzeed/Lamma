import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SERVER_EVENT_PREFIX } from './server-events';

/** What a host plan would sell today: the room size a free host is held to. */
const FREE_TABLE = 8;

export interface Spread {
  p50: number;
  p90: number;
  max: number;
}

const num = (v: unknown): number => Number(v ?? 0);
const tenth = (v: unknown): number => Math.round(num(v) * 10) / 10;
const spread = (r?: { p50: unknown; p90: unknown; max: unknown }): Spread => ({
  p50: tenth(r?.p50),
  p90: tenth(r?.p90),
  max: num(r?.max),
});
const event = (name: string) => `${SERVER_EVENT_PREFIX}${name}`;

/**
 * The numbers behind "what would people pay for": how often a host hosts, how
 * big tables get, what AI costs and who runs into its limit, who makes packs,
 * what calls are used for, how streaks are lost, and where players are. Read
 * from the tables that already hold it, and from server events for the rest.
 */
@Injectable()
export class MonetizationReportService {
  constructor(private readonly prisma: PrismaService) {}

  async report(days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const [
      players,
      countries,
      hosting,
      tables,
      asked,
      ai,
      aiByPurpose,
      packQuota,
      makers,
      events,
    ] = await Promise.all([
      this.prisma.$queryRaw<Array<{ active: bigint; hosts: bigint }>>`
        WITH active AS (
          SELECT "userId" FROM "QuizPlay"
            WHERE "createdAt" > ${since} AND "userId" IS NOT NULL
          UNION
          SELECT mp."userId" FROM "MatchPlayer" mp
            JOIN "Match" m ON m."id" = mp."matchId"
            WHERE m."createdAt" > ${since} AND NOT mp."isBot"
        ), hosts AS (
          SELECT DISTINCT r."hostUserId" FROM "Match" m
            JOIN "Room" r ON r."id" = m."roomId"
            WHERE m."createdAt" > ${since} AND m."kind" = 'ROOM'
        )
        SELECT (SELECT COUNT(*) FROM active)::bigint AS active,
               (SELECT COUNT(*) FROM hosts)::bigint AS hosts`,
      this.prisma.$queryRaw<
        Array<{ country: string; players: bigint; hosts: bigint }>
      >`
        WITH active AS (
          SELECT "userId" FROM "QuizPlay"
            WHERE "createdAt" > ${since} AND "userId" IS NOT NULL
          UNION
          SELECT mp."userId" FROM "MatchPlayer" mp
            JOIN "Match" m ON m."id" = mp."matchId"
            WHERE m."createdAt" > ${since} AND NOT mp."isBot"
        ), hosts AS (
          SELECT DISTINCT r."hostUserId" AS "userId" FROM "Match" m
            JOIN "Room" r ON r."id" = m."roomId"
            WHERE m."createdAt" > ${since} AND m."kind" = 'ROOM'
        )
        SELECT COALESCE(u."country", 'unknown') AS country,
               COUNT(*)::bigint AS players,
               COUNT(h."userId")::bigint AS hosts
        FROM active a
        JOIN "User" u ON u."id" = a."userId"
        LEFT JOIN hosts h ON h."userId" = a."userId"
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 30`,
      this.prisma.$queryRaw<
        Array<{
          matches: bigint;
          gatherings: bigint;
          p50: number;
          p90: number;
          max: number;
          regulars: bigint;
        }>
      >`
        WITH hosted AS (
          SELECT r."hostUserId" AS host,
                 (m."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Cairo') - interval '6 hours' AS night
          FROM "Match" m
            JOIN "Room" r ON r."id" = m."roomId"
            WHERE m."createdAt" > ${since} AND m."kind" = 'ROOM'
        ), per_host AS (
          SELECT host,
                 COUNT(*) AS matches,
                 COUNT(DISTINCT night::date) AS gatherings,
                 COUNT(DISTINCT date_trunc('week', night)) AS weeks
          FROM hosted GROUP BY host
        )
        SELECT COALESCE(SUM(matches), 0)::bigint AS matches,
               COALESCE(SUM(gatherings), 0)::bigint AS gatherings,
               COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY gatherings), 0)::float AS p50,
               COALESCE(percentile_cont(0.9) WITHIN GROUP (ORDER BY gatherings), 0)::float AS p90,
               COALESCE(MAX(gatherings), 0)::float AS max,
               COUNT(*) FILTER (WHERE weeks >= 2)::bigint AS regulars
        FROM per_host`,
      this.prisma.$queryRaw<
        Array<{
          p50: number;
          p90: number;
          max: number;
          above: bigint;
          above_hosts: bigint;
        }>
      >`
        WITH sized AS (
          SELECT m."id", r."hostUserId" AS host,
                 COUNT(mp."id") FILTER (WHERE NOT mp."isBot") AS players
          FROM "Match" m
            JOIN "Room" r ON r."id" = m."roomId"
            LEFT JOIN "MatchPlayer" mp ON mp."matchId" = m."id"
          WHERE m."createdAt" > ${since} AND m."kind" = 'ROOM'
          GROUP BY m."id", r."hostUserId"
        )
        SELECT COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY players), 0)::float AS p50,
               COALESCE(percentile_cont(0.9) WITHIN GROUP (ORDER BY players), 0)::float AS p90,
               COALESCE(MAX(players), 0)::float AS max,
               COUNT(*) FILTER (WHERE players > ${FREE_TABLE})::bigint AS above,
               COUNT(DISTINCT host) FILTER (WHERE players > ${FREE_TABLE})::bigint AS above_hosts
        FROM sized`,
      this.prisma.$queryRaw<
        Array<{
          rooms: bigint;
          bigger: bigint;
          bigger_hosts: bigint;
          no_limit: bigint;
        }>
      >`
        WITH chosen AS (
          SELECT "hostUserId" AS host,
                 jsonb_typeof("settings"->'maxPlayers') = 'null' AS no_limit,
                 CASE WHEN jsonb_typeof("settings"->'maxPlayers') = 'number'
                      THEN ("settings"->>'maxPlayers')::int END AS size
          FROM "Room" WHERE "createdAt" > ${since}
        )
        SELECT COUNT(*)::bigint AS rooms,
               COUNT(*) FILTER (WHERE no_limit OR size > ${FREE_TABLE})::bigint AS bigger,
               COUNT(DISTINCT host) FILTER (WHERE no_limit OR size > ${FREE_TABLE})::bigint AS bigger_hosts,
               COUNT(*) FILTER (WHERE no_limit)::bigint AS no_limit
        FROM chosen`,
      this.prisma.$queryRaw<
        Array<{ calls: bigint; input: bigint; output: bigint }>
      >`
        SELECT COUNT(*)::bigint AS calls,
               COALESCE(SUM(("props"->>'inputTokens')::bigint), 0)::bigint AS input,
               COALESCE(SUM(("props"->>'outputTokens')::bigint), 0)::bigint AS output
        FROM "ClientEvent"
        WHERE "name" = ${event('ai_call')} AND "ts" > ${since}`,
      this.prisma.$queryRaw<
        Array<{ purpose: string; calls: bigint; input: bigint; output: bigint }>
      >`
        SELECT COALESCE("props"->>'purpose', 'other') AS purpose,
               COUNT(*)::bigint AS calls,
               COALESCE(SUM(("props"->>'inputTokens')::bigint), 0)::bigint AS input,
               COALESCE(SUM(("props"->>'outputTokens')::bigint), 0)::bigint AS output
        FROM "ClientEvent"
        WHERE "name" = ${event('ai_call')} AND "ts" > ${since}
        GROUP BY 1 ORDER BY 4 DESC, 1`,
      this.prisma.$queryRaw<Array<{ packs: bigint; users: bigint }>>`
        SELECT COUNT(*)::bigint AS packs, COUNT(DISTINCT "userId")::bigint AS users
        FROM "AiPack"
        WHERE "createdAt" > ${since} AND "degradedReason" = 'quota'`,
      this.prisma.$queryRaw<
        Array<{
          packs: bigint;
          authors: bigint;
          p50: number;
          p90: number;
          max: number;
        }>
      >`
        WITH per_author AS (
          SELECT "authorId", COUNT(*) AS packs FROM "Quiz"
          WHERE "status" = 'PRIVATE' AND "createdAt" > ${since}
          GROUP BY "authorId"
        )
        SELECT COALESCE(SUM(packs), 0)::bigint AS packs,
               COUNT(*)::bigint AS authors,
               COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY packs), 0)::float AS p50,
               COALESCE(percentile_cont(0.9) WITHIN GROUP (ORDER BY packs), 0)::float AS p90,
               COALESCE(MAX(packs), 0)::float AS max
        FROM per_author`,
      this.prisma.$queryRaw<
        Array<{
          name: string;
          n: bigint;
          users: bigint;
          rooms: bigint;
          video: bigint;
        }>
      >`
        SELECT "name",
               COUNT(*)::bigint AS n,
               COUNT(DISTINCT "userId")::bigint AS users,
               COUNT(DISTINCT "props"->>'roomId')::bigint AS rooms,
               COUNT(*) FILTER (WHERE "props"->>'video' = 'true')::bigint AS video
        FROM "ClientEvent"
        WHERE "name" LIKE ${`${SERVER_EVENT_PREFIX}%`} AND "ts" > ${since}
        GROUP BY 1`,
    ]);

    const ev = (name: string) => events.find((e) => e.name === event(name));
    return {
      days,
      players: {
        active: num(players[0]?.active),
        hosts: num(players[0]?.hosts),
        byCountry: countries.map((c) => ({
          country: c.country,
          players: num(c.players),
          hosts: num(c.hosts),
        })),
      },
      hosting: {
        matches: num(hosting[0]?.matches),
        // A host's matches on one night (until 06:00 Cairo) are one gathering:
        // what a pass covers.
        gatherings: num(hosting[0]?.gatherings),
        gatheringsPerHost: spread(hosting[0]),
        // Hosted in two or more calendar weeks: who a subscription is for.
        hostsOnTwoPlusWeeks: num(hosting[0]?.regulars),
      },
      tables: {
        freeTable: FREE_TABLE,
        playersPerMatch: spread(tables[0]),
        matchesAboveFreeTable: num(tables[0]?.above),
        hostsAboveFreeTable: num(tables[0]?.above_hosts),
        rooms: num(asked[0]?.rooms),
        roomsAskingBigger: num(asked[0]?.bigger),
        hostsAskingBigger: num(asked[0]?.bigger_hosts),
        noLimitRooms: num(asked[0]?.no_limit),
        seatsFull: {
          times: num(ev('room_seats_full')?.n),
          rooms: num(ev('room_seats_full')?.rooms),
        },
      },
      ai: {
        calls: num(ai[0]?.calls),
        inputTokens: num(ai[0]?.input),
        outputTokens: num(ai[0]?.output),
        byPurpose: aiByPurpose.map((p) => ({
          purpose: p.purpose,
          calls: num(p.calls),
          inputTokens: num(p.input),
          outputTokens: num(p.output),
        })),
        draftQuotaHits: num(ev('ai_draft_quota')?.n),
        usersHittingDraftQuota: num(ev('ai_draft_quota')?.users),
        packsDegradedByQuota: num(packQuota[0]?.packs),
        usersWithDegradedPack: num(packQuota[0]?.users),
      },
      makers: {
        privatePacks: num(makers[0]?.packs),
        authors: num(makers[0]?.authors),
        packsPerAuthor: spread(makers[0]),
        capHits: num(ev('private_pack_cap')?.n),
      },
      calls: {
        joins: num(ev('call_join')?.n),
        rooms: num(ev('call_join')?.rooms),
        joinsWithCamera: num(ev('call_join')?.video),
      },
      signIn: {
        // Each one is a message the provider charges for.
        phoneCodesSent: num(ev('phone_code_sent')?.n),
      },
      streaks: {
        freezesUsed: num(ev('streak_freeze_used')?.n),
        usersUsingFreeze: num(ev('streak_freeze_used')?.users),
        streaksLost: num(ev('streak_lost')?.n),
        usersLosingStreak: num(ev('streak_lost')?.users),
      },
    };
  }
}
