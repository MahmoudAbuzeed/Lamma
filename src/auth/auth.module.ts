import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { PhoneAuthService } from './phone-auth.service';
import { PhoneCodeStore } from './phone-code.store';
import { AuthController } from './auth.controller';
import { JwksController } from './jwks.controller';
import { JwtStrategy } from './strategies/jwt.strategy';
import { GoogleIdTokenVerifier } from './google-id-token.verifier';
import { AppleIdTokenVerifier } from './apple-id-token.verifier';
import { AppleChallengeStore } from './apple-challenge.store';
import { AppleTokenClient } from './apple-token.client';
import { AppleAccountService } from './apple-account.service';
import { TurnstileService } from '../common/captcha/turnstile.service';
import { PowService } from '../common/captcha/pow.service';
import { AntiAbuseCronService } from './anti-abuse-cron.service';
import { decodePem } from './jwt-keys.util';
import { acceptedIssuers } from './jwt-issuer';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const privatePem = decodePem(
          configService.get('JWT_PRIVATE_KEY'),
          'JWT_PRIVATE_KEY',
        );
        const publicPem = decodePem(
          configService.get('JWT_PUBLIC_KEY'),
          'JWT_PUBLIC_KEY',
        );
        const issuer = configService.get<string>('OAUTH_ISSUER');
        const keyid = configService.get<string>('JWT_KEY_ID');
        return {
          privateKey: privatePem,
          publicKey: publicPem,
          signOptions: {
            algorithm: 'RS256',
            expiresIn: configService.get('JWT_EXPIRATION', '6h'),
            issuer,
            keyid,
          },
          verifyOptions: {
            algorithms: ['RS256'],
            issuer: acceptedIssuers(issuer),
          },
        };
      },
    }),
  ],
  controllers: [AuthController, JwksController],
  providers: [
    AuthService,
    PhoneAuthService,
    PhoneCodeStore,
    JwtStrategy,
    GoogleIdTokenVerifier,
    AppleIdTokenVerifier,
    AppleChallengeStore,
    AppleTokenClient,
    AppleAccountService,
    TurnstileService,
    PowService,
    AntiAbuseCronService,
  ],
  exports: [AuthService, JwtModule, PassportModule],
})
export class AuthModule {}
