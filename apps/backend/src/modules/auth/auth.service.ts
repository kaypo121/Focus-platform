import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AuthResponse, AuthUser, TokenPair } from '@focusguard/contracts';
import type { LoginRequest, RegisterRequest } from '@focusguard/contracts';
import { CONFIG, type AppConfig } from '../../config/env';
import { AppError } from '../../common/app-error';
import { AuditService } from '../../common/audit.service';
import { RateLimitService } from '../../common/rate-limit.service';
import { AuthRepository } from './auth.repository';
import { hashPassword, verifyPassword } from './password';
import { TokenService } from './token.service';
import type { User } from '../../db/schema';

export type RequestMeta = { ip?: string; userAgent?: string };

@Injectable()
export class AuthService {
  private readonly logger = new Logger('AuthService');
  private dummyHash: string | null = null;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(AuthRepository) private readonly repo: AuthRepository,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async register(input: RegisterRequest, meta: RequestMeta): Promise<AuthResponse> {
    this.limit(`register:${meta.ip ?? 'unknown'}`, 10, 60 * 60 * 1000);

    const existing = await this.repo.findUserByEmail(input.email);
    if (existing) {
      throw new AppError('CONFLICT', 'An account with this email already exists.', 409);
    }

    let user: User;
    try {
      user = await this.repo.createUser({
        email: input.email,
        passwordHash: await hashPassword(input.password),
        displayName: input.displayName,
      });
    } catch (error) {
      // Unique violation from a concurrent registration.
      if (isUniqueViolation(error)) {
        throw new AppError('CONFLICT', 'An account with this email already exists.', 409);
      }
      throw error;
    }

    await this.audit.record(user.id, 'auth.register', {});
    return { user: toAuthUser(user), tokens: await this.issueTokens(user, null, meta) };
  }

  async login(input: LoginRequest, meta: RequestMeta): Promise<AuthResponse> {
    this.limit(`login:ip:${meta.ip ?? 'unknown'}`, 20, 5 * 60 * 1000);
    this.limit(`login:email:${input.email}`, 8, 5 * 60 * 1000);

    const user = await this.repo.findUserByEmail(input.email);
    const passwordOk = user
      ? await verifyPassword(user.passwordHash, input.password)
      : await this.verifyDummyPassword(input.password);

    if (!user || !passwordOk) {
      await this.audit.record(user?.id ?? null, 'auth.login_failed', { emailHash: hashEmail(input.email) });
      throw AppError.invalidCredentials();
    }

    await this.audit.record(user.id, 'auth.login', {});
    return { user: toAuthUser(user), tokens: await this.issueTokens(user, null, meta) };
  }

  /**
   * Rotating refresh tokens with reuse detection.
   *
   * Presenting a token that was already rotated means the token leaked: the
   * whole family is revoked and the session must be re-established.
   */
  async refresh(refreshToken: string, meta: RequestMeta): Promise<AuthResponse> {
    this.limit(`refresh:${meta.ip ?? 'unknown'}`, 60, 5 * 60 * 1000);
    const tokenHash = this.tokens.hashRefreshToken(refreshToken);
    const stored = await this.repo.findByHash(tokenHash);
    if (!stored) throw new AppError('UNAUTHENTICATED', 'Refresh token is not recognised.', 401);

    if (stored.revokedAt) {
      const revoked = await this.repo.revokeFamily(stored.familyId);
      await this.audit.record(stored.userId, 'auth.refresh_reuse_detected', {
        familyId: stored.familyId,
        revokedTokens: revoked,
      });
      this.logger.warn(
        JSON.stringify({ event: 'refresh_token_reuse', userId: stored.userId, familyId: stored.familyId }),
      );
      throw new AppError('TOKEN_REUSED', 'This session was already rotated. Please sign in again.', 401);
    }

    if (stored.expiresAt.getTime() <= Date.now()) {
      throw new AppError('TOKEN_EXPIRED', 'Refresh token expired. Please sign in again.', 401);
    }

    const user = await this.repo.findUserById(stored.userId);
    if (!user) throw new AppError('UNAUTHENTICATED', 'Account no longer exists.', 401);

    const next = this.tokens.generateRefreshToken();
    const rotated = await this.repo.revokeIfActive(stored.id, null);
    if (!rotated) {
      const revoked = await this.repo.revokeFamily(stored.familyId);
      await this.audit.record(stored.userId, 'auth.refresh_reuse_detected', {
        familyId: stored.familyId,
        revokedTokens: revoked,
        concurrent: true,
      });
      throw new AppError('TOKEN_REUSED', 'This session was already rotated. Please sign in again.', 401);
    }

    const newId = await this.repo.insertRefreshToken({
      userId: stored.userId,
      tokenHash: next.hash,
      familyId: stored.familyId,
      deviceId: stored.deviceId,
      expiresAt: next.expiresAt,
      userAgent: meta.userAgent ?? null,
      ipHash: this.tokens.hashIp(meta.ip),
    });
    await this.repo.revokeIfActive(stored.id, newId);

    await this.audit.record(user.id, 'auth.refresh', { deviceId: stored.deviceId });
    return {
      user: toAuthUser(user),
      tokens: {
        accessToken: this.tokens.signAccessToken(user).token,
        refreshToken: next.token,
        accessTokenExpiresAt: new Date(
          Date.now() + this.config.ACCESS_TOKEN_TTL_SECONDS * 1000,
        ).toISOString(),
        refreshTokenExpiresAt: next.expiresAt.toISOString(),
        tokenType: 'Bearer',
      },
    };
  }

  async logout(userId: string, refreshToken?: string, allDevices = false): Promise<void> {
    if (allDevices) {
      const count = await this.repo.revokeAllForUser(userId);
      await this.audit.record(userId, 'auth.logout_all', { revokedTokens: count });
      return;
    }
    if (refreshToken) {
      const stored = await this.repo.findByHash(this.tokens.hashRefreshToken(refreshToken));
      if (stored && stored.userId === userId) {
        await this.repo.revokeIfActive(stored.id, null);
      }
    }
    await this.audit.record(userId, 'auth.logout', {});
  }

  async me(userId: string): Promise<AuthUser> {
    const user = await this.repo.findUserById(userId);
    if (!user) throw AppError.notFound('Account');
    return toAuthUser(user);
  }

  private async issueTokens(user: User, deviceId: string | null, meta: RequestMeta): Promise<TokenPair> {
    const refresh = this.tokens.generateRefreshToken();
    const access = this.tokens.signAccessToken(user);
    await this.repo.insertRefreshToken({
      userId: user.id,
      tokenHash: refresh.hash,
      familyId: randomUUID(),
      deviceId,
      expiresAt: refresh.expiresAt,
      userAgent: meta.userAgent ?? null,
      ipHash: this.tokens.hashIp(meta.ip),
    });
    return {
      accessToken: access.token,
      refreshToken: refresh.token,
      accessTokenExpiresAt: access.expiresAt.toISOString(),
      refreshTokenExpiresAt: refresh.expiresAt.toISOString(),
      tokenType: 'Bearer',
    };
  }

  private limit(key: string, max: number, windowMs: number): void {
    const result = this.rateLimit.consume(key, max, windowMs);
    if (!result.allowed) throw AppError.rateLimited(result.retryAfterSeconds);
  }

  /** Equalises timing for unknown accounts to reduce user enumeration. */
  private async verifyDummyPassword(password: string): Promise<boolean> {
    if (!this.dummyHash) {
      this.dummyHash = await hashPassword(randomUUID());
    }
    await verifyPassword(this.dummyHash, password);
    return false;
  }
}

function toAuthUser(user: User): AuthUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt.toISOString(),
  };
}

function hashEmail(email: string): string {
  // Not a security control; just avoids storing raw emails in failed-login audit rows.
  return Buffer.from(email).toString('base64').slice(0, 24);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505';
}
