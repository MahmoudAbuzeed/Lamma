import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/** A request that went through the guard below. */
export interface MaybeExpiredRequest {
  /** The bearer was a real token past its expiry: the caller has an account. */
  tokenExpired?: boolean;
}

/**
 * Populates request.user when a valid bearer token is present; never rejects.
 * An expired token is marked on the request, for the routes that would rather
 * ask for a refresh than answer a known player as a stranger.
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest(
    _err: unknown,
    user: unknown,
    info?: unknown,
    context?: ExecutionContext,
  ) {
    const expired =
      (info as { name?: string } | null)?.name === 'TokenExpiredError';
    if (!user && expired && context)
      context
        .switchToHttp()
        .getRequest<MaybeExpiredRequest>().tokenExpired = true;
    return (user || undefined) as never;
  }
}
