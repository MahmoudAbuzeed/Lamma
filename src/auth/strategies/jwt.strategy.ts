import {
  Injectable,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { decodePem } from '../jwt-keys.util';

export interface JwtPayload {
  sub: string;
  email: string;
  typ?: 'access' | 'refresh';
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
      issuer,
    });
  }

  async validate(payload: JwtPayload): Promise<AuthUser> {
    if (payload.typ === 'refresh') {
      throw new UnauthorizedException('Refresh token cannot be used as access');
    }
    const user = await this.prisma.user.findUnique({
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
    });
    if (!user) throw new UnauthorizedException();
    if (!user.isEmailVerified) {
      throw new UnauthorizedException('Email not verified');
    }
    if (user.isBanned) {
      throw new ForbiddenException(
        user.banReason
          ? `Your account has been suspended: ${user.banReason}`
          : 'Your account has been suspended.',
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
