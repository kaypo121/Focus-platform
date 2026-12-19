import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { LoggingInterceptor } from './common/logging.interceptor';
import { CONFIG, type AppConfig } from './config/env';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule, { bufferLogs: false });
  const config = app.get<AppConfig>(CONFIG);

  // Sentry is initialised lazily so the API runs without a DSN.
  if (config.SENTRY_DSN) {
    try {
      const Sentry = await import('@sentry/node');
      Sentry.init({ dsn: config.SENTRY_DSN, environment: config.NODE_ENV, tracesSampleRate: 0.1 });
      logger.log('Sentry error reporting enabled');
    } catch (error) {
      logger.warn(`Sentry could not be initialised: ${(error as Error).message}`);
    }
  }

  app.use(
    helmet({
      // The Swagger UI ships inline scripts; the API itself serves JSON only.
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  const allowedOrigins = config.corsOrigins;
  app.enableCors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return callback(null, true); // extension service workers / curl
      const allowed = allowedOrigins.some((rule) => {
        if (rule === '*') return true;
        if (rule.endsWith('*')) return origin.startsWith(rule.slice(0, -1));
        return rule === origin;
      });
      // Disallowed origins just get no CORS headers (the browser blocks them); throwing here caused a 500.
      callback(null, allowed);
    },
    credentials: true,
    allowedHeaders: ['content-type', 'authorization', 'idempotency-key', 'x-request-id'],
    exposedHeaders: ['x-request-id', 'idempotent-replay', 'retry-after'],
  });

  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ApiExceptionFilter());
  app.useGlobalInterceptors(new LoggingInterceptor());
  app.enableShutdownHooks();

  const swaggerConfig = new DocumentBuilder()
    .setTitle('FocusGuard API')
    .setDescription(
      'Goal-aware focus platform API. Request and response bodies are defined by the shared Zod contracts in packages/contracts and documented in docs/api.',
    )
    .setVersion('1.0')
    .addBearerAuth()
    .addTag('auth')
    .addTag('devices')
    .addTag('goals')
    .addTag('restrictions')
    .addTag('sessions')
    .addTag('classification')
    .addTag('activity')
    .addTag('analytics')
    .addTag('account')
    .addTag('flags')
    .addTag('health')
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  await app.listen(config.API_PORT);
  logger.log(`FocusGuard API listening on ${config.API_PUBLIC_URL} (${config.NODE_ENV})`);
  logger.log(`Classifier provider: ${config.CLASSIFIER_PROVIDER} / ${config.CLASSIFIER_MODEL}`);
}

bootstrap().catch((error) => {
  // eslint-disable-next-line no-console
  console.error('Failed to start API:', error);
  process.exit(1);
});
