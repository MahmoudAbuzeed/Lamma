import { NestFactory } from '@nestjs/core';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { json, raw, urlencoded } from 'express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { APP_LINK_ROUTES } from './app-link/app-link.controller';
import { AppLinkService } from './app-link/app-link.service';
import {
  SITE_DIR,
  SITE_PREFIX,
  siteHeaders,
} from './app-link/landing/landing.assets';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { flattenValidationErrors } from './common/validation';
import { coded, SUPPORTED_LOCALES } from './i18n';
import { RedisIoAdapter } from './realtime/redis-io.adapter';
import { RedisService } from './redis/redis.service';
import { initSentry } from './sentry';

initSentry();

export function buildOpenApi(app: NestExpressApplication, issuer: string) {
  const config = new DocumentBuilder()
    .setTitle('Lamma API')
    .setDescription(
      'Quizzes, modes, live rooms, Showdown, creator studio and gamification. ' +
        'Socket.IO events are documented in contracts/events.md.',
    )
    .setVersion('0.1')
    .addServer(`${issuer}/api`, 'Local')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      'bearer',
    )
    .addGlobalParameters({
      name: 'Accept-Language',
      in: 'header',
      required: false,
      schema: { type: 'string', enum: [...SUPPORTED_LOCALES] },
      description:
        'Locale for server-written text before sign-in; the saved user locale wins afterwards.',
    })
    .build();
  return SwaggerModule.createDocument(app, config);
}

/**
 * The HTTP and socket pipeline shared by the server and the e2e harness, so
 * tests exercise exactly what production runs. Returns the socket adapter so
 * callers that own the app's lifetime can close its Redis connections.
 */
export function configureApp(app: NestExpressApplication): RedisIoAdapter {
  // One proxy hop (the ALB) so req.ip is the client, not the load balancer.
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false }));

  // rawBody is needed for webhook signature checks (LiveKit, Paymob, RevenueCat).
  app.use(
    json({
      limit: '2mb',
      verify: (req: Request, _res: Response, buf: Buffer) => {
        (req as Request & { rawBody: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(urlencoded({ extended: true, limit: '2mb' }));
  // Local-disk media driver: binary uploads land on our own endpoint.
  app.use('/api/files/upload', raw({ type: '*/*', limit: '60mb' }));
  // LiveKit signs the exact body (application/webhook+json).
  app.use('/api/livekit/webhook', raw({ type: '*/*', limit: '1mb' }));

  const configService = app.get(ConfigService);
  // The link host's files and share pages sit at the root, where the OS and browsers look.
  app.setGlobalPrefix('api', { exclude: APP_LINK_ROUTES });
  // The link host's home page, Lamma's landing page. Excluding '/' from the
  // prefix would also move the API's own root (`GET /api`), so it is answered
  // before the router.
  const links = app.get(AppLinkService);
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path !== '/' || (req.method !== 'GET' && req.method !== 'HEAD'))
      return next();
    res
      .type('html')
      .vary('Accept-Language')
      .setHeader('Cache-Control', 'public, max-age=300')
      .send(links.homePage(req.query.lang, req.headers['accept-language']));
  });
  // Its styles, scripts and pictures: the files of `site/`.
  app.useStaticAssets(SITE_DIR, {
    prefix: SITE_PREFIX,
    index: false,
    setHeaders: (res: Response, file: string) =>
      siteHeaders(res, file, typeof res.req.query.v === 'string'),
  });

  const issuer = configService.get<string>(
    'API_PUBLIC_URL',
    'http://localhost:3100',
  );
  const document = buildOpenApi(app, issuer);
  SwaggerModule.setup('api/docs', app, document, {
    jsonDocumentUrl: 'api/docs-json',
    swaggerOptions: { persistAuthorization: true },
  });

  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      exceptionFactory: (errors) =>
        new BadRequestException(
          coded('VALIDATION', undefined, {
            details: flattenValidationErrors(errors),
          }),
        ),
    }),
  );

  const corsOrigins = configService.get<string>('CORS_ORIGINS', '');
  app.enableCors({
    origin: corsOrigins ? corsOrigins.split(',').map((s) => s.trim()) : true,
    credentials: true,
    // Browsers ask before every cross-site call with a bearer token (the
    // Architecto admin pages); without this they forget the answer after 5 s,
    // doubling the round trips. Chrome keeps it at most 2 h.
    maxAge: 7200,
  });

  const ioAdapter = new RedisIoAdapter(app, app.get(RedisService));
  ioAdapter.connectToRedis();
  app.useWebSocketAdapter(ioAdapter);

  return ioAdapter;
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));

  configureApp(app);

  app.enableShutdownHooks();

  const port = app.get(ConfigService).get<number>('PORT', 3000);
  await app.listen(port, '0.0.0.0');
  app.get(Logger).log(`API listening on http://0.0.0.0:${port}/api`);
}
// Only start the server when run directly; tools/export-contracts.ts imports buildOpenApi.
if (require.main === module) void bootstrap();
