import { Inject, Injectable, type CanActivate, type ExecutionContext, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { TokenService } from '../modules/auth/token.service';
import { AppError } from './app-error';

export type AuthenticatedUser = {
  id: string;
  email: string;
  tokenId: string;
  tokenExpiresAt: number;
};

export const PUBLIC_ROUTE = 'focusguard:public';
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC_ROUTE, true);

export type RequestWithUser = Request & {
  user?: AuthenticatedUser;
  requestId?: string;
};

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TokenService) private readonly tokens: TokenService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const header = request.header('authorization');
    if (!header?.startsWith('Bearer ')) {
      throw AppError.unauthenticated('A bearer access token is required.');
    }
    const token = header.slice('Bearer '.length).trim();
    const claims = this.tokens.verifyAccessToken(token);
    request.user = {
      id: claims.sub,
      email: claims.email,
      tokenId: claims.jti,
      tokenExpiresAt: claims.exp,
    };
    return true;
  }
}
