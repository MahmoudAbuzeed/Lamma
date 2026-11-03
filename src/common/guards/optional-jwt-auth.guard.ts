import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/** Populates request.user when a valid bearer token is present; never rejects. */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest(_err: unknown, user: unknown) {
    return (user || undefined) as never;
  }
}
