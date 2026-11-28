import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { CONFIG, type AppConfig } from '../../config/env';
import { AppError } from '../../common/app-error';

export type AccessClaims = {
  sub: string;
  email: string;
  jti: string;
  iat: number;
  exp: number;
  typ: 'access';
};

@Injectable()
export class TokenService {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  signAccessToken(user: { id: string; email: string }): { token: string; expiresAt: Date } {
    const jti = randomUUID();
    const token = jwt.sign(
      { sub: user.id, email: user.email, jti, typ: 'access' },
      this.config.JWT_ACCESS_SECRET,
      {
        algorithm: 'HS256',
        expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
        issuer: 'focusguard',
        audience: 'focusguard-clients',
      },
    );
    return { token, expiresAt: new Date(Date.now() + this.config.ACCESS_TOKEN_TTL_SECONDS * 1000) };
  }

  verifyAccessToken(token: string): AccessClaims {
    try {
      const decoded = jwt.verify(token, this.config.JWT_ACCESS_SECRET, {
        algorithms: ['HS256'],
        issuer: 'focusguard',
        audience: 'focusguard-clients',
      });
      if (typeof decoded === 'string' || decoded.typ !== 'access' || !decoded.sub || !decoded.jti) {
        throw AppError.unauthenticated('Malformed access token.');
      }
      return decoded as AccessClaims;
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw new AppError('TOKEN_EXPIRED', 'Access token expired.', 401);
      }
      if (error instanceof AppError) throw error;
      throw AppError.unauthenticated('Invalid access token.');
    }
  }

  generateRefreshToken(): { token: string; hash: string; expiresAt: Date } {
    const token = randomBytes(48).toString('base64url');
    return {
      token,
      hash: this.hashRefreshToken(token),
      expiresAt: new Date(Date.now() + this.config.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000),
    };
  }

  /**
   * Refresh tokens are bearer secrets, so only a keyed hash is persisted. The
   * pepper means a database dump alone cannot be used to mint sessions.
   */
  hashRefreshToken(token: string): string {
    return createHmac('sha256', this.config.REFRESH_TOKEN_PEPPER).update(token).digest('hex');
  }

  hashIp(ip: string | undefined): string | null {
    if (!ip) return null;
    return createHmac('sha256', this.config.REFRESH_TOKEN_PEPPER).update(ip).digest('hex').slice(0, 32);
  }
}
