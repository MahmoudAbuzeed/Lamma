import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { coded } from '../../i18n';
import { StaffAuthService } from '../../admin/staff/staff-auth.service';

type AdminRequest = Request & { user?: { isAdmin?: boolean } };

function bearer(request: Request): string | undefined {
  const header = request.headers?.authorization;
  if (typeof header !== 'string') return undefined;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
}

/**
 * A Lamma admin's own session, or a token Architecto signed for one of its
 * admins (StaffAuthService). The second is accepted on admin routes only.
 */
@Injectable()
export class AdminGuard extends AuthGuard('jwt') implements CanActivate {
  constructor(@Optional() private readonly staff?: StaffAuthService) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AdminRequest>();
    const token = bearer(request);

    if (this.staff && token && this.staff.isStaffToken(token)) {
      request.user = await this.staff.authenticate(token);
    } else {
      const authenticated = await super.canActivate(context);
      if (!authenticated) return false;
    }

    if (!request.user?.isAdmin) {
      throw new ForbiddenException(coded('ADMIN_REQUIRED'));
    }

    return true;
  }
}
