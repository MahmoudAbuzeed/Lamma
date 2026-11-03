import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { coded } from '../../i18n';

@Injectable()
export class AdminGuard extends AuthGuard('jwt') implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const authenticated = await super.canActivate(context);
    if (!authenticated) return false;

    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: { isAdmin?: boolean } }>();
    const user = request.user;

    if (!user?.isAdmin) {
      throw new ForbiddenException(coded('ADMIN_REQUIRED'));
    }

    return true;
  }
}
