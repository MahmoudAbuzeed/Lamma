import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { coded } from '../../i18n';
import { StaffAuthService } from '../../admin/staff/staff-auth.service';

type ModeratorRequest = Request & {
  user?: { isAdmin?: boolean; isSuperAdmin?: boolean; isStaff?: boolean };
};

function bearer(request: Request): string | undefined {
  const header = request.headers?.authorization;
  if (typeof header !== 'string') return undefined;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
}

/**
 * The moderator tools (`/admin/moderation/*`): an Architecto admin through the
 * token Architecto signed for them, or a player's own session when the account
 * is a super admin. An app session with `isAdmin` alone does not pass: the
 * hidden room watch is given account by account from the admin pages.
 */
@Injectable()
export class ModeratorGuard extends AuthGuard('jwt') implements CanActivate {
  constructor(@Optional() private readonly staff?: StaffAuthService) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ModeratorRequest>();
    const token = bearer(request);

    if (this.staff && token && this.staff.isStaffToken(token)) {
      request.user = await this.staff.authenticate(token);
      if (!request.user?.isAdmin)
        throw new ForbiddenException(coded('ADMIN_REQUIRED'));
      return true;
    }

    const authenticated = await super.canActivate(context);
    if (!authenticated) return false;
    if (!request.user?.isSuperAdmin)
      throw new ForbiddenException(coded('SUPER_ADMIN_REQUIRED'));
    return true;
  }
}
