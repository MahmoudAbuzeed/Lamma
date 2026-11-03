import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  normalizeIp,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import type { Request } from 'express';
import { coded } from '../../i18n';

@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    private readonly jwt: JwtService,
  ) {
    super(options, storage, reflector);
  }

  /**
   * Signed-in requests throttle per user, anonymous ones per IP. This guard is
   * global, so it runs before the route's JwtAuthGuard and `req.user` is not
   * set yet: the bearer token is verified here (signature, issuer, expiry; no
   * DB or Redis lookup). A refresh token or a token that fails verification
   * falls back to the IP, so a forged `sub` can never pick someone's bucket.
   */
  protected getTracker(req: Request): Promise<string> {
    const sub = this.verifiedSubject(req.headers?.authorization);
    if (sub) return Promise.resolve(`user:${sub}`);
    const ip = req.ip ?? req.socket?.remoteAddress;
    return Promise.resolve(
      `ip:${ip ? normalizeIp(ip, this.ipv6SubnetPrefix) : 'unknown'}`,
    );
  }

  private verifiedSubject(header: string | undefined): string | null {
    const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
    if (!match) return null;
    try {
      const payload = this.jwt.verify<{ sub?: unknown; typ?: unknown }>(
        match[1],
      );
      if (payload.typ === 'refresh') return null;
      return typeof payload.sub === 'string' && payload.sub
        ? payload.sub
        : null;
    } catch {
      return null;
    }
  }

  protected throwThrottlingException(): Promise<void> {
    throw new HttpException(
      coded('RATE_LIMITED'),
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
