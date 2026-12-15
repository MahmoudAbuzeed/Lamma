import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import type { AddressInfo } from 'net';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/main';
import { PrismaService } from '../../src/prisma/prisma.service';
import { RedisService } from '../../src/redis/redis.service';
import { MailService } from '../../src/mail/mail.service';
import { PhoneCodeService } from '../../src/phone-code/phone-code.service';
import { AiService } from '../../src/ai/ai.service';
import { GoogleIdTokenVerifier } from '../../src/auth/google-id-token.verifier';
import { AppleIdTokenVerifier } from '../../src/auth/apple-id-token.verifier';
import { AppleTokenClient } from '../../src/auth/apple-token.client';
import { FeatureFlagService } from '../../src/feature-flag/feature-flag.service';
import { QueueService } from '../../src/queue/queue.service';
import { QUEUES } from '../../src/queue/queue.constants';
import { FakeMailService } from './fakes/mail.fake';
import { FakePhoneCodeService } from './fakes/phone-code.fake';
import { FakeAiService } from './fakes/ai.fake';
import {
  FakeAppleTokenClient,
  FakeAppleVerifier,
  FakeGoogleVerifier,
} from './fakes/identity.fake';

export interface TestApp {
  app: NestExpressApplication;
  /** supertest agent rooted at the listening server; paths include `/api`. */
  http: ReturnType<typeof request>;
  /** `http://127.0.0.1:<port>`; sockets connect to `${baseUrl}/game`. */
  baseUrl: string;
  prisma: PrismaService;
  redis: RedisService;
  mail: FakeMailService;
  phoneCodes: FakePhoneCodeService;
  ai: FakeAiService;
  /** Apple's token and revoke endpoints: what was revoked, and an outage switch. */
  apple: FakeAppleTokenClient;
  flags: FeatureFlagService;
  close(): Promise<void>;
}

export interface CreateTestAppOptions {
  /** Extra provider overrides applied after the default fakes. */
  overrides?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
}

/**
 * Boots the full AppModule in-process on a random port with the production
 * pipeline (configureApp), real Postgres and Redis, and fakes for every
 * outbound provider: mail, phone codes, AI, Google and Apple sign-in (Apple's
 * token and revoke endpoints included). LiveKit,
 * push, TTS and STT run for real and degrade without credentials, as in
 * production.
 */
export async function createTestApp(
  opts: CreateTestAppOptions = {},
): Promise<TestApp> {
  const mail = new FakeMailService();
  const phoneCodes = new FakePhoneCodeService();
  const ai = new FakeAiService();
  const apple = new FakeAppleTokenClient();
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailService)
    .useValue(mail)
    .overrideProvider(PhoneCodeService)
    .useValue(phoneCodes)
    .overrideProvider(AiService)
    .useValue(ai)
    .overrideProvider(GoogleIdTokenVerifier)
    .useValue(new FakeGoogleVerifier())
    .overrideProvider(AppleIdTokenVerifier)
    .useValue(new FakeAppleVerifier())
    .overrideProvider(AppleTokenClient)
    .useValue(apple);
  if (opts.overrides) builder = opts.overrides(builder);
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: process.env.TEST_LOG_LEVEL ? undefined : false,
  });
  const ioAdapter = configureApp(app);
  await app.listen(0, '127.0.0.1');
  const port = (app.getHttpServer().address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    app,
    http: request(app.getHttpServer()),
    baseUrl,
    prisma: app.get(PrismaService),
    redis: app.get(RedisService),
    mail,
    phoneCodes,
    ai,
    apple,
    flags: app.get(FeatureFlagService),
    async close() {
      // Delayed jobs (match timers, bot moves) would otherwise fire in the
      // next file's app after this one's connections are closed.
      const queues = app.get(QueueService);
      for (const name of Object.values(QUEUES))
        await queues
          .queue(name)
          .drain(true)
          .catch(() => undefined);
      await app.close();
      await ioAdapter.close();
    },
  };
}

/** Clears the rate-limit counters so one suite's traffic never throttles the next. */
export async function resetThrottles(
  t: TestApp | INestApplication,
): Promise<void> {
  const redis = 'redis' in t ? t.redis : t.get(RedisService);
  const keys = await redis.client.keys('throttle:*');
  if (keys.length) await redis.client.del(...keys);
}
