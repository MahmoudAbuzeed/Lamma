import {
  Injectable,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { decodePem } from '../jwt-keys.util';
import { acceptedIssuers } from '../jwt-issuer';
import { sessionsRevokedKey } from '../auth.service';
import { coded } from '../../i18n';

export interface JwtPayload {
  sub: string;
  email: string;
  typ?: 'access' | 'refresh';
  iat?: number;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  isGuest: boolean;
  locale: string;
  trustLevel: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private prisma: PrismaService,
    private redis: RedisService,
  ) {
    const publicPem = decodePem(
      configService.get<string>('JWT_PUBLIC_KEY'),
      'JWT_PUBLIC_KEY',
    );
    const issuer = configService.get<string>('OAUTH_ISSUER');
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: publicPem,
      algorithms: ['RS256'],
      issuer: acceptedIssuers(issuer),
    });
  }

  async validate(payload: JwtPayload): Promise<AuthUser> {
    if (payload.typ === 'refresh') {
      throw new UnauthorizedException(coded('REFRESH_AS_ACCESS'));
    }
    const [user, revokedAt] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: {
          id: true,
          email: true,
          name: true,
          isAdmin: true,
          isGuest: true,
          isBanned: true,
          banReason: true,
          isEmailVerified: true,
          locale: true,
          trustLevel: true,
        },
      }),
      this.redis.client.get(sessionsRevokedKey(payload.sub)),
    ]);
    if (!user) throw new UnauthorizedException(coded('UNAUTHORIZED'));
    if (revokedAt && (payload.iat ?? 0) * 1000 < Number(revokedAt)) {
      throw new UnauthorizedException(coded('SESSION_SIGNED_OUT'));
    }
    if (!user.isEmailVerified) {
      throw new UnauthorizedException(coded('EMAIL_NOT_VERIFIED'));
    }
    if (user.isBanned) {
      throw new ForbiddenException(
        user.banReason
          ? coded('ACCOUNT_SUSPENDED_REASON', { reason: user.banReason })
          : coded('ACCOUNT_SUSPENDED'),
      );
    }
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      isAdmin: user.isAdmin,
      isGuest: user.isGuest,
      locale: user.locale,
      trustLevel: user.trustLevel,
    };
  }
}
