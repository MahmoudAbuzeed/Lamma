import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { FeatureFlagService } from '../../feature-flag/feature-flag.service';
import { FEATURE_FLAG_KEY } from '../decorators/require-feature.decorator';
import { coded } from '../../i18n';

/**
 * Blocks routes whose feature flag is disabled.
 *
 * Extends the JWT auth guard so it can identify admins (who keep access to
 * disabled features for preview), but — unlike a normal auth guard — it does
 * NOT reject requests that lack a token. That keeps public/candidate-facing
 * routes working while the flag is enabled, and uniformly returns 403 once the
 * flag is turned off.
 */
@Injectable()
export class FeatureFlagGuard extends AuthGuard('jwt') implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly featureFlags: FeatureFlagService,
  ) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const flag = this.reflector.getAllAndOverride<string>(FEATURE_FLAG_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // No flag declared → nothing to gate.
    if (!flag) return true;

    // Best-effort: populate request.user if a valid token is present.
    // handleRequest() below never throws, so a missing/invalid token is fine;
    // the try/catch guards against any other passport-internal rejection.
    try {
      await super.canActivate(context);
    } catch {
      // ignore — absence of a valid user is acceptable here
    }

    if (this.featureFlags.isEnabled(flag)) return true;

    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: { isAdmin?: boolean } }>();
    if (request.user?.isAdmin) return true;

    throw new ForbiddenException(coded('FEATURE_UNAVAILABLE'));
  }

  // Never throw on a missing/invalid token — absence of a user is acceptable
  // here; the flag check (and admin bypass) is what decides access.
  handleRequest(_err: unknown, user: unknown) {
    return (user ?? undefined) as never;
  }
}
