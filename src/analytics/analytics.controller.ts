import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { AdminGuard } from '../common/guards/admin.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { MonetizationReportService } from './monetization-report.service';
import { SERVER_EVENT_PREFIX } from './server-events';

class ClientEventDto {
  @Matches(/^[a-z][a-z0-9_.]{1,60}$/) name: string;
  @IsOptional() @IsObject() props?: Record<string, unknown>;
  @IsInt() @Min(0) ts: number;
  @IsOptional() @IsString() @MaxLength(64) sessionId?: string;
}

class BatchDto {
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ClientEventDto)
  events: ClientEventDto[];
}

/** First-party product analytics: the client batches named events; admins read daily summaries. */
@ApiTags('analytics')
@Controller()
export class AnalyticsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly report: MonetizationReportService,
  ) {}

  @ApiBearerAuth('bearer')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ medium: { limit: 20, ttl: 10_000 } })
  @Post('analytics/events')
  @ApiOperation({
    summary:
      'Batch of client events (names: screen_view, room_open, quiz_start, …)',
  })
  async ingest(@Body() dto: BatchDto, @CurrentUser('id') userId?: string) {
    const now = Date.now();
    // The `srv.` names are the server's own; one sent by a client is dropped.
    const events = dto.events.filter(
      (e) => !e.name.startsWith(SERVER_EVENT_PREFIX),
    );
    await this.prisma.clientEvent.createMany({
      data: events.map((e) => ({
        userId: userId ?? null,
        name: e.name,
        props: (e.props ?? {}) as Prisma.InputJsonValue,
        sessionId: e.sessionId ?? null,
        ts: new Date(Math.min(e.ts, now + 60_000)),
      })),
    });
    return { accepted: events.length };
  }

  @ApiBearerAuth('bearer')
  @UseGuards(AdminGuard)
  @Get('admin/analytics/monetization')
  @ApiOperation({
    summary:
      'What hosts and players use that a plan could sell: table sizes, hosting habits, AI, packs, calls, streaks, countries',
  })
  monetization(@Query('days') days = '28') {
    return this.report.report(Math.min(90, Math.max(1, Number(days) || 28)));
  }

  @ApiBearerAuth('bearer')
  @UseGuards(AdminGuard)
  @Get('admin/analytics/summary')
  async summary(@Query('days') days = '7') {
    const n = Math.min(90, Math.max(1, Number(days) || 7));
    const rows = await this.prisma.$queryRaw<
      Array<{ day: string; name: string; n: bigint; users: bigint }>
    >`
      SELECT to_char("ts", 'YYYY-MM-DD') AS day, "name", COUNT(*)::bigint AS n, COUNT(DISTINCT "userId")::bigint AS users
      FROM "ClientEvent" WHERE "ts" > NOW() - (${n} || ' days')::interval GROUP BY 1, 2 ORDER BY 1 DESC, 3 DESC`;
    const dau = await this.prisma.$queryRaw<
      Array<{ day: string; users: bigint }>
    >`
      SELECT to_char("createdAt", 'YYYY-MM-DD') AS day, COUNT(DISTINCT "userId")::bigint AS users FROM "QuizPlay" WHERE "createdAt" > NOW() - (${n} || ' days')::interval GROUP BY 1 ORDER BY 1 DESC`;
    return {
      days: n,
      events: rows.map((r) => ({
        ...r,
        n: Number(r.n),
        users: Number(r.users),
      })),
      dailyActivePlayers: dau.map((r) => ({
        day: r.day,
        users: Number(r.users),
      })),
    };
  }
}
