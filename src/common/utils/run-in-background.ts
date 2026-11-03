import { Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';

const defaultLogger = new Logger('Background');

export interface RunInBackgroundOptions {
  logger?: Logger;
  level?: 'warn' | 'error';
}

/**
 * Wraps a fire-and-forget promise so failures are logged and reported to Sentry
 * instead of being silently swallowed. Use this in place of `.catch(() => {})`.
 *
 * The returned value is `void` so callers cannot accidentally `await` it,
 * which would defeat the fire-and-forget intent.
 */
export function runInBackground(
  promise: Promise<unknown>,
  context: string,
  opts: RunInBackgroundOptions = {},
): void {
  const log = opts.logger ?? defaultLogger;
  const level = opts.level ?? 'warn';

  void promise.catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;

    if (level === 'error') {
      log.error(`[${context}] ${message}`, stack);
    } else {
      log.warn(`[${context}] ${message}`);
    }

    Sentry.captureException(err, {
      tags: { background_context: context },
    });
  });
}
