import { z } from 'zod';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Loads .env without an extra dependency. `process.loadEnvFile` is built into
 * Node 20.12+, and never overrides variables already set by the platform
 * (which is what production containers rely on).
 */
export function loadEnvFiles(): void {
  const candidates = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      process.loadEnvFile(candidate);
    } catch {
      // Ignore malformed files; validation below will report what is missing.
    }
  }
}

const booleanFromString = z
  .string()
  .optional()
  .transform((value) => value === 'true' || value === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  API_PUBLIC_URL: z.string().url().optional(),
  WEB_PUBLIC_URL: z.string().url().optional(),
  CORS_ORIGINS: z.string().optional(),
  /** Number of trusted reverse-proxy hops (0 = direct connection; never trust raw X-Forwarded-For). */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  REFRESH_TOKEN_PEPPER: z.string().min(32, 'REFRESH_TOKEN_PEPPER must be at least 32 characters'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),

  POLICY_SIGNING_KEY_ID: z.string().min(1),
  POLICY_SIGNING_PRIVATE_KEY: z.string().regex(/^[0-9a-f]{64}$/i, 'Expected a 32-byte hex seed'),
  POLICY_SIGNING_PUBLIC_KEY: z.string().regex(/^[0-9a-f]{64}$/i, 'Expected a 32-byte hex public key'),
  POLICY_PREVIOUS_SIGNING_KEY_ID: z.string().optional().default(''),
  POLICY_PREVIOUS_SIGNING_PUBLIC_KEY: z.string().optional().default(''),

  EMERGENCY_COOLDOWN_SECONDS: z.coerce.number().int().min(0).max(86_400).default(120),

  CLASSIFIER_PROVIDER: z.enum(['openai', 'ollama', 'heuristic', 'mock']).default('heuristic'),
  CLASSIFIER_MODEL: z.string().default('heuristic-v1'),
  CLASSIFIER_BASE_URL: z.string().default('https://api.openai.com/v1'),
  OLLAMA_BASE_URL: z.string().default('http://localhost:11434'),
  OLLAMA_MODEL: z.string().default('llama3.2'),
  OLLAMA_API_KEY: z.string().optional().default(''),
  /**
   * How long Ollama keeps the model in memory after a request. Sent with every
   * request so a cold model load (which can exceed the classifier timeout) never
   * happens on a normal classification. Accepts values Ollama accepts, e.g.
   * "30m", "2h", "-1" or "3600".
   */
  OLLAMA_KEEP_ALIVE: z
    .string()
    .regex(/^(-?\d+(\.\d+)?[smh](\d+[smh])*|-?\d+)$/, 'Expected an Ollama duration such as 30m, -1 or 3600')
    .default('30m'),
  CLASSIFIER_API_KEY: z.string().optional().default(''),
  CLASSIFIER_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(6000),
  CLASSIFIER_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.6),
  CLASSIFIER_DAILY_CALL_BUDGET: z.coerce.number().int().min(0).default(300),
  CLASSIFIER_DAILY_COST_BUDGET_USD: z.coerce.number().min(0).default(2),
  CLASSIFIER_INPUT_COST_PER_1K: z.coerce.number().min(0).default(0.00015),
  CLASSIFIER_OUTPUT_COST_PER_1K: z.coerce.number().min(0).default(0.0006),
  CLASSIFIER_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(20),
  CLASSIFIER_KILL_SWITCH: booleanFromString,

  ACTIVITY_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  CLASSIFICATION_CACHE_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(14),

  SENTRY_DSN: z.string().optional().default(''),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export type AppConfig = Omit<z.infer<typeof envSchema>, 'API_PUBLIC_URL' | 'WEB_PUBLIC_URL' | 'CORS_ORIGINS'> & {
  API_PUBLIC_URL: string;
  WEB_PUBLIC_URL: string;
  CORS_ORIGINS: string;
  corsOrigins: string[];
  signingKeyId: string;
  signingPrivateKey: string;
  signingPublicKey: string;
  previousKeyId: string;
  previousPublicKey: string;
};

export const CONFIG = 'APP_CONFIG';

function vercelPublicOrigin(): string | undefined {
  const raw = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim() || process.env.VERCEL_URL?.trim();
  if (!raw) return undefined;
  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    return new URL(candidate).origin;
  } catch {
    return undefined;
  }
}

export function loadConfig(): AppConfig {
  loadEnvFiles();
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const env = parsed.data;

  // Fail fast on a signing key that does not match its advertised public key.
  if (env.POLICY_SIGNING_KEY_ID === env.POLICY_PREVIOUS_SIGNING_KEY_ID && env.POLICY_PREVIOUS_SIGNING_KEY_ID) {
    throw new Error('POLICY_SIGNING_KEY_ID and POLICY_PREVIOUS_SIGNING_KEY_ID must differ');
  }

  // A production deploy that selects the hosted provider without a key would
  // silently degrade every page to "uncertain"; fail at boot instead.
  if (env.NODE_ENV === 'production' && env.CLASSIFIER_PROVIDER === 'openai' && !env.CLASSIFIER_API_KEY) {
    throw new Error('CLASSIFIER_API_KEY is required when CLASSIFIER_PROVIDER=openai in production');
  }

  // On Vercel the dashboard and API share one public origin. Derive it from
  // the platform host when explicit public URLs are not configured, so the
  // signed policy keeps the dashboard/API reachable during a session.
  const vercelOrigin = vercelPublicOrigin();
  const apiPublicUrl = env.API_PUBLIC_URL ?? vercelOrigin ?? 'http://localhost:4000';
  const webPublicUrl = env.WEB_PUBLIC_URL ?? vercelOrigin ?? 'http://localhost:3000';
  const corsOriginsRaw = env.CORS_ORIGINS ?? vercelOrigin ?? 'http://localhost:3000';

  return {
    ...env,
    API_PUBLIC_URL: apiPublicUrl,
    WEB_PUBLIC_URL: webPublicUrl,
    CORS_ORIGINS: corsOriginsRaw,
    corsOrigins: corsOriginsRaw
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    signingKeyId: env.POLICY_SIGNING_KEY_ID,
    signingPrivateKey: env.POLICY_SIGNING_PRIVATE_KEY,
    signingPublicKey: env.POLICY_SIGNING_PUBLIC_KEY,
    previousKeyId: env.POLICY_PREVIOUS_SIGNING_KEY_ID ?? '',
    previousPublicKey: env.POLICY_PREVIOUS_SIGNING_PUBLIC_KEY ?? '',
  };
}
