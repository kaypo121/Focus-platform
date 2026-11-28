import { describe, expect, it } from 'vitest';
import { TokenService } from './token.service';
import type { AppConfig } from '../../config/env';

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://x:x@localhost:5432/x',
    API_PORT: 4000,
    API_PUBLIC_URL: 'http://localhost:4000',
    WEB_PUBLIC_URL: 'http://localhost:3000',
    CORS_ORIGINS: 'http://localhost:3000',
    JWT_ACCESS_SECRET: 'a'.repeat(48),
    REFRESH_TOKEN_PEPPER: 'b'.repeat(48),
    ACCESS_TOKEN_TTL_SECONDS: 900,
    REFRESH_TOKEN_TTL_DAYS: 30,
    POLICY_SIGNING_KEY_ID: 'ktest',
    POLICY_SIGNING_PRIVATE_KEY: 'c'.repeat(64),
    POLICY_SIGNING_PUBLIC_KEY: 'd'.repeat(64),
    POLICY_PREVIOUS_SIGNING_KEY_ID: '',
    POLICY_PREVIOUS_SIGNING_PUBLIC_KEY: '',
    EMERGENCY_COOLDOWN_SECONDS: 120,
    CLASSIFIER_PROVIDER: 'heuristic',
    CLASSIFIER_MODEL: 'heuristic-v1',
    CLASSIFIER_BASE_URL: 'https://api.openai.com/v1',
    CLASSIFIER_API_KEY: '',
    CLASSIFIER_TIMEOUT_MS: 6000,
    CLASSIFIER_MIN_CONFIDENCE: 0.6,
    CLASSIFIER_DAILY_CALL_BUDGET: 300,
    CLASSIFIER_DAILY_COST_BUDGET_USD: 2,
    CLASSIFIER_INPUT_COST_PER_1K: 0.00015,
    CLASSIFIER_OUTPUT_COST_PER_1K: 0.0006,
    CLASSIFIER_RATE_LIMIT_PER_MINUTE: 20,
    CLASSIFIER_KILL_SWITCH: false,
    ACTIVITY_RETENTION_DAYS: 30,
    CLASSIFICATION_CACHE_TTL_DAYS: 14,
    SENTRY_DSN: '',
    LOG_LEVEL: 'info',
    corsOrigins: ['http://localhost:3000'],
    signingKeyId: 'ktest',
    signingPrivateKey: 'c'.repeat(64),
    signingPublicKey: 'd'.repeat(64),
    previousKeyId: '',
    previousPublicKey: '',
    ...overrides,
  } as AppConfig;
}

describe('TokenService', () => {
  const service = new TokenService(makeConfig());

  it('signs and verifies an access token round-trip', () => {
    const { token, expiresAt } = service.signAccessToken({ id: 'u1', email: 'a@b.com' });
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    const claims = service.verifyAccessToken(token);
    expect(claims.sub).toBe('u1');
    expect(claims.email).toBe('a@b.com');
    expect(claims.typ).toBe('access');
  });

  it('rejects a token signed with a different secret', () => {
    const other = new TokenService(makeConfig({ JWT_ACCESS_SECRET: 'z'.repeat(48) }));
    const { token } = other.signAccessToken({ id: 'u1', email: 'a@b.com' });
    expect(() => service.verifyAccessToken(token)).toThrow();
  });

  it('rejects a malformed token', () => {
    expect(() => service.verifyAccessToken('garbage')).toThrow();
  });

  it('hashes refresh tokens with the pepper (not plaintext)', () => {
    const { token, hash } = service.generateRefreshToken();
    expect(hash).not.toContain(token);
    expect(hash).toBe(service.hashRefreshToken(token));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('produces stable, distinct refresh token hashes', () => {
    const a = service.generateRefreshToken();
    const b = service.generateRefreshToken();
    expect(a.token).not.toEqual(b.token);
    expect(a.hash).not.toEqual(b.hash);
  });
});