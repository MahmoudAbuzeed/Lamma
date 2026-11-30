import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import * as Sentry from '@sentry/nestjs';
import { localeOf, localizeError } from '../../i18n';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;
    const body =
      exception instanceof HttpException ? exception.getResponse() : undefined;
    const locale = localeOf(request);
    const error =
      typeof body === 'object' && body !== null && 'error' in body
        ? (body as { error?: unknown }).error
        : undefined;

    // `code` is the stable discriminator the client branches on; `message`
    // is already in the caller's locale, `params` lets it format its own copy.
    const errorResponse = {
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.url,
      method: request.method,
      locale,
      ...localizeError(locale, status, body),
      ...(error ? { error } : {}),
    };

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.url} ${status}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
      Sentry.captureException(exception);
    } else if (status >= 400) {
      this.logger.warn(
        `${request.method} ${request.url} ${status} ${errorResponse.code} - ${errorResponse.message}`,
      );
    }

    // A handler may have set its own Content-Type (an HTML page) before it threw.
    response.status(status).type('application/json').json(errorResponse);
  }
}
