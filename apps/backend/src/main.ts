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
      // Swagger UI ships inline scripts and is served only outside production.
      contentSecurityPolicy: config.NODE_ENV === 'production' ? undefined : false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app
    .getHttpAdapter()
    .getInstance()
    .set('trust proxy', config.TRUST_PROXY_HOPS > 0 ? config.TRUST_PROXY_HOPS : false);

  const allowedOrigins = config.corsOrigins;
  app.enableCors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return callback(null, true); // extension service workers / curl
      const allowed = allowedOrigins.some((rule) => originAllowed(origin, rule));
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
  if (config.NODE_ENV !== 'production') {
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  // Vercel Functions inject PORT; local and container runs keep using API_PORT.
  const port = Number(process.env.PORT) || config.API_PORT;
  await app.listen(port);
  logger.log(`FocusGuard API listening on ${config.API_PUBLIC_URL} (${config.NODE_ENV})`);
  const classifierModel =
    config.CLASSIFIER_PROVIDER === 'ollama' ? config.OLLAMA_MODEL : config.CLASSIFIER_MODEL;
  logger.log(`Classifier provider: ${config.CLASSIFIER_PROVIDER} / ${classifierModel}`);
}

/** Exact origins by default; only Chrome extension ids and explicit subdomain wildcards are special-cased. */
function originAllowed(origin: string, rule: string): boolean {
  if (rule === '*') return false;
  if (rule === 'chrome-extension://*') return /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
  if (rule.startsWith('https://*.') || rule.startsWith('http://*.')) {
    const scheme = rule.slice(0, rule.indexOf('://') + 3);
    const suffix = rule.slice(scheme.length + 1);
    if (!origin.startsWith(scheme)) return false;
    const host = origin.slice(scheme.length).toLowerCase();
    return host.endsWith(suffix) && host.length > suffix.length;
  }
  return rule === origin;
}

bootstrap().catch((error) => {
  // eslint-disable-next-line no-console
  console.error('Failed to start API:', error);
  process.exit(1);
});
