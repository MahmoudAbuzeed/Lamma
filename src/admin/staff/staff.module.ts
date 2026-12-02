import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet } from 'jose';
import { ArchitectoAdminVerifier } from './architecto-admin.verifier';
import { StaffAuthService } from './staff-auth.service';
import { StaffIdentityService } from './staff-identity.service';
import { ARCHITECTO_KEYS } from './staff.constants';

/**
 * Global because AdminGuard runs in every module that has admin routes
 * (admin, curation, pack, subscription, analytics).
 */
@Global()
@Module({
  providers: [
    {
      provide: ARCHITECTO_KEYS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const url = config.get<string>('ARCHITECTO_JWKS_URL');
        return url ? createRemoteJWKSet(new URL(url)) : null;
      },
    },
    ArchitectoAdminVerifier,
    StaffIdentityService,
    StaffAuthService,
  ],
  exports: [StaffAuthService],
})
export class StaffModule {}
