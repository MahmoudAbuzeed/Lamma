import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { envValidationSchema } from './config/env.validation';
import { UserThrottlerGuard } from './common/guards/user-throttler.guard';
import { RedisThrottlerStorage } from './common/throttler-redis.storage';
import { THROTTLERS } from './common/throttlers';
import { RedisService } from './redis/redis.service';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { FeatureFlagModule } from './feature-flag/feature-flag.module';
import { MailModule } from './mail/mail.module';
import { PhoneCodeModule } from './phone-code/phone-code.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { JsonSchemaModule } from './common/schema/json-schema.module';
import { AnswerMatchModule } from './answer-match/answer-match.module';
import { ModeModule } from './mode/mode.module';
import { GamesModule } from './games/games.module';
import { AppLinkModule } from './app-link/app-link.module';
import { QuizModule } from './quiz/quiz.module';
import { QueueModule } from './queue/queue.module';
import { MediaModule } from './media/media.module';
import { TaxonomyModule } from './taxonomy/taxonomy.module';
import { AiModule } from './ai/ai.module';
import { TtsModule } from './tts/tts.module';
import { RecognitionModule } from './recognition/recognition.module';
import { StudioModule } from './studio/studio.module';
import { CurationModule } from './curation/curation.module';
import { CommunityModule } from './community/community.module';
import { DiscoveryModule } from './discovery/discovery.module';
import { AdminModule } from './admin/admin.module';
import { StaffModule } from './admin/staff/staff.module';
import { AdminContentModule } from './admin/content/admin-content.module';
import { AdminOpsModule } from './admin/ops/admin-ops.module';
import { RealtimeModule } from './realtime/realtime.module';
import { GameModule } from './realtime/game.module';
import { RoomModule } from './room/room.module';
import { LivekitModule } from './livekit/livekit.module';
import { ShowdownModule } from './showdown/showdown.module';
import { ModerationModule } from './moderation/moderation.module';
import { SocialModule } from './social/social.module';
import { PushModule } from './push/push.module';
import { GamificationModule } from './gamification/gamification.module';
// After the match engine and the quiz service, which the riddles' imports lead back to.
import { RiddlesModule } from './riddles/riddles.module';
import { BoardsModule } from './boards/boards.module';
import { DareStoreModule, DaresModule } from './dares/dares.module';
import { DecorModule } from './decor/decor.module';
import { OccasionModule } from './occasion/occasion.module';
import { PlaylistModule } from './playlist/playlist.module';
import { PackModule } from './pack/pack.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { MetricsService } from './common/metrics.service';
import { SubscriptionModule } from './subscription/subscription.module';
import { AppController } from './app.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envValidationSchema,
      validationOptions: { abortEarly: true },
    }),
    LoggerModule.forRoot({
      pinoHttp: {
        transport:
          process.env.NODE_ENV === 'development' || !process.env.NODE_ENV
            ? {
                target: 'pino-pretty',
                options: { colorize: true, singleLine: true },
              }
            : undefined,
        level:
          process.env.LOG_LEVEL ||
          (process.env.NODE_ENV !== 'production' ? 'debug' : 'info'),
        autoLogging: {
          ignore: (req) => req.url === '/api/health',
        },
        redact: ['req.headers.authorization', 'req.headers.cookie'],
      },
    }),
    ScheduleModule.forRoot(),
    // Counters live in Redis so limits hold across ECS tasks.
    ThrottlerModule.forRootAsync({
      inject: [RedisService],
      useFactory: (redis: RedisService) => ({
        throttlers: [...THROTTLERS],
        storage: new RedisThrottlerStorage(redis.client),
      }),
    }),
    PrismaModule,
    RedisModule,
    QueueModule,
    RealtimeModule,
    PushModule,
    FeatureFlagModule,
    MailModule,
    PhoneCodeModule,
    AuditModule,
    AuthModule,
    JsonSchemaModule,
    AnswerMatchModule,
    ModeModule,
    GamesModule,
    AppLinkModule,
    AiModule,
    TtsModule,
    MediaModule,
    RecognitionModule,
    QuizModule,
    TaxonomyModule,
    StudioModule,
    CurationModule,
    CommunityModule,
    DiscoveryModule,
    StaffModule,
    AdminModule,
    AdminContentModule,
    AdminOpsModule,
    RoomModule,
    LivekitModule,
    ShowdownModule,
    ModerationModule,
    GameModule,
    SocialModule,
    GamificationModule,
    RiddlesModule,
    BoardsModule,
    DareStoreModule,
    DaresModule,
    DecorModule,
    OccasionModule,
    PlaylistModule,
    PackModule,
    AnalyticsModule,
    SubscriptionModule,
  ],
  controllers: [AppController],
  providers: [
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    MetricsService,
  ],
})
export class AppModule {}
