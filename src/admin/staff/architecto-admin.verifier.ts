import {
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { decodeJwt, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { coded } from '../../i18n';
import {
  ARCHITECTO_KEYS,
  STAFF_AUDIENCE,
  STAFF_TOKEN_TYPE,
} from './staff.constants';

export interface ArchitectoAdminClaims {
  sub: string;
  email: string;
  name: string;
}

/** True when the bearer token says it was signed for Lamma admin. */
export function looksLikeStaffToken(token: string): boolean {
  try {
    const claims = decodeJwt(token);
    const aud = claims.aud;
    return (
      claims.typ === STAFF_TOKEN_TYPE ||
      aud === STAFF_AUDIENCE ||
      (Array.isArray(aud) && aud.includes(STAFF_AUDIENCE))
    );
  } catch {
    return false;
  }
}

/**
 * Verifies a token Architecto signed for one of its admins
 * (`POST /api/admin/lamma/token` there). Off unless both
 * ARCHITECTO_JWKS_URL and ARCHITECTO_ISSUER are set.
 */
@Injectable()
export class ArchitectoAdminVerifier {
  private readonly issuer: string;

  constructor(
    config: ConfigService,
    @Optional()
    @Inject(ARCHITECTO_KEYS)
    private readonly keys: JWTVerifyGetKey | null,
  ) {
    this.issuer = config.get<string>('ARCHITECTO_ISSUER') || '';
  }

  get enabled(): boolean {
    return Boolean(this.keys && this.issuer);
  }

  async verify(token: string): Promise<ArchitectoAdminClaims> {
    if (!this.keys || !this.issuer) {
      throw new UnauthorizedException(coded('UNAUTHORIZED'));
    }
    let payload: Record<string, unknown>;
    try {
      const result = await jwtVerify(token, this.keys, {
        issuer: this.issuer,
        audience: STAFF_AUDIENCE,
        algorithms: ['RS256'],
      });
      payload = result.payload;
    } catch {
      throw new UnauthorizedException(coded('UNAUTHORIZED'));
    }
    const sub = typeof payload.sub === 'string' ? payload.sub : '';
    const email = typeof payload.email === 'string' ? payload.email : '';
    if (payload.typ !== STAFF_TOKEN_TYPE || !sub || !email) {
      throw new UnauthorizedException(coded('UNAUTHORIZED'));
    }
    const name =
      typeof payload.name === 'string' && payload.name.trim()
        ? payload.name.trim()
        : email;
    return { sub, email, name };
  }
}
