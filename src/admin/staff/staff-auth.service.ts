import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../../auth/strategies/jwt.strategy';
import {
  ArchitectoAdminVerifier,
  looksLikeStaffToken,
} from './architecto-admin.verifier';
import { StaffIdentityService } from './staff-identity.service';

/** What AdminGuard asks about a bearer token that may come from Architecto. */
@Injectable()
export class StaffAuthService {
  constructor(
    private readonly verifier: ArchitectoAdminVerifier,
    private readonly identities: StaffIdentityService,
  ) {}

  isStaffToken(token: string): boolean {
    return looksLikeStaffToken(token);
  }

  async authenticate(token: string): Promise<AuthUser> {
    const claims = await this.verifier.verify(token);
    return { ...(await this.identities.resolve(claims)), isStaff: true };
  }

  get bridgeEnabled(): boolean {
    return this.verifier.enabled;
  }
}
