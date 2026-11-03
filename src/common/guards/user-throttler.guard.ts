import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { coded } from '../../i18n';

type RequestWithUser = Request & { user?: { id?: string } };

@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Request): Promise<string> {
    // Authenticated requests throttle per user; anonymous ones per IP.
    const user = (req as RequestWithUser).user;
    return Promise.resolve(
      user?.id ?? req.ip ?? req.socket.remoteAddress ?? 'unknown',
    );
  }

  protected throwThrottlingException(): Promise<void> {
    throw new HttpException(
      coded('RATE_LIMITED'),
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
