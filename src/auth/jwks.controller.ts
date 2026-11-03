import { Controller, Get, Header } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import { SKIP_ALL_THROTTLERS } from '../common/throttlers';
import { decodePem, getPublicJwk } from './jwt-keys.util';

@ApiTags('discovery')
@SkipThrottle(SKIP_ALL_THROTTLERS)
@Controller('auth')
export class JwksController {
  constructor(private readonly config: ConfigService) {}

  @Get('jwks')
  @Header('Cache-Control', 'public, max-age=300')
  @Header('Access-Control-Allow-Origin', '*')
  @ApiOperation({
    summary: 'JSON Web Key Set',
    description:
      'Public verification keys for tokens issued by this authorization server. Mirrored at /.well-known/jwks.json via nginx.',
  })
  async jwks() {
    const publicPem = decodePem(
      this.config.get<string>('JWT_PUBLIC_KEY'),
      'JWT_PUBLIC_KEY',
    );
    const kid = this.config.get<string>('JWT_KEY_ID', 'lamma-default');
    const jwk = await getPublicJwk(publicPem, kid);
    return { keys: [jwk] };
  }
}
