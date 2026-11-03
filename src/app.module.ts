import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { envValidationSchema } from './config/env.validation';
import { UserThrottlerGuard } from './common/guards/user-throttler.guard';
import { RedisThrottlerStorage } from './common/throttler-redis.storage';
import { RedisService } from './redis/redis.service';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { FeatureFlagModule } from './feature-flag/feature-flag.module';
import { MailModule } from './mail/mail.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { JsonSchemaModule } from './common/schema/json-schema.module';
import { AnswerMatchModule } from './answer-match/answer-match.module';
import { ModeModule } from './mode/mode.module';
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
import { RealtimeModule } from './realtime/realtime.module';
import { GameModule } from './realtime/game.module';
import { RoomModule } from './room/room.module';
import { LivekitModule } from './livekit/livekit.module';
import { ShowdownModule } from './showdown/showdown.module';
import { SocialModule } from './social/social.module';
import { PushModule } from './push/push.module';
import { GamificationModule } from './gamification/gamification.module';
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
          process.env.NODE_ENV !== 'production'
            ? {
                target: 'pino-pretty',
                options: { colorize: true, singleLine: true },
              }
            : undefined,
        level: process.env.NODE_ENV !== 'production' ? 'debug' : 'info',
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
        throttlers: [
          { name: 'short', ttl: 1000, limit: 10 },
          { name: 'medium', ttl: 10_000, limit: 60 },
          { name: 'long', ttl: 60_000, limit: 300 },
        ],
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
    AuditModule,
    AuthModule,
    JsonSchemaModule,
    AnswerMatchModule,
    ModeModule,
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
    AdminModule,
    RoomModule,
    LivekitModule,
    ShowdownModule,
    GameModule,
    SocialModule,
    GamificationModule,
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
